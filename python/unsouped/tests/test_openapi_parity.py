"""OpenAPI 3.1 contract parity tests validating Python SDK models against frozen openapi.json."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import httpx
import pytest

from unsouped import REJECT_CODES, SANDBOX_URLS, Unsouped, UnsoupedBlockedError
from test_client import make_mock_v1_handler


def _find_openapi_path() -> Path | None:
    env_path = os.environ.get("UNSOUPED_OPENAPI_PATH")
    resolved = Path(__file__).resolve()
    candidates: list[Path | None] = [
        Path(env_path) if env_path else None,
        Path.cwd() / "apps" / "api" / "openapi.json",
        Path.cwd().parent.parent / "apps" / "api" / "openapi.json",
        Path.cwd() / "openapi.json",
    ]
    for parent in resolved.parents:
        candidates.append(parent / "apps" / "api" / "openapi.json")
        candidates.append(parent / "openapi.json")
    for candidate in candidates:
        if candidate is not None and candidate.is_file():
            return candidate
    return None


def _validate_schema(value: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    errors: list[str] = []

    if "anyOf" in schema:
        if not any(len(_validate_schema(value, branch, path)) == 0 for branch in schema["anyOf"]):
            errors.append(f"{path}: {value!r} did not match anyOf")
        return errors

    if "const" in schema and value != schema["const"]:
        errors.append(f"{path}: expected const {schema['const']!r}, got {value!r}")
        return errors

    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: {value!r} not in enum {schema['enum']!r}")
        return errors

    raw_type = schema.get("type")
    expected_types = raw_type if isinstance(raw_type, list) else ([raw_type] if raw_type else [])
    if expected_types:
        ok = False
        for t in expected_types:
            if t == "null" and value is None:
                ok = True
            elif t == "array" and isinstance(value, list):
                ok = True
            elif t == "object" and isinstance(value, dict):
                ok = True
            elif t == "integer" and isinstance(value, int) and not isinstance(value, bool):
                ok = True
            elif t == "number" and isinstance(value, (int, float)) and not isinstance(value, bool):
                ok = True
            elif t == "boolean" and isinstance(value, bool):
                ok = True
            elif t == "string" and isinstance(value, str):
                ok = True
        if not ok:
            errors.append(f"{path}: expected {expected_types}, got {type(value).__name__} ({value!r})")
            return errors

    if value is None:
        return errors

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: {value} < minimum {schema['minimum']}")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errors.append(f"{path}: {value} <= exclusiveMinimum {schema['exclusiveMinimum']}")

    if isinstance(value, list) and isinstance(schema.get("items"), dict):
        for idx, item in enumerate(value):
            errors.extend(_validate_schema(item, schema["items"], f"{path}[{idx}]"))

    if isinstance(value, dict):
        for req_key in schema.get("required", []):
            if req_key not in value:
                errors.append(f"{path}: missing required key {req_key!r}")
        for key, prop_schema in schema.get("properties", {}).items():
            if key in value:
                errors.extend(_validate_schema(value[key], prop_schema, f"{path}.{key}"))

    return errors


OPENAPI_PATH = _find_openapi_path()


@pytest.mark.skipif(OPENAPI_PATH is None, reason="Frozen apps/api/openapi.json not present in standalone checkout")
def test_python_sdk_models_match_frozen_openapi_schemas() -> None:
    assert OPENAPI_PATH is not None
    spec = json.loads(OPENAPI_PATH.read_text(encoding="utf-8"))

    def response_schema(route: str, method: str, status: str) -> dict[str, Any]:
        return spec["paths"][route][method]["responses"][status]["content"]["application/json"]["schema"]

    def dump_api(model: Any) -> dict[str, Any]:
        return model.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=False)

    handler, _ = make_mock_v1_handler()
    with Unsouped(
        api_key="usp_live_parity",
        base_url="https://api.unsouped.test",
        transport=httpx.MockTransport(handler),
    ) as client:
        scrape = client.scrape(url="https://example.com")
        assert _validate_schema(
            scrape.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/scrape", "post", "200"),
        ) == []

        mapped = client.map(url="https://example.com")
        assert _validate_schema(
            mapped.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/map", "post", "200"),
        ) == []

        searched = client.search(query="eu ai act")
        assert _validate_schema(
            searched.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/search", "post", "200"),
        ) == []

        parsed = client.parse(url="https://example.com/report.pdf")
        assert _validate_schema(
            parsed.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/parse", "post", "200"),
        ) == []

        prices = client.prices()
        assert _validate_schema(
            prices.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/prices", "get", "200"),
        ) == []

        est = client.estimate(url="https://example.com")
        assert _validate_schema(
            est.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/estimate", "post", "200"),
        ) == []

        disp = client.dispute(request_id="req_py_0001", reason="Soft-block returned")
        assert _validate_schema(
            dump_api(disp),
            response_schema("/v1/disputes", "post", "200"),
        ) == []

        crawl_created = client.crawl(url="https://example.com/pause-me")
        assert _validate_schema(
            crawl_created.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/crawl", "post", "202"),
        ) == []

        crawl_status = client.get_crawl(crawl_created.job_id)
        crawl_dump = dump_api(crawl_status)
        if crawl_dump.get("note") is None:
            crawl_dump.pop("note", None)
        assert _validate_schema(
            crawl_dump,
            response_schema("/v1/crawl/{id}", "get", "200"),
        ) == []

        crawl_resumed = client.resume_crawl(crawl_created.job_id)
        assert _validate_schema(
            crawl_resumed.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/crawl/{id}/resume", "post", "202"),
        ) == []

        crawl_cancelled = client.cancel_crawl(crawl_created.job_id)
        assert _validate_schema(
            crawl_cancelled.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/crawl/{id}", "delete", "200"),
        ) == []

        crawl_results = client.get_crawl_results(crawl_created.job_id)
        crawl_results_dump = crawl_results.model_dump(
            by_alias=True, exclude={"telemetry"}, exclude_none=True
        )
        crawl_results_dump.setdefault("nextOffset", None)
        crawl_results_dump.setdefault("truncatedReason", None)
        assert _validate_schema(
            crawl_results_dump,
            response_schema("/v1/crawl/{id}/results", "get", "200"),
        ) == []

        batch_created = client.batch(urls=["https://example.com/1", "https://example.com/2"])
        assert _validate_schema(
            batch_created.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/batch", "post", "202"),
        ) == []

        batch_status = client.get_batch(batch_created.job_id)
        batch_dump = dump_api(batch_status)
        if batch_dump.get("note") is None:
            batch_dump.pop("note", None)
        assert _validate_schema(
            batch_dump,
            response_schema("/v1/batch/{id}", "get", "200"),
        ) == []

        batch_results = client.get_batch_results(batch_created.job_id)
        batch_results_dump = batch_results.model_dump(
            by_alias=True, exclude={"telemetry"}, exclude_none=True
        )
        batch_results_dump.setdefault("nextOffset", None)
        batch_results_dump.setdefault("truncatedReason", None)
        assert _validate_schema(
            batch_results_dump,
            response_schema("/v1/batch/{id}/results", "get", "200"),
        ) == []

        batch_cancelled = client.cancel_batch(batch_created.job_id)
        assert _validate_schema(
            batch_cancelled.model_dump(by_alias=True, exclude={"telemetry"}, exclude_none=True),
            response_schema("/v1/batch/{id}", "delete", "200"),
        ) == []

        assert list(REJECT_CODES) == spec["components"]["schemas"]["RejectCode"]["enum"]

        with pytest.raises(UnsoupedBlockedError) as blocked:
            client.scrape(url=SANDBOX_URLS["BLOCKED"])
        assert _validate_schema(
            blocked.value.raw_body,
            response_schema("/v1/scrape", "post", "424"),
        ) == []
