import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkPullRequestBelts } from "../../packages/core/src/pull-request-belts.ts";

const execFileAsync = promisify(execFile);

async function runGit(args) {
  const { stdout } = await execFileAsync("git", [...args], {
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return new Uint8Array(stdout);
}

async function main() {
  const number = process.env.PR_NUMBER ?? "";
  const headSha = process.env.PR_HEAD_SHA ?? "";
  const result = await checkPullRequestBelts({
    number,
    headSha,
    git: runGit,
  });
  for (const line of result.lines) {
    console.log(line);
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error(`- ${JSON.stringify(message)}`);
    process.exit(1);
  });
}
