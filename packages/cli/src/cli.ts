import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  type AsyncJobSkippedArtifact,
  type ComplianceMode,
  DEFAULT_BASE_URL,
  PARSE_MODES,
  type ParseMode,
  SERP_TIERS,
  type SerpTier,
  Unsouped,
  UnsoupedAuthError,
  UnsoupedBlockedError,
  UnsoupedError,
  UnsoupedPaymentRequiredError,
  UnsoupedRateLimitError,
  type UnsoupedTelemetry,
  UnsoupedValidationError,
  type MarkdownOptions,
  type OutputFormat,
  SDK_VERSION,
  WAIT_STRATEGIES,
  type WaitStrategy,
} from "@unsouped/sdk";
import {
  getBoolFlag,
  getIntFlag,
  getOptionalBoolFlag,
  getStringFlag,
  getStringListFlag,
  parseArgv,
  validateKnownFlags,
} from "./args.js";
import {
  clearCredentials,
  resolveAuthConfig,
  saveCredentials,
} from "./credentials.js";
import { runOAuthLoopbackLogin } from "./oauth.js";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly openBrowser?: (url: string) => void | Promise<void>;
  readonly fetch?: typeof globalThis.fetch;
}

const DEFAULT_IO: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE_OR_VALIDATION: 2,
  AUTH: 3,
  PAYMENT_REQUIRED: 4,
  BLOCKED_ZERO_CREDITS: 5,
  RATE_LIMIT: 6,
} as const;

const COMMON_FLAGS = [
  "api-key",
  "base-url",
  "output",
  "json-envelope",
  "quiet",
  "help",
  "version",
  "idempotency-key",
] as const;

function makeAllowedFlags(extra: readonly string[]): ReadonlySet<string> {
  return new Set([...COMMON_FLAGS, ...extra]);
}

const COMMAND_ALLOWED_FLAGS: Record<string, ReadonlySet<string>> = {
  login: makeAllowedFlags(["no-browser", "timeout"]),
  logout: makeAllowedFlags([]),
  whoami: makeAllowedFlags([]),
  prices: makeAllowedFlags([]),
  estimate: makeAllowedFlags(["format", "max-input-tokens"]),
  scrape: makeAllowedFlags([
    "format",
    "max-credits",
    "country",
    "zdr",
    "strict-eu",
    "compliance-mode",
    "respect-robots",
    "no-respect-robots",
    "no-cache",
    "wait-strategy",
    "schema",
    "prompt",
    "max-input-tokens",
  ]),
  map: makeAllowedFlags([
    "discovery",
    "limit",
    "allow-external-search",
    "zdr",
    "strict-eu",
  ]),
  search: makeAllowedFlags([
    "limit",
    "country",
    "language",
    "serp-tier",
    "allow-external-search",
    "scrape",
    "resolve-redirect-links",
    "format",
    "zdr",
    "strict-eu",
  ]),
  parse: makeAllowedFlags([
    "mode",
    "max-credits",
    "country",
    "compliance-mode",
    "respect-robots",
    "no-respect-robots",
    "zdr",
    "strict-eu",
  ]),
  crawl: makeAllowedFlags([
    "status",
    "cancel",
    "resume",
    "results",
    "wait",
    "all",
    "limit",
    "offset",
    "max-depth",
    "max-hops",
    "format",
    "max-credits",
    "country",
    "zdr",
    "strict-eu",
    "compliance-mode",
    "respect-robots",
    "no-respect-robots",
    "include-path",
    "exclude-path",
    "include-subdomains",
    "webhook-url",
    "schema",
    "poll-interval",
    "timeout",
  ]),
  batch: makeAllowedFlags(["status", "cancel", "resume", "results", "wait", "all", "limit", "offset", "poll-interval", "timeout"]),
  dispute: makeAllowedFlags([]),
};

const HELP_TEXT = `Unsouped CLI v${SDK_VERSION} (European web data & Markdown API for AI)

Usage:
  unsouped <command> [arguments] [flags]
  usp <command> [arguments] [flags]

Commands:
  scrape <url>                   Extract clean Markdown or JSON from a single URL (sync)
  estimate <url>                 Pre-flight tier, WAF, and credit range estimate (0 cr)
  map <url>                      Discover URLs on a site (sitemap or hybrid)
  search <query>                 Public web search with optional result scraping
  parse <url-or-file>            Parse PDF/DOCX/PPTX/XLSX from URL or local file (<= 25 MB)
  crawl <url>                    Start async crawl (--wait, or crawl status|results|cancel|resume <id>)
  batch <subcommand> <id>        Inspect or download async batch jobs (batch status|results|cancel|resume <id>)
  dispute <requestId> <reason>   Dispute a suspected undetected soft-block (0 cr)
  prices                         Display public EUR pricing & credit grid (no auth required)
  login                          Authenticate via OAuth 2.1 browser PKCE or --api-key
  logout                         Remove stored credentials from ~/.config/unsouped/credentials.json
  whoami                         Inspect current authentication source and config

Common Flags:
  --format <fmt>                 md | citations | json | screenshot | html | rawHtml | links
  --max-credits <n>              Maximum credit budget cap (triggers 422 BUDGET_EXCEEDED at 0 cr)
  --country <CC>                 2-letter ISO-3166 proxy country (e.g. DE, FR, IT, NL)
  --zdr                          Enable Zero Data Retention (RAM-only, no cache/payload logs)
  --strict-eu                    Enforce Zone A EU residency boundary
  --compliance-mode <mode>       standard | strict-eu (EU AI Act Art. 53(1)(c) TDM opt-out)
  --respect-robots / --no-respect-robots  Explicitly enable or disable robots.txt enforcement
  --serp-tier <tier>             standard | eu_dpa (search command)
  --mode <mode>                  fast | enhanced | auto (parse command)
  --include-path <pattern>       Include crawl path prefix or glob (repeatable or comma-separated)
  --exclude-path <pattern>       Exclude crawl path prefix or glob (repeatable or comma-separated)
  --include-subdomains           Follow subdomains during crawl
  --schema <json-or-@file>       JSON Schema for --format json (inline JSON or @path/to/schema.json)
  --output <path>                Write output to file (binary PNG/JPEG for screenshot)
  --json-envelope                Emit deterministic JSON { ok, command, data, telemetry } to stdout
  --api-key <key>                Override API key (or set UNSOUPED_API_KEY)
  --base-url <url>               Override API base URL (default: ${DEFAULT_BASE_URL})
  --quiet                        Suppress stderr telemetry summary
  --help, -h                     Show this help message
  --version, -v                  Show CLI version
`;

interface ResolvedFormatSpec {
  readonly formats: OutputFormat[];
  readonly markdown?: MarkdownOptions;
  readonly primaryCliFormat: string;
}

function resolveCliFormats(rawFormats: string[]): ResolvedFormatSpec {
  if (rawFormats.length === 0) {
    return { formats: ["markdown"], primaryCliFormat: "md" };
  }
  const formats: OutputFormat[] = [];
  let markdown: MarkdownOptions | undefined;

  for (const token of rawFormats) {
    const normalized = token.trim();
    switch (normalized) {
      case "md":
      case "markdown":
        if (!formats.includes("markdown")) formats.push("markdown");
        break;
      case "citations":
        if (!formats.includes("markdown")) formats.push("markdown");
        markdown = { retainLinks: "citations" };
        break;
      case "json":
      case "screenshot":
      case "html":
      case "rawHtml":
      case "links":
        if (!formats.includes(normalized)) formats.push(normalized);
        break;
      default:
        throw new Error(
          `Unsupported --format "${token}". Allowed: md, citations, json, screenshot, html, rawHtml, links`,
        );
    }
  }

  return {
    formats,
    ...(markdown ? { markdown } : {}),
    primaryCliFormat: rawFormats[0]!,
  };
}

async function parseJsonSchemaFlag(raw: string): Promise<Record<string, unknown>> {
  const text = raw.startsWith("@") ? await readFile(raw.slice(1), "utf8") : raw;
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--schema must be a valid JSON Schema object");
  }
  return parsed as Record<string, unknown>;
}

function parseComplianceMode(raw: string | undefined): ComplianceMode | undefined {
  if (!raw) return undefined;
  if (raw === "standard" || raw === "strict-eu") return raw;
  throw new Error(`Invalid --compliance-mode "${raw}". Allowed: standard, strict-eu`);
}

function parseDiscoveryMode(raw: string | undefined): "sitemap" | "hybrid" | undefined {
  if (!raw) return undefined;
  if (raw === "sitemap" || raw === "hybrid") return raw;
  throw new Error(`Invalid --discovery "${raw}". Allowed: sitemap, hybrid`);
}

function parseWaitStrategy(raw: string | undefined): WaitStrategy | undefined {
  if (!raw) return undefined;
  if ((WAIT_STRATEGIES as readonly string[]).includes(raw)) {
    return raw as WaitStrategy;
  }
  throw new Error(`Invalid --wait-strategy "${raw}". Allowed: ${WAIT_STRATEGIES.join(", ")}`);
}

function parseParseMode(raw: string | undefined): ParseMode | undefined {
  if (!raw) return undefined;
  if ((PARSE_MODES as readonly string[]).includes(raw)) {
    return raw as ParseMode;
  }
  throw new Error(`Invalid --mode "${raw}". Allowed: ${PARSE_MODES.join(", ")}`);
}

function parseSerpTier(raw: string | undefined): SerpTier | undefined {
  if (!raw) return undefined;
  if ((SERP_TIERS as readonly string[]).includes(raw)) {
    return raw as SerpTier;
  }
  throw new Error(`Invalid --serp-tier "${raw}". Allowed: ${SERP_TIERS.join(", ")}`);
}

function resolveRespectRobotsFlag(flags: Record<string, string | boolean | string[]>): boolean | undefined {
  const positive = getOptionalBoolFlag(flags, "respect-robots");
  const negative = getOptionalBoolFlag(flags, "no-respect-robots");
  if (positive !== undefined && negative !== undefined) {
    throw new Error("Flag --respect-robots and --no-respect-robots cannot be used together");
  }
  if (negative !== undefined) return !negative;
  if (positive !== undefined) return positive;
  return undefined;
}

function exitCodeForAsyncJobStatus(status: string): number {
  if (status === "completed") return EXIT_CODES.OK;
  if (status === "paused_insufficient_credits") return EXIT_CODES.PAYMENT_REQUIRED;
  return EXIT_CODES.ERROR;
}

function guessMimeType(filename: string): string {
  switch (extname(filename).toLowerCase()) {
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    default:
      return "application/octet-stream";
  }
}

function formatTelemetryLine(telemetry: UnsoupedTelemetry): string {
  const parts: string[] = [];
  if (telemetry.tier) parts.push(`tier=${telemetry.tier}`);
  if (telemetry.cache) parts.push(`cache=${telemetry.cache}`);
  if (telemetry.creditsCharged !== undefined) parts.push(`credits=${telemetry.creditsCharged}cr`);
  if (telemetry.creditsRemaining !== undefined) parts.push(`remaining=${telemetry.creditsRemaining}cr`);
  if (telemetry.boundary) parts.push(`boundary=${telemetry.boundary}`);
  if (telemetry.retention) parts.push(`retention=${telemetry.retention}`);
  if (telemetry.requestId) parts.push(`req=${telemetry.requestId}`);
  return parts.length > 0 ? `[unsouped] ${parts.join(" ")}\n` : "";
}

function exitCodeForError(err: unknown): number {
  if (err instanceof UnsoupedBlockedError) return EXIT_CODES.BLOCKED_ZERO_CREDITS;
  if (err instanceof UnsoupedPaymentRequiredError) return EXIT_CODES.PAYMENT_REQUIRED;
  if (err instanceof UnsoupedAuthError) return EXIT_CODES.AUTH;
  if (err instanceof UnsoupedValidationError) return EXIT_CODES.USAGE_OR_VALIDATION;
  if (err instanceof UnsoupedRateLimitError) return EXIT_CODES.RATE_LIMIT;
  return EXIT_CODES.ERROR;
}

async function emitOutput(params: {
  io: CliIo;
  command: string;
  jsonEnvelope: boolean;
  quiet: boolean;
  outputPath?: string;
  telemetry?: UnsoupedTelemetry;
  envelopeData: unknown;
  envelopeOk?: boolean;
  plainText?: string;
  binaryBase64?: string;
}): Promise<void> {
  const { io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData } = params;

  if (jsonEnvelope) {
    const serialized = `${JSON.stringify({ ok: params.envelopeOk ?? true, command, data: envelopeData, telemetry: telemetry ?? {} }, null, 2)}\n`;
    if (outputPath) {
      await writeFile(outputPath, serialized, "utf8");
    } else {
      io.stdout(serialized);
    }
    return;
  }

  if (outputPath && params.binaryBase64 !== undefined) {
    await writeFile(outputPath, Buffer.from(params.binaryBase64, "base64"));
    if (!quiet) {
      io.stderr(`Saved binary output to ${outputPath}\n`);
      if (telemetry) io.stderr(formatTelemetryLine(telemetry));
    }
    return;
  }

  const text =
    params.plainText !== undefined
      ? params.plainText
      : `${JSON.stringify(envelopeData, null, 2)}\n`;

  if (outputPath) {
    await writeFile(outputPath, text, "utf8");
    if (!quiet) {
      io.stderr(`Saved output to ${outputPath}\n`);
      if (telemetry) io.stderr(formatTelemetryLine(telemetry));
    }
  } else {
    io.stdout(text.endsWith("\n") ? text : `${text}\n`);
    if (!quiet && telemetry) {
      io.stderr(formatTelemetryLine(telemetry));
    }
  }
}

export async function runCli(argv: readonly string[], ioOverrides?: Partial<CliIo>): Promise<number> {
  const io: CliIo = { ...DEFAULT_IO, ...ioOverrides };
  const env = io.env ?? process.env;
  let jsonEnvelope = false;
  let command = "help";

  try {
    const parsed = parseArgv(argv);
    jsonEnvelope = getBoolFlag(parsed.flags, "json-envelope");
    const quiet = getBoolFlag(parsed.flags, "quiet");

    if (getBoolFlag(parsed.flags, "version")) {
      io.stdout(`${SDK_VERSION}\n`);
      return EXIT_CODES.OK;
    }

    if (!parsed.command || parsed.command === "help" || getBoolFlag(parsed.flags, "help")) {
      io.stdout(HELP_TEXT);
      return EXIT_CODES.OK;
    }

    command = parsed.command;
    const allowedFlags = COMMAND_ALLOWED_FLAGS[command];
    if (!allowedFlags) {
      throw new Error(`Unknown command "${command}". Run "unsouped --help" for usage.`);
    }
    validateKnownFlags(parsed.flags, allowedFlags, command);

    const outputPath = getStringFlag(parsed.flags, "output");
    const shouldAutoRefresh = command !== "login" && command !== "logout" && command !== "prices";
    const auth = await resolveAuthConfig(
      {
        apiKey: getStringFlag(parsed.flags, "api-key"),
        baseUrl: getStringFlag(parsed.flags, "base-url"),
        fetch: io.fetch,
        autoRefresh: shouldAutoRefresh,
      },
      env,
    );

    const client = new Unsouped({
      apiKey: auth.apiKey,
      baseUrl: auth.baseUrl,
      fetch: io.fetch,
    });

    const idempotencyKey = getStringFlag(parsed.flags, "idempotency-key");
    const reqOpts = idempotencyKey ? { idempotencyKey } : undefined;

    switch (command) {
      case "login": {
        const directApiKey = getStringFlag(parsed.flags, "api-key");
        const loginBaseUrl = auth.baseUrl ?? DEFAULT_BASE_URL;

        if (directApiKey) {
          const savedPath = await saveCredentials(
            {
              authType: "api_key",
              token: directApiKey,
              baseUrl: loginBaseUrl,
            },
            env,
          );
          await emitOutput({
            io,
            command,
            jsonEnvelope,
            quiet,
            outputPath,
            envelopeData: {
              authenticated: true,
              authType: "api_key",
              sandbox: directApiKey.startsWith("usp_test_"),
              credentialsPath: savedPath,
            },
            plainText: `Saved API key credentials to ${savedPath} (mode 0600).\n`,
          });
          return EXIT_CODES.OK;
        }

        const noBrowser = getBoolFlag(parsed.flags, "no-browser");
        const tokenResult = await runOAuthLoopbackLogin({
          baseUrl: loginBaseUrl,
          timeoutMs: getIntFlag(parsed.flags, "timeout") ?? 120_000,
          fetch: io.fetch,
          openBrowser: noBrowser ? () => undefined : io.openBrowser,
          onAuthorizeUrl: (url) => {
            if (!jsonEnvelope && !quiet) {
              io.stderr(`Open this URL in your browser to authenticate:\n  ${url}\n`);
            }
          },
        });

        const expiresAt = tokenResult.expiresIn
          ? new Date(Date.now() + tokenResult.expiresIn * 1000).toISOString()
          : undefined;
        const savedPath = await saveCredentials(
          {
            authType: "oauth2",
            token: tokenResult.accessToken,
            refreshToken: tokenResult.refreshToken,
            expiresAt,
            baseUrl: loginBaseUrl,
          },
          env,
        );

        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          envelopeData: {
            authenticated: true,
            authType: "oauth2",
            scope: tokenResult.scope,
            expiresAt,
            credentialsPath: savedPath,
          },
          plainText: `Authenticated via OAuth 2.1 PKCE (S256). Credentials saved to ${savedPath} (mode 0600).\n`,
        });
        return EXIT_CODES.OK;
      }

      case "logout": {
        const removed = await clearCredentials(env);
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          envelopeData: { loggedOut: true, removedFile: removed },
          plainText: removed
            ? "Removed stored Unsouped credentials.\n"
            : "No stored Unsouped credentials found.\n",
        });
        return EXIT_CODES.OK;
      }

      case "whoami": {
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          envelopeData: {
            authenticated: Boolean(auth.apiKey),
            source: auth.source,
            authType: auth.authType,
            sandbox: Boolean(auth.apiKey?.startsWith("usp_test_")),
            baseUrl: auth.baseUrl ?? DEFAULT_BASE_URL,
          },
          plainText: auth.apiKey
            ? `Authenticated (${auth.source}, authType=${auth.authType}, sandbox=${auth.apiKey.startsWith("usp_test_")}, baseUrl=${auth.baseUrl ?? DEFAULT_BASE_URL})\n`
            : "Not authenticated. Run `unsouped login` or set UNSOUPED_API_KEY.\n",
        });
        return EXIT_CODES.OK;
      }

      case "prices": {
        const res = await client.prices();
        const { telemetry, ...data } = res;
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
        });
        return EXIT_CODES.OK;
      }

      case "estimate": {
        const url = parsed.positionals[0];
        if (!url) throw new Error("Usage: unsouped estimate <url>");
        const formatSpec = resolveCliFormats(getStringListFlag(parsed.flags, "format"));
        const maxInputTokens = getIntFlag(parsed.flags, "max-input-tokens");
        const res = await client.estimate({
          url,
          formats: formatSpec.formats,
          ...(maxInputTokens !== undefined ? { json: { maxInputTokens } } : {}),
        });
        const { telemetry, ...data } = res;
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: `${data.domain} (${data.pathBucket}) -> tier=${data.tierHint} waf=${data.wafFamily} confidence=${data.confidenceBand} credits=${data.creditRange.totalMin}-${data.creditRange.totalMax} (base ${data.creditRange.min}-${data.creditRange.max}, addons ${data.creditRange.addons})\n`,
        });
        return EXIT_CODES.OK;
      }

      case "scrape": {
        const url = parsed.positionals[0];
        if (!url) throw new Error("Usage: unsouped scrape <url> [flags]");

        const formatSpec = resolveCliFormats(getStringListFlag(parsed.flags, "format"));
        const schemaFlag = getStringFlag(parsed.flags, "schema");
        const promptFlag = getStringFlag(parsed.flags, "prompt");
        const maxInputTokens = getIntFlag(parsed.flags, "max-input-tokens");
        const jsonSchema = schemaFlag ? await parseJsonSchemaFlag(schemaFlag) : undefined;
        if (formatSpec.formats.includes("json") && !jsonSchema) {
          throw new Error("--schema <json-or-@file> is required when --format json is selected");
        }

        const waitStrategy = parseWaitStrategy(getStringFlag(parsed.flags, "wait-strategy"));
        const respectRobots = resolveRespectRobotsFlag(parsed.flags);

        const res = await client.scrape(
          {
            url,
            formats: formatSpec.formats,
            maxCredits: getIntFlag(parsed.flags, "max-credits"),
            country: getStringFlag(parsed.flags, "country"),
            zdr: getOptionalBoolFlag(parsed.flags, "zdr"),
            strictEuOnly: getOptionalBoolFlag(parsed.flags, "strict-eu"),
            complianceMode: parseComplianceMode(getStringFlag(parsed.flags, "compliance-mode")),
            ...(respectRobots !== undefined ? { respectRobots } : {}),
            cache: getBoolFlag(parsed.flags, "no-cache") ? false : undefined,
            ...(formatSpec.markdown ? { markdown: formatSpec.markdown } : {}),
            ...(waitStrategy ? { readiness: { waitStrategy } } : {}),
            ...(jsonSchema
              ? {
                  json: {
                    schema: jsonSchema,
                    ...(promptFlag ? { prompt: promptFlag } : {}),
                    ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
                  },
                }
              : {}),
          },
          reqOpts,
        );

        const { telemetry, ...data } = res;
        let plainText: string | undefined;
        let binaryBase64: string | undefined;

        if (formatSpec.primaryCliFormat === "screenshot" && res.data.screenshot) {
          binaryBase64 = res.data.screenshot;
          plainText = res.data.screenshot;
        } else if (formatSpec.primaryCliFormat === "json" && res.data.json !== undefined) {
          plainText = `${JSON.stringify(res.data.json, null, 2)}\n`;
        } else if (formatSpec.primaryCliFormat === "html" && res.data.html !== undefined) {
          plainText = res.data.html;
        } else if (formatSpec.primaryCliFormat === "rawHtml" && res.data.rawHtml !== undefined) {
          plainText = res.data.rawHtml;
        } else if (formatSpec.primaryCliFormat === "links" && res.data.links !== undefined) {
          plainText = `${res.data.links.join("\n")}\n`;
        } else if (res.data.markdown !== undefined) {
          plainText = res.data.markdown;
        }

        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText,
          binaryBase64,
        });
        return EXIT_CODES.OK;
      }

      case "map": {
        const url = parsed.positionals[0];
        if (!url) throw new Error("Usage: unsouped map <url> [flags]");
        const discovery = parseDiscoveryMode(getStringFlag(parsed.flags, "discovery"));
        const res = await client.map(
          {
            url,
            discovery,
            limit: getIntFlag(parsed.flags, "limit"),
            allowExternalSearch: getOptionalBoolFlag(parsed.flags, "allow-external-search"),
            zdr: getOptionalBoolFlag(parsed.flags, "zdr"),
            strictEuOnly: getOptionalBoolFlag(parsed.flags, "strict-eu"),
          },
          reqOpts,
        );
        const { telemetry, ...data } = res;
        const lines = res.data.urls.join("\n");
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: `${lines}\n`,
        });
        return EXIT_CODES.OK;
      }

      case "search": {
        const query = parsed.positionals.join(" ").trim();
        if (!query) throw new Error("Usage: unsouped search <query> [flags]");
        const rawFmts = getStringListFlag(parsed.flags, "format");
        const formatSpec = rawFmts.length > 0 ? resolveCliFormats(rawFmts) : undefined;
        const res = await client.search(
          {
            query,
            limit: getIntFlag(parsed.flags, "limit"),
            country: getStringFlag(parsed.flags, "country"),
            language: getStringFlag(parsed.flags, "language"),
            serpTier: parseSerpTier(getStringFlag(parsed.flags, "serp-tier")),
            allowExternalSearch: getOptionalBoolFlag(parsed.flags, "allow-external-search"),
            scrapeResults: getOptionalBoolFlag(parsed.flags, "scrape"),
            resolveRedirectLinks: getOptionalBoolFlag(parsed.flags, "resolve-redirect-links"),
            formats: formatSpec?.formats,
            zdr: getOptionalBoolFlag(parsed.flags, "zdr"),
            strictEuOnly: getOptionalBoolFlag(parsed.flags, "strict-eu"),
          },
          reqOpts,
        );
        const { telemetry, ...data } = res;
        const formatted = res.data.results
          .map(
            (item) =>
              `${item.position}. ${item.title}\n   ${item.url}${item.snippet ? `\n   ${item.snippet}` : ""}`,
          )
          .join("\n\n");
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: `${formatted}\n`,
        });
        return EXIT_CODES.OK;
      }

      case "parse": {
        const target = parsed.positionals[0];
        if (!target) throw new Error("Usage: unsouped parse <url-or-file> [flags]");
        const isUrl = target.startsWith("http://") || target.startsWith("https://");
        const mode = parseParseMode(getStringFlag(parsed.flags, "mode"));
        const country = getStringFlag(parsed.flags, "country");
        const complianceMode = parseComplianceMode(getStringFlag(parsed.flags, "compliance-mode"));
        const respectRobots = resolveRespectRobotsFlag(parsed.flags);
        const common = {
          ...(mode ? { mode } : {}),
          maxCredits: getIntFlag(parsed.flags, "max-credits"),
          ...(country ? { country } : {}),
          ...(complianceMode ? { complianceMode } : {}),
          ...(respectRobots !== undefined ? { respectRobots } : {}),
          zdr: getOptionalBoolFlag(parsed.flags, "zdr"),
          strictEuOnly: getOptionalBoolFlag(parsed.flags, "strict-eu"),
        };
        const res = isUrl
          ? await client.parse(
              {
                url: target,
                ...common,
              },
              reqOpts,
            )
          : await client.parse(
              {
                file: new Uint8Array(await readFile(target)),
                filename: basename(target),
                contentType: guessMimeType(target),
                ...common,
              },
              reqOpts,
            );
        const { telemetry, ...data } = res;
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: res.data.markdown,
        });
        return EXIT_CODES.OK;
      }

      case "crawl": {
        const sub = parsed.positionals[0];
        const statusFlag = getStringFlag(parsed.flags, "status");
        const cancelFlag = getStringFlag(parsed.flags, "cancel");
        const resumeFlag = getStringFlag(parsed.flags, "resume");
        const resultsFlag = getStringFlag(parsed.flags, "results");

        if (sub === "results" || resultsFlag) {
          const jobId = resultsFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped crawl results <jobId> [--limit N] [--offset N] [--all]");
          if (getBoolFlag(parsed.flags, "all")) {
            const skippedItems: AsyncJobSkippedArtifact[] = [];
            const results = await client.getAllCrawlResults(jobId, {
              limit: getIntFlag(parsed.flags, "limit"),
              offset: getIntFlag(parsed.flags, "offset"),
              onSkipped: (items) => {
                skippedItems.push(...items);
              },
            });
            await emitOutput({
              io,
              command,
              jsonEnvelope,
              quiet,
              outputPath,
              envelopeData: {
                jobId,
                kind: "crawl",
                returnedCount: results.length,
                results,
                skippedItems,
              },
            });
            return EXIT_CODES.OK;
          }
          const res = await client.getCrawlResults(jobId, {
            limit: getIntFlag(parsed.flags, "limit"),
            offset: getIntFlag(parsed.flags, "offset"),
          });
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "status" || statusFlag) {
          const jobId = statusFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped crawl status <jobId>");
          const res = await client.getCrawl(jobId, {
            limit: getIntFlag(parsed.flags, "limit"),
            offset: getIntFlag(parsed.flags, "offset"),
          });
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "cancel" || cancelFlag) {
          const jobId = cancelFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped crawl cancel <jobId>");
          const res = await client.cancelCrawl(jobId, reqOpts);
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "resume" || resumeFlag) {
          const jobId = resumeFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped crawl resume <jobId> [--wait]");
          const resumed = await client.resumeCrawl(jobId, reqOpts);
          if (getBoolFlag(parsed.flags, "wait")) {
            const finalRes = await client.waitForCrawl(jobId, {
              pollIntervalMs: getIntFlag(parsed.flags, "poll-interval") ?? 1500,
              waitTimeoutMs: getIntFlag(parsed.flags, "timeout") ?? 300_000,
            });
            const { telemetry, ...data } = finalRes;
            const exitCode = exitCodeForAsyncJobStatus(finalRes.status);
            await emitOutput({
              io,
              command,
              jsonEnvelope,
              quiet,
              outputPath,
              telemetry,
              envelopeData: data,
              envelopeOk: exitCode === EXIT_CODES.OK,
            });
            return exitCode;
          }
          const { telemetry, ...data } = resumed;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (!sub) throw new Error("Usage: unsouped crawl <url> [--wait] [flags]");
        const formatSpec = resolveCliFormats(getStringListFlag(parsed.flags, "format"));
        const schemaFlag = getStringFlag(parsed.flags, "schema");
        const jsonSchema = schemaFlag ? await parseJsonSchemaFlag(schemaFlag) : undefined;
        const respectRobots = resolveRespectRobotsFlag(parsed.flags);
        const includePaths = getStringListFlag(parsed.flags, "include-path");
        const excludePaths = getStringListFlag(parsed.flags, "exclude-path");

        const crawlPayload = {
          url: sub,
          limit: getIntFlag(parsed.flags, "limit"),
          maxDepth: getIntFlag(parsed.flags, "max-depth"),
          maxHops: getIntFlag(parsed.flags, "max-hops"),
          formats: formatSpec.formats,
          ...(respectRobots !== undefined ? { respectRobots } : {}),
          ...(includePaths.length > 0 ? { includePaths } : {}),
          ...(excludePaths.length > 0 ? { excludePaths } : {}),
          includeSubdomains: getOptionalBoolFlag(parsed.flags, "include-subdomains"),
          maxCreditsPerPage: getIntFlag(parsed.flags, "max-credits"),
          country: getStringFlag(parsed.flags, "country"),
          zdr: getOptionalBoolFlag(parsed.flags, "zdr"),
          strictEuOnly: getOptionalBoolFlag(parsed.flags, "strict-eu"),
          complianceMode: parseComplianceMode(getStringFlag(parsed.flags, "compliance-mode")),
          webhookUrl: getStringFlag(parsed.flags, "webhook-url"),
          ...(formatSpec.markdown ? { markdown: formatSpec.markdown } : {}),
          ...(jsonSchema ? { json: { schema: jsonSchema } } : {}),
        };

        if (getBoolFlag(parsed.flags, "wait")) {
          const res = await client.crawlAndWait(crawlPayload, {
            ...reqOpts,
            pollIntervalMs: getIntFlag(parsed.flags, "poll-interval") ?? 1500,
            waitTimeoutMs: getIntFlag(parsed.flags, "timeout") ?? 300_000,
          });
          const { telemetry, ...data } = res;
          const exitCode = exitCodeForAsyncJobStatus(res.status);
          await emitOutput({
            io,
            command,
            jsonEnvelope,
            quiet,
            outputPath,
            telemetry,
            envelopeData: data,
            envelopeOk: exitCode === EXIT_CODES.OK,
          });
          return exitCode;
        }

        const created = await client.crawl(crawlPayload, reqOpts);
        const { telemetry, ...data } = created;
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: `Crawl job started: ${created.jobId} (status: ${created.status})\n`,
        });
        return EXIT_CODES.OK;
      }

      case "batch": {
        const sub = parsed.positionals[0];
        const statusFlag = getStringFlag(parsed.flags, "status");
        const cancelFlag = getStringFlag(parsed.flags, "cancel");
        const resumeFlag = getStringFlag(parsed.flags, "resume");
        const resultsFlag = getStringFlag(parsed.flags, "results");

        if (sub === "results" || resultsFlag) {
          const jobId = resultsFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped batch results <jobId> [--limit N] [--offset N] [--all]");
          if (getBoolFlag(parsed.flags, "all")) {
            const skippedItems: AsyncJobSkippedArtifact[] = [];
            const results = await client.getAllBatchResults(jobId, {
              limit: getIntFlag(parsed.flags, "limit"),
              offset: getIntFlag(parsed.flags, "offset"),
              onSkipped: (items) => {
                skippedItems.push(...items);
              },
            });
            await emitOutput({
              io,
              command,
              jsonEnvelope,
              quiet,
              outputPath,
              envelopeData: {
                jobId,
                kind: "batch",
                returnedCount: results.length,
                results,
                skippedItems,
              },
            });
            return EXIT_CODES.OK;
          }
          const res = await client.getBatchResults(jobId, {
            limit: getIntFlag(parsed.flags, "limit"),
            offset: getIntFlag(parsed.flags, "offset"),
          });
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "status" || statusFlag) {
          const jobId = statusFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped batch status <jobId>");
          const res = await client.getBatch(jobId, {
            limit: getIntFlag(parsed.flags, "limit"),
            offset: getIntFlag(parsed.flags, "offset"),
          });
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "cancel" || cancelFlag) {
          const jobId = cancelFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped batch cancel <jobId>");
          const res = await client.cancelBatch(jobId, reqOpts);
          const { telemetry, ...data } = res;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        if (sub === "resume" || resumeFlag) {
          const jobId = resumeFlag ?? parsed.positionals[1];
          if (!jobId) throw new Error("Usage: unsouped batch resume <jobId> [--wait]");
          const resumed = await client.resumeBatch(jobId, reqOpts);
          if (getBoolFlag(parsed.flags, "wait")) {
            const finalRes = await client.waitForBatch(jobId, {
              pollIntervalMs: getIntFlag(parsed.flags, "poll-interval") ?? 1500,
              waitTimeoutMs: getIntFlag(parsed.flags, "timeout") ?? 300_000,
            });
            const { telemetry, ...data } = finalRes;
            const exitCode = exitCodeForAsyncJobStatus(finalRes.status);
            await emitOutput({
              io,
              command,
              jsonEnvelope,
              quiet,
              outputPath,
              telemetry,
              envelopeData: data,
              envelopeOk: exitCode === EXIT_CODES.OK,
            });
            return exitCode;
          }
          const { telemetry, ...data } = resumed;
          await emitOutput({ io, command, jsonEnvelope, quiet, outputPath, telemetry, envelopeData: data });
          return EXIT_CODES.OK;
        }

        throw new Error("Usage: unsouped batch status|results|cancel|resume <jobId>");
      }

      case "dispute": {
        const requestId = parsed.positionals[0];
        const reason = parsed.positionals.slice(1).join(" ").trim();
        if (!requestId || !reason) {
          throw new Error("Usage: unsouped dispute <requestId> <reason>");
        }
        const res = await client.dispute({ requestId, reason }, reqOpts);
        const { telemetry, ...data } = res;
        await emitOutput({
          io,
          command,
          jsonEnvelope,
          quiet,
          outputPath,
          telemetry,
          envelopeData: data,
          plainText: `Dispute ${res.id}: status=${res.status}, creditsRefunded=${res.creditsRefunded} (${res.resolutionNote})\n`,
        });
        return EXIT_CODES.OK;
      }

      default:
        throw new Error(`Unknown command "${command}". Run "unsouped --help" for usage.`);
    }
  } catch (err) {
    const code = exitCodeForError(err);
    if (err instanceof UnsoupedError) {
      if (jsonEnvelope) {
        io.stdout(
          `${JSON.stringify(
            {
              ok: false,
              command,
              error: {
                name: err.name,
                status: err.status,
                code: err.code,
                message: err.message,
                retryable: err.retryable,
                creditsCharged: err.creditsCharged,
                rejectCode: err.rejectCode,
                requestId: err.requestId,
              },
              telemetry: err.telemetry,
            },
            null,
            2,
          )}\n`,
        );
      } else {
        io.stderr(
          `Error [${err.status} ${err.code}] (${err.creditsCharged} cr charged): ${err.message}\n`,
        );
        const tel = formatTelemetryLine(err.telemetry);
        if (tel) io.stderr(tel);
      }
      return code;
    }

    const message = err instanceof Error ? err.message : String(err);
    if (jsonEnvelope) {
      io.stdout(
        `${JSON.stringify({ ok: false, command, error: { code: "CLI_ERROR", message } }, null, 2)}\n`,
      );
    } else {
      io.stderr(`Error: ${message}\n`);
    }
    return message.startsWith("Usage:") ||
      message.startsWith("Unknown command") ||
      message.startsWith("Unknown flag") ||
      message.startsWith("Missing value") ||
      message.startsWith("Unsupported") ||
      message.startsWith("Invalid") ||
      message.startsWith("Flag ") ||
      message.startsWith("--schema")
      ? EXIT_CODES.USAGE_OR_VALIDATION
      : EXIT_CODES.ERROR;
  }
}
