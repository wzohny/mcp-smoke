#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs, USAGE_TEXT } from "./args.js";
import { createHttpTransport } from "./http.js";
import { runSmokeChecks } from "./protocol.js";
import { createStdioTransport } from "./stdio.js";
import { type CliOptions, type ExitCode, type McpTransport, type SmokeReport } from "./types.js";

function getPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
    return pkg.version ?? "0.1.1";
  } catch {
    return "0.1.1";
  }
}

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  createTransport?: (options: CliOptions) => McpTransport;
}

const defaultIo: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

function formatHumanReport(report: SmokeReport): string {
  const srv = report.serverInfo ? `${report.serverInfo.name}${report.serverInfo.version ? `@${report.serverInfo.version}` : ""}` : "unknown";
  const parts = [`tools=${report.counts.tools}`];
  if (report.counts.resources !== undefined) parts.push(`resources=${report.counts.resources}`);
  if (report.counts.prompts !== undefined) parts.push(`prompts=${report.counts.prompts}`);
  const lines = [`[${report.exitCode === 0 ? "PASS" : "FAIL"}] ${srv} (${report.transport}, protocol ${report.protocolVersion ?? "?"}): ${parts.join(", ")}`];
  for (const f of report.findings) lines.push(`  ${f.severity.toUpperCase()} [${f.rule}] ${f.message}`);
  return lines.join("\n");
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<ExitCode> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  if (options.mode === "help") { io.stdout(USAGE_TEXT); return 0; }
  if (options.mode === "version") { io.stdout(getPackageVersion()); return 0; }

  const buildTransport = io.createTransport ?? ((opts: CliOptions) =>
    opts.mode === "http" ? createHttpTransport(opts.url!, opts.timeoutMs, fetch, opts.headers) : createStdioTransport(opts.command!, opts.args ?? [], opts.timeoutMs));

  try {
    const report = await runSmokeChecks(buildTransport(options), options);
    io.stdout(options.json ? JSON.stringify(report, null, 2) : formatHumanReport(report));
    return report.exitCode;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) io.stdout(JSON.stringify({ exitCode: 2, error: msg }, null, 2));
    else io.stderr(`Fatal: ${msg}`);
    return 2;
  }
}

let isMain = false;
if (process.argv[1]) {
  try { isMain = import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { isMain = false; }
}
if (isMain) runCli(process.argv.slice(2)).then((code) => { process.exitCode = code; });
