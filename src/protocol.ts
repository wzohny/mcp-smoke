import { type CliOptions, FatalSmokeError, type Finding, isPlainObject, type McpTransport, type SmokeReport } from "./types.js";

const MAX_PAGES = 20;
const PROTOCOL_VERSION = "2025-03-26";

async function listPaged(transport: McpTransport, method: string, resultKey: string, findings: Finding[]): Promise<{ items: unknown[]; methodNotFound: boolean; ok: boolean }> {
  const items: unknown[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await transport.request(method, cursor ? { cursor } : {});
    if (res.error) {
      if (res.error.code === -32601) return { items, methodNotFound: true, ok: false };
      findings.push({ severity: "error", rule: `contract/${method}`, message: `${method} error (${res.error.code}): ${res.error.message}` });
      return { items, methodNotFound: false, ok: false };
    }
    if (!isPlainObject(res.result) || !Array.isArray(res.result[resultKey])) {
      findings.push({ severity: "error", rule: `contract/${method}`, message: `${method} result missing '${resultKey}' array` });
      return { items, methodNotFound: false, ok: false };
    }
    items.push(...(res.result[resultKey] as unknown[]));
    const next = res.result["nextCursor"];
    if (typeof next !== "string" || !next) return { items, methodNotFound: false, ok: true };
    cursor = next;
  }
  findings.push({ severity: "warn", rule: `contract/${method}-pagination`, message: `${method} exceeded ${MAX_PAGES} pages` });
  return { items, methodNotFound: false, ok: true };
}

function validateTools(rawTools: unknown[], expectTools: string[], findings: Finding[]): number {
  const names = new Set<string>();
  let count = 0;
  const add = (severity: Finding["severity"], rule: string, message: string) => findings.push({ severity, rule, message });
  for (let i = 0; i < rawTools.length; i++) {
    const tool = rawTools[i];
    if (!isPlainObject(tool)) { add("error", "contract/tool-shape", `Tool #${i} is not an object`); continue; }
    const name = tool["name"];
    const label = typeof name === "string" && name.trim() ? name.trim() : `#${i}`;
    if (typeof name !== "string" || !name.trim()) add("error", "contract/tool-name", `Tool #${i} missing non-empty name`);
    else { names.add(name); count++; }

    const schema = tool["inputSchema"];
    if (!isPlainObject(schema)) {
      add("error", "contract/input-schema", `Tool '${label}' missing object inputSchema`);
    } else {
      const sType = schema["type"];
      if (sType !== undefined && typeof sType !== "string" && !Array.isArray(sType)) {
        add("error", "contract/input-schema", `Tool '${label}' inputSchema.type must be string or string[]`);
      } else if (sType === undefined && !schema["$schema"] && !schema["anyOf"] && !schema["oneOf"] && !schema["allOf"]) {
        add("warn", "schema/missing-type", `Tool '${label}' inputSchema has no 'type'`);
      }
    }
    if (typeof tool["description"] !== "string" || !tool["description"].trim()) {
      add("warn", "contract/tool-description", `Tool '${label}' is missing a description`);
    }
  }
  for (const expected of expectTools) {
    if (!names.has(expected)) add("error", "expect/tool-missing", `Expected tool '${expected}' not listed`);
  }
  return count;
}

function validateNamedItems(items: unknown[], kind: "resource" | "prompt", requireUri: boolean, expected: string[], findings: Finding[]): number {
  const seen = new Set<string>();
  items.forEach((item, i) => {
    const hasName = isPlainObject(item) && typeof item["name"] === "string" && item["name"].trim().length > 0;
    const hasUri = !requireUri || (isPlainObject(item) && typeof item["uri"] === "string" && item["uri"].trim().length > 0);
    const want = requireUri ? "'uri' and 'name'" : "'name'";
    if (!hasName || !hasUri) findings.push({ severity: "error", rule: `contract/${kind}-shape`, message: `${kind} #${i} must have non-empty ${want}` });
    else seen.add(String(item[requireUri ? "uri" : "name"]));
  });
  for (const exp of expected) {
    if (!seen.has(exp)) findings.push({ severity: "error", rule: `expect/${kind}-missing`, message: `Expected ${kind} '${exp}' not listed` });
  }
  return items.length;
}

export async function runSmokeChecks(transport: McpTransport, options: CliOptions): Promise<SmokeReport> {
  const findings: Finding[] = [];
  let protocolVersion = "";
  let serverInfo: { name: string; version?: string } = { name: "" };
  let toolsCount = 0;
  let resourcesCount: number | undefined;
  let promptsCount: number | undefined;

  try {
    const initRes = await transport.request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "mcp-smoke", version: "0.1.1" } });
    if (initRes.error) throw new FatalSmokeError(`Handshake failed (${initRes.error.code}): ${initRes.error.message}`);
    if (!isPlainObject(initRes.result)) throw new FatalSmokeError("Invalid initialize response: missing result");

    const pv = initRes.result["protocolVersion"];
    const caps = initRes.result["capabilities"];
    const info = initRes.result["serverInfo"];
    if (typeof pv !== "string" || !pv.trim() || !isPlainObject(caps) || !isPlainObject(info)) {
      throw new FatalSmokeError("Invalid initialize result: missing protocolVersion, capabilities, or serverInfo");
    }
    const sName = info["name"];
    if (typeof sName !== "string" || !sName.trim()) throw new FatalSmokeError("Invalid initialize result: missing serverInfo.name");
    protocolVersion = pv;
    const sVer = info["version"];
    if (typeof sVer === "string" && sVer.trim()) serverInfo = { name: sName, version: sVer };
    else { serverInfo = { name: sName }; findings.push({ severity: "warn", rule: "handshake/missing-server-version", message: "serverInfo.version is missing" }); }

    await transport.notify("notifications/initialized");

    const toolsRes = await listPaged(transport, "tools/list", "tools", findings);
    if (toolsRes.methodNotFound && caps["tools"] === undefined) {
      findings.push({ severity: "warn", rule: "contract/tools-not-advertised", message: "Server did not advertise 'tools' capability" });
    } else if (toolsRes.ok) {
      toolsCount = validateTools(toolsRes.items, options.expectTools, findings);
    }

    if (caps["resources"] !== undefined || options.expectResources.length > 0) {
      const resList = await listPaged(transport, "resources/list", "resources", findings);
      if (resList.ok) resourcesCount = validateNamedItems(resList.items, "resource", true, options.expectResources, findings);
      else if (resList.methodNotFound) {
        for (const exp of options.expectResources) findings.push({ severity: "error", rule: "expect/resource-missing", message: `Expected resource '${exp}' not listed` });
      }
    }
    if (caps["prompts"] !== undefined || options.expectPrompts.length > 0) {
      const promptList = await listPaged(transport, "prompts/list", "prompts", findings);
      if (promptList.ok) promptsCount = validateNamedItems(promptList.items, "prompt", false, options.expectPrompts, findings);
      else if (promptList.methodNotFound) {
        for (const exp of options.expectPrompts) findings.push({ severity: "error", rule: "expect/prompt-missing", message: `Expected prompt '${exp}' not listed` });
      }
    }
    if (toolsCount === 0 && (resourcesCount ?? 0) === 0 && (promptsCount ?? 0) === 0) {
      findings.push({ severity: "warn", rule: "contract/no-capabilities", message: "Server exposed 0 tools, resources, and prompts" });
    }
  } finally {
    await transport.close();
  }

  for (const line of transport.getStdoutViolations()) {
    findings.push({ severity: "error", rule: "hygiene/stdout-noise", message: `Non-JSON-RPC stdout line: ${line}` });
  }

  const hasError = findings.some((f) => f.severity === "error");
  const hasWarn = findings.some((f) => f.severity === "warn");
  return {
    exitCode: hasError || (options.strict && hasWarn) ? 1 : 0,
    transport: transport.kind,
    protocolVersion,
    serverInfo,
    counts: { tools: toolsCount, ...(resourcesCount !== undefined ? { resources: resourcesCount } : {}), ...(promptsCount !== undefined ? { prompts: promptsCount } : {}) },
    findings,
  };
}
