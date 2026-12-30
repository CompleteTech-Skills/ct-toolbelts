import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readBelt } from "../../packages/core/src/belt-reader.ts";
import { createMembershipCheck } from "../../packages/core/src/commit-membership.ts";
import {
  checkBeltHealth,
  openBrokenBeltIssues,
} from "../../packages/core/src/broken-belts.ts";

function isGitHubApiUrl(input) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.host === "api.github.com" &&
    url.hostname === "api.github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

export function createGitHubApiFetch(baseFetch, token) {
  return (input, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    if (token && isGitHubApiUrl(input)) {
      headers.set("Authorization", `Bearer ${token}`);
    } else {
      headers.delete("Authorization");
    }
    return baseFetch(input, { ...init, headers, redirect: "manual" });
  };
}

async function main() {
  const beltsDir = resolve("belts");
  let entries;
  try {
    entries = await readdir(beltsDir);
  } catch {
    console.error("No belts directory found.");
    process.exit(1);
  }

  const yamlFiles = entries.filter((name) => name.endsWith(".yaml")).sort();
  const belts = [];
  let unreadable = false;

  for (const name of yamlFiles) {
    const text = await readFile(join(beltsDir, name), "utf8");
    const result = readBelt(text, "portable");
    if (!result.ok) {
      unreadable = true;
      console.error(`Unreadable belt: ${name}`);
      for (const problem of result.problems) {
        console.error(
          `  line ${problem.line} (${problem.field}): ${problem.message}`,
        );
      }
      continue;
    }
    belts.push(result.belt);
  }

  if (unreadable) {
    process.exit(1);
  }

  const token = process.env.GITHUB_TOKEN ?? "";
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const apiFetch = createGitHubApiFetch(globalThis.fetch, token);
  const check = createMembershipCheck({
    fetch: apiFetch,
    now: () => Date.now(),
  });

  const health = [];
  let totalUnchecked = 0;
  for (const belt of belts) {
    const entry = await checkBeltHealth(belt, check);
    health.push(entry);
    totalUnchecked += entry.unchecked;
    console.log(
      `${entry.belt}: ${entry.broken.length} broken, ${entry.unchecked} unchecked`,
    );
  }
  console.log(
    `Checked ${belts.length} belt(s); ${totalUnchecked} unchecked item(s).`,
  );

  if (health.some((entry) => entry.broken.length > 0)) {
    if (!repository || !token) {
      console.error(
        "GITHUB_REPOSITORY and GITHUB_TOKEN are required to open issues.",
      );
      process.exit(1);
    }
    const result = await openBrokenBeltIssues({
      repository,
      health,
      fetch: apiFetch,
      token,
    });
    console.log(
      `Opened ${result.opened.length} issue(s); ${result.existing.length} already open.`,
    );
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error(message);
    process.exit(1);
  });
}
