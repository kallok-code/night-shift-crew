import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, ["--test"], { encoding: "utf8" });
if (result.status === 0) {
  console.log("QUALITY GATE: PASS");
  process.exit(0);
}
console.error(result.stdout || "");
console.error(result.stderr || "");
console.log("QUALITY GATE: FAIL");
process.exit(1);
