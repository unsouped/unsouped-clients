# `unsouped` (Python SDK)

Official sync (`Unsouped`) and async (`AsyncUnsouped`) Python SDK for the [Unsouped](https://unsouped.com) v1 API, built with `httpx` and Pydantic v2.

## Install

```bash
pip install unsouped
```

## Quickstart

```python
from unsouped import Unsouped, UnsoupedBlockedError

with Unsouped(api_key="usp_live_...") as client:
    try:
        res = client.scrape(
            url="https://example.com",
            formats=["markdown"],
            max_credits=4,
            country="DE",
            compliance_mode="strict-eu",
        )
        print(res.data.markdown)
        print(res.telemetry.tier, res.telemetry.credits_charged)
    except UnsoupedBlockedError as err:
        print(f"Blocked ({err.code}), credits charged: {err.credits_charged}")
```

## License

MIT
