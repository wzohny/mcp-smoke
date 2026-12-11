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
  --expect-tool <name>     Require a listed tool name (repeatable)
  --expect-resource <uri>  Require a listed resource URI (repeatable)
  --expect-prompt <name>   Require a listed prompt name (repeatable)
  --json                Output JSON report
  -h, --help            Show help
  -v, --version         Show version`;

// Returns the flag value and the index of the last consumed argv entry.
function readVal(argv: string[], i: number, flag: string, inline?: string): [string, number] {
  const value = inline ?? argv[i + 1];
  if (value === undefined || inline === "") throw new FatalSmokeError(`Missing value for ${flag}`);
  return [value, inline !== undefined ? i : i + 1];
}

export function parseArgs(argv: string[]): CliOptions {
  let url: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let strict = false;
  let json = false;
  const expectTools: string[] = [];
  const expectResources: string[] = [];
  const expectPrompts: string[] = [];
  const headers: Record<string, string> = {};
  let command: string | undefined;
  let cmdArgs: string[] = [];
  const base = () => ({ timeoutMs, strict, json, expectTools, expectResources, expectPrompts });

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      const rest = argv.slice(i + 1);
      if (rest.length === 0 || !rest[0]) throw new FatalSmokeError("Expected command after '--'");
      command = rest[0];
      cmdArgs = rest.slice(1);
      break;
    }
    if (token === "-h" || token === "--help") return { mode: "help", ...base() };
    if (token === "-v" || token === "--version") return { mode: "version", ...base() };
    if (token === "--strict") { strict = true; continue; }
    if (token === "--json") { json = true; continue; }

    const eq = token.indexOf("=");
    const flag = eq >= 0 ? token.slice(0, eq) : token;
    const inline = eq >= 0 ? token.slice(eq + 1) : undefined;

    if (flag === "--url" || flag === "--expect-tool" || flag === "--expect-resource" || flag === "--expect-prompt" || flag === "--timeout" || flag === "--header") {
      const [raw, nextI] = readVal(argv, i, flag, inline);
      i = nextI;
      if (flag === "--url") url = raw;
      else if (flag === "--expect-tool") expectTools.push(raw);
      else if (flag === "--expect-resource") expectResources.push(raw);
      else if (flag === "--expect-prompt") expectPrompts.push(raw);
      else if (flag === "--header") {
        const colon = raw.indexOf(":");
        const name = colon >= 0 ? raw.slice(0, colon).trim() : "";
        if (!name) throw new FatalSmokeError(`Invalid --header value '${raw}' (expected 'Name: value')`);
        headers[name] = raw.slice(colon + 1).trim();
      } else {
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed <= 0) throw new FatalSmokeError(`Invalid --timeout value: '${raw}'`);
        timeoutMs = parsed;
      }
      continue;
    }
    throw new FatalSmokeError(`Unknown argument: '${token}'. Run with --help for usage.`);
  }

  if (url !== undefined && command !== undefined) throw new FatalSmokeError("Specify either --url <endpoint> or -- <cmd> [args...], not both");
  if (command !== undefined && Object.keys(headers).length > 0) throw new FatalSmokeError("--header is only supported with --url <endpoint>");
  if (url !== undefined) {
    let parsedUrl: URL;
    try { parsedUrl = new URL(url); } catch { throw new FatalSmokeError(`Invalid --url value: '${url}'`); }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new FatalSmokeError(`Unsupported URL protocol '${parsedUrl.protocol}' (expected http: or https:)`);
    return { mode: "http", url: parsedUrl.toString(), ...(Object.keys(headers).length > 0 ? { headers } : {}), ...base() };
  }
  if (command !== undefined) return { mode: "stdio", command, args: cmdArgs, ...base() };
  throw new FatalSmokeError("Missing target: provide -- <cmd> [args...] or --url <endpoint>");
}
