import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runCli } from "../src/cli.js";
import { createHttpTransport } from "../src/http.js";
import { runSmokeChecks } from "../src/protocol.js";
import type { CliOptions, JsonRpcResponse, McpTransport } from "../src/types.js";

function makeMockTransport(
  handlers: Record<string, (params?: Record<string, unknown>) => JsonRpcResponse>,
  opts: { kind?: "stdio" | "http"; stdoutNoise?: string[] } = {}
): { transport: McpTransport; calls: string[]; notifications: string[]; closed: () => boolean } {
  const calls: string[] = [];
  const notifications: string[] = [];
  let isClosed = false;
  const transport: McpTransport = {
    kind: opts.kind ?? "stdio",
    async request(method, params) {
      calls.push(method);
      const handler = handlers[method];
      if (!handler) return { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } };
      return handler(params);
    },
    async notify(method) {
      notifications.push(method);
    },
    async close() {
      isClosed = true;
    },
    getStdoutViolations() {
      return opts.stdoutNoise ?? [];
    },
  };
  return { transport, calls, notifications, closed: () => isClosed };
}

const baseOpts: CliOptions = { mode: "stdio", command: "mock", args: [], timeoutMs: 2000, strict: false, json: false, expectTools: [], expectResources: [], expectPrompts: [] };

describe("protocol checks & HTTP transport", () => {
  it("passes handshake, notifications/initialized, and advertised capability lists", async () => {
    const mock = makeMockTransport({
      initialize: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "demo", version: "1.0.0" },
        },
      }),
      "tools/list": (p) =>
        p?.["cursor"] === "p2"
          ? { jsonrpc: "2.0", id: 3, result: { tools: [{ name: "t2", description: "Two", inputSchema: { type: "object" } }] } }
          : {
              jsonrpc: "2.0",
              id: 2,
              result: { tools: [{ name: "t1", description: "One", inputSchema: { type: "object" } }], nextCursor: "p2" },
            },
      "resources/list": () => ({ jsonrpc: "2.0", id: 4, result: { resources: [{ uri: "file:///a", name: "a" }] } }),
      "prompts/list": () => ({ jsonrpc: "2.0", id: 5, result: { prompts: [{ name: "p1" }] } }),
    });

    const report = await runSmokeChecks(mock.transport, baseOpts);
    assert.equal(report.exitCode, 0);
    assert.equal(report.counts.tools, 2);
    assert.equal(report.counts.resources, 1);
    assert.equal(report.counts.prompts, 1);
    assert.deepEqual(mock.notifications, ["notifications/initialized"]);
    assert.deepEqual(mock.calls, ["initialize", "tools/list", "tools/list", "resources/list", "prompts/list"]);
    assert.equal(mock.closed(), true);
  });

  it("skips resources/list and prompts/list when not advertised", async () => {
    const mock = makeMockTransport({
      initialize: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "minimal", version: "0.1.0" } },
      }),
      "tools/list": () => ({
        jsonrpc: "2.0",
        id: 2,
        result: { tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object" } }] },
      }),
    });

    const report = await runSmokeChecks(mock.transport, baseOpts);
    assert.equal(report.exitCode, 0);
    assert.deepEqual(mock.calls, ["initialize", "tools/list"]);
    assert.equal(report.counts.resources, undefined);
    assert.equal(report.counts.prompts, undefined);
  });

  it("fails with exit 1 on missing inputSchema or stdout hygiene noise", async () => {
    const mock = makeMockTransport(
      {
        initialize: () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "bad-tool", version: "1.0.0" } },
        }),
        "tools/list": () => ({
          jsonrpc: "2.0",
          id: 2,
          result: { tools: [{ name: "broken", description: "No schema" }] },
        }),
      },
      { stdoutNoise: ["debug log on stdout"] }
    );

    const report = await runSmokeChecks(mock.transport, baseOpts);
    assert.equal(report.exitCode, 1);
    assert.ok(report.findings.some((f) => f.rule === "contract/input-schema"));
    assert.ok(report.findings.some((f) => f.rule === "hygiene/stdout-noise"));
  });

  it("treats warnings as pass normally (0) and failure under --strict (1)", async () => {
    const makeWarnTransport = () =>
      makeMockTransport({
        initialize: () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "warn-srv", version: "1.0.0" } },
        }),
        "tools/list": () => ({
          jsonrpc: "2.0",
          id: 2,
          result: { tools: [{ name: "undocumented", inputSchema: { type: "object" } }] },
        }),
      }).transport;

    const normal = await runSmokeChecks(makeWarnTransport(), { ...baseOpts, strict: false });
    assert.equal(normal.exitCode, 0);
    assert.ok(normal.findings.some((f) => f.severity === "warn"));

    const strict = await runSmokeChecks(makeWarnTransport(), { ...baseOpts, strict: true });
    assert.equal(strict.exitCode, 1);
  });

  it("returns exit 2 when initialize fails or returns invalid handshake", async () => {
    const mock = makeMockTransport({
      initialize: () => ({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "Bad handshake" } }),
    });
    const code = await runCli(["--", "mock"], {
      stdout: () => {},
      stderr: () => {},
      createTransport: () => mock.transport,
    });
    assert.equal(code, 2);
    assert.equal(mock.closed(), true);
  });

  it("supports HTTP JSON + SSE responses and Mcp-Session-Id header without real network", async () => {
    const seenSessions: Array<string | null> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenSessions.push(headers.get("mcp-session-id"));
      const body = JSON.parse(String(init?.body)) as { id?: number; method: string };
      if (body.method === "initialize") {
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "http-srv", version: "1.0" } },
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream", "mcp-session-id": "sess-42" } }
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const transport = createHttpTransport("http://mock.local/mcp", 2000, mockFetch);
    const report = await runSmokeChecks(transport, { ...baseOpts, mode: "http", url: "http://mock.local/mcp" });
    assert.equal(report.exitCode, 0);
    assert.equal(report.counts.tools, 1);
    assert.deepEqual(seenSessions, [null, "sess-42", "sess-42"]);
  });

  it("returns exit 2 on HTTP transport failure or timeout", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const code = await runCli(["--url", "http://mock.local/mcp", "--json"], {
      stdout: () => {},
      stderr: () => {},
      createTransport: (o) => createHttpTransport(o.url!, o.timeoutMs, failingFetch),
    });
    assert.equal(code, 2);
  });

  it("forwards custom headers on HTTP requests and notifications without overriding Mcp-Session-Id", async () => {
    const seen: Array<{ method: string; auth: string | null; key: string | null; session: string | null }> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as { id?: number; method: string };
      seen.push({
        method: body.method,
        auth: headers.get("authorization"),
        key: headers.get("x-api-key"),
        session: headers.get("mcp-session-id"),
      });
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "auth-srv" } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "srv-sess" } }
        );
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const transport = createHttpTransport("http://mock.local/mcp", 2000, mockFetch, {
      Authorization: "Bearer tok:1",
      "X-Api-Key": "k1",
      "mCp-SeSsIoN-iD": "override-attempt",
    });
    const report = await runSmokeChecks(transport, { ...baseOpts, mode: "http", url: "http://mock.local/mcp" });
    assert.equal(report.exitCode, 0);
    assert.deepEqual(seen, [
      { method: "initialize", auth: "Bearer tok:1", key: "k1", session: null },
      { method: "notifications/initialized", auth: "Bearer tok:1", key: "k1", session: "srv-sess" },
      { method: "tools/list", auth: "Bearer tok:1", key: "k1", session: "srv-sess" },
    ]);
  });

  it("enforces --expect-resource and --expect-prompt when listed, missing, or -32601", async () => {
    const full = makeMockTransport({
      initialize: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "demo", version: "1.0.0" } },
      }),
      "tools/list": () => ({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "t1", description: "One", inputSchema: { type: "object" } }] } }),
      "resources/list": () => ({ jsonrpc: "2.0", id: 3, result: { resources: [{ uri: "file:///a", name: "a" }] } }),
      "prompts/list": () => ({ jsonrpc: "2.0", id: 4, result: { prompts: [{ name: "p1" }] } }),
    });
    const passReport = await runSmokeChecks(full.transport, { ...baseOpts, expectResources: ["file:///a"], expectPrompts: ["p1"] });
    assert.equal(passReport.exitCode, 0);

    const missing = makeMockTransport({
      initialize: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "demo", version: "1.0.0" } },
      }),
      "tools/list": () => ({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "t1", description: "One", inputSchema: { type: "object" } }] } }),
      "resources/list": () => ({ jsonrpc: "2.0", id: 3, result: { resources: [{ uri: "file:///a", name: "a" }] } }),
      "prompts/list": () => ({ jsonrpc: "2.0", id: 4, result: { prompts: [{ name: "p1" }] } }),
    });
    const missReport = await runSmokeChecks(missing.transport, { ...baseOpts, expectResources: ["file:///missing"], expectPrompts: ["missing-prompt"] });
    assert.equal(missReport.exitCode, 1);
    assert.ok(missReport.findings.some((f) => f.rule === "expect/resource-missing"));
    assert.ok(missReport.findings.some((f) => f.rule === "expect/prompt-missing"));

    const notImplemented = makeMockTransport({
      initialize: () => ({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "minimal", version: "1.0.0" } },
      }),
      "tools/list": () => ({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "t1", description: "One", inputSchema: { type: "object" } }] } }),
    });
    const unimplReport = await runSmokeChecks(notImplemented.transport, { ...baseOpts, expectResources: ["file:///a"], expectPrompts: ["p1"] });
    assert.equal(unimplReport.exitCode, 1);
    assert.ok(notImplemented.calls.includes("resources/list"));
    assert.ok(notImplemented.calls.includes("prompts/list"));
    assert.ok(unimplReport.findings.some((f) => f.rule === "expect/resource-missing"));
    assert.ok(unimplReport.findings.some((f) => f.rule === "expect/prompt-missing"));
  });
});
