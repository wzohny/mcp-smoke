import { spawn, type ChildProcess } from "node:child_process";
import { FatalSmokeError, isPlainObject, type JsonRpcResponse, type McpTransport } from "./types.js";

export type SpawnLike = (cmd: string, args: string[], opts: { stdio: ["pipe", "pipe", "pipe"] }) => ChildProcess;

export function createStdioTransport(command: string, args: string[], timeoutMs: number, spawnFn: SpawnLike = spawn): McpTransport {
  const deadline = Date.now() + timeoutMs;
  let child: ChildProcess;
  try {
    child = spawnFn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  } catch (err) {
    throw new FatalSmokeError(`Failed to spawn '${command}': ${err instanceof Error ? err.message : String(err)}`);
  }
  const pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const stdoutViolations: string[] = [];
  const closeWaiters: Array<() => void> = [];
  let nextId = 1;
  let stdoutBuf = "";
  let stderrBuf = "";
  let closed = false;
  let exitReason: string | undefined;
  let closingGracefully = false;

  const failPending = (reason: string) => {
    for (const [id, entry] of pending) { clearTimeout(entry.timer); pending.delete(id); entry.reject(new FatalSmokeError(reason)); }
  };

  const recordNoise = (line: string) => { if (stdoutViolations.length < 50) stdoutViolations.push(line.slice(0, 160)); };

  const processLine = (raw: string) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { recordNoise(line); return; }
    if (!isPlainObject(parsed) || parsed["jsonrpc"] !== "2.0") { recordNoise(line); return; }

    const hasMethod = typeof parsed["method"] === "string";
    const id = parsed["id"];
    if (!hasMethod && typeof id === "number") {
      const entry = pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.resolve(parsed as unknown as JsonRpcResponse);
      }
    } else if (!hasMethod && id === undefined) {
      recordNoise(line);
    }
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    for (let idx = stdoutBuf.indexOf("\n"); idx >= 0; idx = stdoutBuf.indexOf("\n")) {
      processLine(stdoutBuf.slice(0, idx));
      stdoutBuf = stdoutBuf.slice(idx + 1);
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    if (stderrBuf.length < 2048) stderrBuf += chunk.slice(0, 2048 - stderrBuf.length);
  });

  child.on("error", (err) => {
    exitReason = `Failed to spawn '${command}': ${err.message}`;
    closed = true;
    failPending(exitReason);
    for (const done of closeWaiters.splice(0)) done();
  });

  child.on("close", (code, signal) => {
    if (stdoutBuf.length > 0) { processLine(stdoutBuf); stdoutBuf = ""; }
    closed = true;
    if (!closingGracefully && !exitReason) {
      const detail = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      const stderrNote = stderrBuf.trim() ? ` (stderr: ${stderrBuf.trim().slice(0, 240)})` : "";
      exitReason = `Process '${command}' exited with ${detail} before completing checks${stderrNote}`;
      failPending(exitReason);
    }
    for (const done of closeWaiters.splice(0)) done();
  });

  const writeMsg = (msg: Record<string, unknown>) => {
    if (closed || !child.stdin || child.stdin.destroyed) throw new FatalSmokeError(exitReason ?? `Cannot write to closed process '${command}'`);
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  };

  return {
    kind: "stdio",
    request(method, params) {
      if (closed) return Promise.reject(new FatalSmokeError(exitReason ?? `Process '${command}' is closed`));
      const remaining = deadline - Date.now();
      if (remaining <= 0) return Promise.reject(new FatalSmokeError(`Timed out after ${timeoutMs}ms waiting for '${method}'`));
      const id = nextId++;
      return new Promise<JsonRpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new FatalSmokeError(`Timed out after ${timeoutMs}ms waiting for '${method}'`)); }, remaining);
        pending.set(id, { resolve, reject, timer });
        try { writeMsg({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }); }
        catch (err) { clearTimeout(timer); pending.delete(id); reject(err instanceof Error ? err : new FatalSmokeError(String(err))); }
      });
    },
    async notify(method, params) { writeMsg({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }); },
    async close() {
      closingGracefully = true;
      for (const [id, entry] of pending) { clearTimeout(entry.timer); pending.delete(id); }
      if (closed) return;
      try { child.stdin?.end(); } catch { /* ignore */ }
      await new Promise<void>((resolve) => {
        if (closed) return resolve();
        const done = () => { clearTimeout(termTimer); clearTimeout(killTimer); resolve(); };
        closeWaiters.push(done);
        const termTimer = setTimeout(() => { if (!closed) try { child.kill("SIGTERM"); } catch { done(); } }, 150);
        const killTimer = setTimeout(() => { if (!closed) { try { child.kill("SIGKILL"); } catch { /* ignore */ } done(); } }, 500);
      });
    },
    getStdoutViolations: () => [...stdoutViolations],
  };
}
