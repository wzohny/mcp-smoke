import { FatalSmokeError, isPlainObject, type JsonRpcResponse, type McpTransport } from "./types.js";

export type FetchLike = typeof fetch;

function parseSseResponse(body: string, expectedId: number): JsonRpcResponse | undefined {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n")
      .trim();
    if (!data || data === "[DONE]") continue;
    try {
      const parsed: unknown = JSON.parse(data);
      if (isPlainObject(parsed) && parsed["jsonrpc"] === "2.0" && parsed["id"] === expectedId) {
        return parsed as unknown as JsonRpcResponse;
      }
    } catch { /* keep scanning SSE blocks */ }
  }
  return undefined;
}

export function createHttpTransport(
  url: string,
  timeoutMs: number,
  fetchFn: FetchLike = fetch,
  customHeaders: Record<string, string> = {}
): McpTransport {
  const deadline = Date.now() + timeoutMs;
  const extraHeaders = Object.fromEntries(
    Object.entries(customHeaders).filter(([k]) => k.toLowerCase() !== "mcp-session-id")
  );
  let nextId = 1;
  let sessionId: string | undefined;

  const post = async (payload: Record<string, unknown>, id?: number): Promise<JsonRpcResponse | undefined> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new FatalSmokeError(`Timed out after ${timeoutMs}ms calling ${url}`);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    };

    let res: Response;
    try {
      res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(payload), signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) throw new FatalSmokeError(`Timed out after ${timeoutMs}ms calling ${url}`);
      throw new FatalSmokeError(`HTTP connection failed for ${url}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }

    const nextSession = res.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).trim().slice(0, 200);
      throw new FatalSmokeError(`HTTP ${res.status} from ${url}${text ? `: ${text}` : ""}`);
    }
    if (id === undefined) return undefined;

    const text = await res.text();
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const sse = parseSseResponse(text, id);
      if (!sse) throw new FatalSmokeError(`No matching JSON-RPC response (id=${id}) in SSE stream from ${url}`);
      return sse;
    }

    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new FatalSmokeError(`Invalid JSON response from ${url}`); }
    if (!isPlainObject(parsed) || parsed["jsonrpc"] !== "2.0") {
      throw new FatalSmokeError(`Invalid JSON-RPC 2.0 response from ${url}`);
    }
    return parsed as unknown as JsonRpcResponse;
  };

  return {
    kind: "http",
    async request(method, params) {
      const id = nextId++;
      const res = await post({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }, id);
      if (!res) throw new FatalSmokeError(`Empty response for '${method}' from ${url}`);
      return res;
    },
    async notify(method, params) {
      await post({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
    },
    async close() {},
    getStdoutViolations: () => [],
  };
}
