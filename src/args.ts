import { CliOptions, FatalSmokeError } from "./types.js";

export const DEFAULT_TIMEOUT_MS = 10_000;

export const USAGE_TEXT = `mcp-smoke — non-destructive smoke test and contract gate for MCP servers

Usage:
  mcp-smoke [options] -- <cmd> [args...]
  mcp-smoke [options] --url <endpoint>

Options:
  --url <endpoint>        Streamable HTTP MCP endpoint URL
  --header <name: value>  Custom HTTP header (repeatable, --url only)
  --timeout <ms>          Timeout in ms (default: ${DEFAULT_TIMEOUT_MS})
  --strict              Treat warnings as failures (exit 1)
  --expect-tool <name>  Require a listed tool name (repeatable)
  --json                Output JSON report
  -h, --help            Show help
  -v, --version         Show version`;

function readVal(argv: string[], i: number, flag: string, inline?: string): [string, number] {
  if (inline !== undefined) {
    if (!inline) throw new FatalSmokeError(`Missing value for ${flag}`);
    return [inline, i];
  }
  const next = argv[i + 1];
  if (next === undefined) throw new FatalSmokeError(`Missing value for ${flag}`);
  return [next, i + 1];
}

export function parseArgs(argv: string[]): CliOptions {
  let url: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let strict = false;
  let json = false;
  const expectTools: string[] = [];
  const headers: Record<string, string> = {};
  let command: string | undefined;
  let cmdArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      const rest = argv.slice(i + 1);
      if (rest.length === 0 || !rest[0]) throw new FatalSmokeError("Expected command after '--'");
      command = rest[0];
      cmdArgs = rest.slice(1);
      break;
    }
    if (token === "-h" || token === "--help") return { mode: "help", timeoutMs, strict, json, expectTools };
    if (token === "-v" || token === "--version") return { mode: "version", timeoutMs, strict, json, expectTools };
    if (token === "--strict") { strict = true; continue; }
    if (token === "--json") { json = true; continue; }

    const eq = token.indexOf("=");
    const flag = eq >= 0 ? token.slice(0, eq) : token;
    const inline = eq >= 0 ? token.slice(eq + 1) : undefined;

    if (flag === "--url") { [url, i] = readVal(argv, i, "--url", inline); continue; }
    if (flag === "--header") {
      const [raw, nextI] = readVal(argv, i, "--header", inline);
      const colon = raw.indexOf(":");
      const name = colon >= 0 ? raw.slice(0, colon).trim() : "";
      if (!name) throw new FatalSmokeError(`Invalid --header value '${raw}' (expected 'Name: value')`);
      headers[name] = raw.slice(colon + 1).trim();
      i = nextI;
      continue;
    }
    if (flag === "--expect-tool") {
      const [name, nextI] = readVal(argv, i, "--expect-tool", inline);
      expectTools.push(name);
      i = nextI;
      continue;
    }
    if (flag === "--timeout") {
      const [raw, nextI] = readVal(argv, i, "--timeout", inline);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) throw new FatalSmokeError(`Invalid --timeout value: '${raw}'`);
      timeoutMs = parsed;
      i = nextI;
      continue;
    }
    throw new FatalSmokeError(`Unknown argument: '${token}'. Run with --help for usage.`);
  }

  if (url !== undefined && command !== undefined) {
    throw new FatalSmokeError("Specify either --url <endpoint> or -- <cmd> [args...], not both");
  }
  if (command !== undefined && Object.keys(headers).length > 0) {
    throw new FatalSmokeError("--header is only supported with --url <endpoint>");
  }
  if (url !== undefined) {
    let parsedUrl: URL;
    try { parsedUrl = new URL(url); } catch { throw new FatalSmokeError(`Invalid --url value: '${url}'`); }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new FatalSmokeError(`Unsupported URL protocol '${parsedUrl.protocol}' (expected http: or https:)`);
    }
    return { mode: "http", url: parsedUrl.toString(), ...(Object.keys(headers).length > 0 ? { headers } : {}), timeoutMs, strict, json, expectTools };
  }
  if (command !== undefined) return { mode: "stdio", command, args: cmdArgs, timeoutMs, strict, json, expectTools };
  throw new FatalSmokeError("Missing target: provide -- <cmd> [args...] or --url <endpoint>");
}
