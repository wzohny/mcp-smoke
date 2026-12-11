export type ExitCode = 0 | 1 | 2;
export type Severity = "error" | "warn";

export interface Finding {
  severity: Severity;
  rule: string;
  message: string;
}

export interface CliOptions {
  mode: "stdio" | "http" | "help" | "version";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  strict: boolean;
  json: boolean;
  expectTools: string[];
  expectResources: string[];
  expectPrompts: string[];
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpTransport {
  readonly kind: "stdio" | "http";
  request(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse>;
  notify(method: string, params?: Record<string, unknown>): Promise<void>;
  close(): Promise<void>;
  getStdoutViolations(): string[];
}

export interface SmokeReport {
  exitCode: ExitCode;
  transport: "stdio" | "http";
  protocolVersion?: string;
  serverInfo?: { name: string; version?: string };
  counts: { tools: number; resources?: number; prompts?: number };
  findings: Finding[];
}

export class FatalSmokeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalSmokeError";
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
