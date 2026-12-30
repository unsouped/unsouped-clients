export interface ParsedCliArgs {
  readonly command: string | undefined;
  readonly positionals: string[];
  readonly flags: Record<string, string | boolean | string[]>;
}

const BOOLEAN_FLAGS = new Set([
  "zdr",
  "strict-eu",
  "no-cache",
  "wait",
  "all",
  "json-envelope",
  "allow-external-search",
  "scrape",
  "resolve-redirect-links",
  "include-subdomains",
  "no-browser",
  "quiet",
  "help",
  "version",
  "respect-robots",
  "no-respect-robots",
  "h",
  "v",
  "q",
]);

const SHORT_TO_LONG: Record<string, string> = {
  f: "format",
  o: "output",
  h: "help",
  v: "version",
  q: "quiet",
};

function parseBooleanValue(key: string, raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") {
    return true;
  }
  if (lower === "false" || lower === "0" || lower === "no") {
    return false;
  }
  throw new Error(`Flag --${key} must be a boolean (true or false), got "${raw}"`);
}

export function parseArgv(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const value = token.slice(eqIdx + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = parseBooleanValue(key, value);
        } else {
          assignFlag(flags, key, value);
        }
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith("--")) {
            throw new Error(`Missing value for flag --${key}`);
          }
          assignFlag(flags, key, next);
          i += 1;
        }
      }
      continue;
    }

    if (token.startsWith("-") && token.length === 2) {
      const shortKey = token.slice(1);
      const longKey = SHORT_TO_LONG[shortKey] ?? shortKey;
      if (BOOLEAN_FLAGS.has(shortKey) || BOOLEAN_FLAGS.has(longKey)) {
        flags[longKey] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new Error(`Missing value for flag -${shortKey}`);
        }
        assignFlag(flags, longKey, next);
        i += 1;
      }
      continue;
    }

    positionals.push(token);
  }

  const command = positionals[0];
  return {
    command,
    positionals: positionals.slice(1),
    flags,
  };
}

export function validateKnownFlags(
  flags: ParsedCliArgs["flags"],
  allowedFlags: ReadonlySet<string>,
  command: string,
): void {
  for (const key of Object.keys(flags)) {
    if (!allowedFlags.has(key)) {
      throw new Error(
        `Unknown flag --${key} for command "${command}". Run "unsouped --help" for usage.`,
      );
    }
  }
}

function assignFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string,
  value: string,
): void {
  const existing = flags[key];
  if (existing === undefined) {
    flags[key] = value;
  } else if (Array.isArray(existing)) {
    existing.push(value);
  } else if (typeof existing === "string") {
    flags[key] = [existing, value];
  } else {
    flags[key] = value;
  }
}

export function getStringFlag(
  flags: ParsedCliArgs["flags"],
  name: string,
): string | undefined {
  const val = flags[name];
  if (typeof val === "string") {
    return val;
  }
  if (Array.isArray(val) && val.length > 0) {
    return val[val.length - 1];
  }
  return undefined;
}

export function getStringListFlag(flags: ParsedCliArgs["flags"], name: string): string[] {
  const val = flags[name];
  if (typeof val === "string") {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(val)) {
    return val.flatMap((item) =>
      item
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  return [];
}

export function getBoolFlag(flags: ParsedCliArgs["flags"], name: string): boolean {
  return flags[name] === true;
}

export function getOptionalBoolFlag(
  flags: ParsedCliArgs["flags"],
  name: string,
): boolean | undefined {
  const val = flags[name];
  return typeof val === "boolean" ? val : undefined;
}

export function getIntFlag(flags: ParsedCliArgs["flags"], name: string): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || String(num) !== raw.trim()) {
    throw new Error(`Flag --${name} must be an integer (got "${raw}")`);
  }
  return num;
}
