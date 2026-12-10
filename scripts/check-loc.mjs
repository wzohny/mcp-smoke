import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// AGENTS.md size budget: src/*.ts must stay under 600 lines in total (same count as `wc -l`).
const LIMIT = 600;
const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const total = readdirSync(srcDir)
  .filter((file) => file.endsWith(".ts"))
  .reduce((sum, file) => sum + readFileSync(path.join(srcDir, file), "utf8").split("\n").length - 1, 0);

if (total >= LIMIT) {
  console.error(`src/*.ts has ${total} lines; must be < ${LIMIT} (AGENTS.md size budget).`);
  process.exit(1);
}
console.log(`src/*.ts: ${total} lines (limit < ${LIMIT})`);
