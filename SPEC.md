# SPEC.md — mcp-smoke (v0.1.0)

## Purpose
`mcp-smoke` is a fast, non-destructive CLI smoke-test and contract gate for Model Context Protocol (MCP) servers. It verifies that a server starts, completes protocol initialization, exposes valid capability metadata without hanging, and—for `stdio` servers—keeps `stdout` free of non-JSON-RPC noise.

## Transports
- **stdio:** Spawns a command + arguments (`-- <cmd> [args...]`), sends JSON-RPC 2.0 messages over `stdin`, and reads newline-delimited JSON-RPC responses from `stdout`.
- **Streamable HTTP:** Sends `initialize` via HTTP POST to `--url <endpoint>` (with optional repeatable `--header <name: value>` headers, preserving `Mcp-Session-Id`) and verifies a valid JSON-RPC response.

## Checks (v0.1.0 — Read-Only)
1. **Handshake:** Sends `initialize` with a supported `protocolVersion`, `capabilities`, and `clientInfo`, validates a JSON-RPC `result` containing `serverInfo` and `capabilities`, and sends `notifications/initialized`.
2. **Capability discovery:** Queries `tools/list` (and `resources/list` / `prompts/list` when declared or requested).
3. **Tool contract check:** Confirms each listed tool has a non-empty `name` and a valid JSON Schema object for `inputSchema`.
4. **Optional expectations:** Supports expected tool (`--expect-tool <name>`), resource (`--expect-resource <uri>`), and prompt (`--expect-prompt <name>`) checks and strict/warning modes via flags.
5. **Stdout hygiene (`stdio` only):** Flags non-JSON-RPC lines emitted on `stdout` that can corrupt client framing.
6. **Timeout & cleanup:** Enforces `--timeout <ms>` and terminates spawned child processes cleanly on completion, failure, or timeout.

## Non-Goals (v0.1.0)
- Executing `tools/call` or mutating external state.
- Interactive TUI/browser debugging or full LLM agent evaluation suites.

## Exit Codes
- `0`: All checks passed.
- `1`: Contract, schema, stdout hygiene, or expected-capability check failed (or warning treated as failure under `--strict`).
- `2`: Invalid CLI usage/config, connection failure, non-zero process exit before valid handshake, or timeout.