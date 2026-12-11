# mcp-smoke

Zero-dependency CLI smoke-test and contract gate for Model Context Protocol (MCP) servers.

Verifies that an MCP server starts cleanly, completes the `initialize` + `notifications/initialized` handshake, exposes valid capability metadata (`tools/list`, plus `resources/list` and `prompts/list` when advertised) without hanging, and—for `stdio` servers—keeps `stdout` free of non-JSON-RPC noise.

## Quickstart

Check a `stdio` MCP server:

```bash
npx @wzohny/mcp-smoke -- node ./dist/server.js
```

Check a Streamable HTTP MCP server:

```bash
npx @wzohny/mcp-smoke --url http://localhost:3000/mcp
```

## CLI Options

- `-- <cmd> [args...]`: Spawn a `stdio` MCP server command with arguments
- `--url <endpoint>`: Target a Streamable HTTP MCP endpoint (`http://` or `https://`)
- `--header <name: value>`: Send a custom HTTP header on `--url` requests (repeatable; `Mcp-Session-Id` cannot be overridden)
- `--timeout <ms>`: Overall smoke-test timeout in milliseconds (default: `10000`)
- `--strict`: Treat warnings (such as missing tool descriptions or missing `inputSchema.type`) as failures (exit `1`)
- `--expect-tool <name>`: Require a tool name to be present in `tools/list` (repeatable)
- `--expect-resource <uri>`: Require a resource URI to be present in `resources/list` (repeatable)
- `--expect-prompt <name>`: Require a prompt name to be present in `prompts/list` (repeatable)
- `--json`: Output machine-readable JSON report
- `-h`, `--help`: Print usage information
- `-v`, `--version`: Print package version

## Checks (v0.1.0 — Read-Only)

1. **Handshake:** Sends `initialize` (`protocolVersion`, `capabilities`, `clientInfo`), validates `result` (`protocolVersion`, `capabilities`, `serverInfo.name`), and sends `notifications/initialized`.
2. **Capability discovery:** Queries `tools/list` (with cursor pagination), plus `resources/list` and `prompts/list` when declared in server `capabilities`.
3. **Tool contract check:** Confirms each tool has a non-empty `name` and an object `inputSchema` (warns if `description` or `inputSchema.type` is missing).
4. **Stdout hygiene (`stdio` only):** Flags any non-JSON-RPC 2.0 lines written to `stdout`.
5. **Timeout & cleanup:** Enforces `--timeout <ms>` and cleanly terminates spawned child processes on completion, failure, or timeout.

## Exit Codes

- `0`: All checks passed (warnings allowed unless `--strict` is set)
- `1`: Contract, schema, stdout hygiene, expected-capability (`--expect-tool`, `--expect-resource`, `--expect-prompt`), or `--strict` warning check failed
- `2`: Invalid CLI usage, connection/spawn failure, non-zero process exit before handshake, invalid handshake, or timeout

## CI Usage (GitHub Actions)

### `stdio` MCP server

```yaml
- name: Run mcp-smoke (stdio)
  run: npx --yes @wzohny/mcp-smoke --strict --timeout 15000 --expect-tool example_tool -- node ./dist/index.js
```

### Streamable HTTP MCP server

```yaml
- name: Run mcp-smoke (HTTP)
  run: npx --yes @wzohny/mcp-smoke --strict --json --url https://example.com/mcp
```

## Development

```bash
npm install
npm run check
```

---

*Built by Wael Zohny — crafting simple, deterministic AI tools at [Yosr AI](https://yosr.ai).*
