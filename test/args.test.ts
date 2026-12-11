import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TIMEOUT_MS, parseArgs } from "../src/args.js";
import { runCli } from "../src/cli.js";

describe("parseArgs & CLI usage", () => {
  it("parses stdio command and preserves child flags after --", () => {
    const opts = parseArgs(["--strict", "--timeout", "2500", "--", "node", "srv.js", "--port", "3000"]);
    assert.equal(opts.mode, "stdio");
    assert.equal(opts.command, "node");
    assert.deepEqual(opts.args, ["srv.js", "--port", "3000"]);
    assert.equal(opts.timeoutMs, 2500);
    assert.equal(opts.strict, true);
  });

  it("parses --url, --expect-tool, --expect-resource, --expect-prompt, --json, and defaults", () => {
    const opts = parseArgs([
      "--url=https://localhost:8443/mcp",
      "--expect-tool", "ping",
      "--expect-resource", "file:///a",
      "--expect-resource=file:///b",
      "--expect-prompt", "summarize",
      "--expect-prompt=review",
      "--json",
    ]);
    assert.equal(opts.mode, "http");
    assert.equal(opts.url, "https://localhost:8443/mcp");
    assert.equal(opts.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(opts.json, true);
    assert.deepEqual(opts.expectTools, ["ping"]);
    assert.deepEqual(opts.expectResources, ["file:///a", "file:///b"]);
    assert.deepEqual(opts.expectPrompts, ["summarize", "review"]);
  });

  it("parses repeatable --header and splits on first colon only", () => {
    const opts = parseArgs([
      "--url", "https://localhost:8443/mcp",
      "--header", "Authorization: Bearer a:b",
      "--header=X-Api-Key: key:123",
    ]);
    assert.deepEqual(opts.headers, {
      Authorization: "Bearer a:b",
      "X-Api-Key": "key:123",
    });
  });

  it("returns exit code 0 for --help and --version", async () => {
    const out: string[] = [];
    const io = { stdout: (s: string) => out.push(s), stderr: () => {} };
    assert.equal(await runCli(["--help"], io), 0);
    assert.match(out[0]!, /mcp-smoke/);
    assert.equal(await runCli(["--version"], io), 0);
    assert.match(out[1]!, /^\d+\.\d+\.\d+/);
  });

  it("returns exit code 2 for invalid CLI arguments", async () => {
    const cases = [
      [],
      ["--unknown"],
      ["--timeout", "0", "--", "node"],
      ["--timeout", "abc", "--", "node"],
      ["--url", "ftp://example.com"],
      ["--url", "https://example.com", "--", "node"],
      ["--url", "https://example.com", "--header", "NoColon"],
      ["--url", "https://example.com", "--header", ": value"],
      ["--url", "https://example.com", "--header="],
      ["--url", "https://example.com", "--header"],
      ["--url", "https://example.com", "--expect-resource"],
      ["--url", "https://example.com", "--expect-resource="],
      ["--url", "https://example.com", "--expect-prompt"],
      ["--url", "https://example.com", "--expect-prompt="],
      ["--header", "X-Test: 1", "--", "node"],
      ["--"],
    ];
    for (const argv of cases) {
      const errs: string[] = [];
      const code = await runCli(argv, { stdout: () => {}, stderr: (s) => errs.push(s) });
      assert.equal(code, 2, `Expected exit 2 for ${JSON.stringify(argv)}`);
      assert.ok(errs.length > 0);
    }
  });
});
