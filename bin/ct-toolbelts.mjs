#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

// Older versions cannot read the TypeScript files, so this comes first.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  process.stderr.write("ct-toolbelts: Node.js 22.19 or later is needed.\n");
  process.exit(1);
}

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const { runProgramCommand } =
  await import("../packages/adapters/src/program.ts");

process.stdin.setEncoding("utf8");
process.exitCode = await runProgramCommand(process.argv.slice(2), {
  version,
  nodeVersion: process.versions.node,
  platform: process.platform,
  env: process.env,
  home: homedir(),
  input: process.stdin,
  output: process.stdout,
  errors: process.stderr,
  fetch,
});
