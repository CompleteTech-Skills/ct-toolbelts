import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { calculateLoadScore } from "../../packages/core/src/load-score.ts";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const guide = await readFile(path.join(repoRoot, "docs/user-guide.md"), "utf8");

test("guide has every required section and stays within 250 lines", () => {
  const headings = [
    "Install",
    "Your First Belt",
    "Load Score",
    "Approvals",
    "Trust",
    "Security Scans",
    "What Unloading Does Not Clear",
    "What Is Stored and What Is Sent",
    "Code Mode",
    "Decision Model",
    "Limits of Each Agent",
  ];
  for (const heading of headings) {
    assert.match(
      guide,
      new RegExp(
        `^## ${heading.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}$`,
        "m",
      ),
    );
  }
  assert.ok(guide.split(/\r?\n/).length <= 250);
  assert.match(guide, /^## Install\r?\n\r?\n\*\*There is no release yet\./m);
  assert.doesNotMatch(guide, /npm (?:i|install)|npx\s|pnpm\s|yarn\s/);
});

test("the five example scores match calculateLoadScore", () => {
  const examples = [
    [20, 900, { totalContext: 1_000_000 }, "14.5"],
    [20, 300, { totalContext: 200_000 }, "17.5"],
    [20, 900, { totalContext: 200_000 }, "32.5"],
    [20, 300, { freeContext: 32_000 }, "56.9"],
    [20, 900, { freeContext: 60_000 }, "85"],
  ];
  for (const [count, tokens, context, expected] of examples) {
    const items = Array.from({ length: count }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    }));
    assert.equal(calculateLoadScore({ items, ...context }).display, expected);
    const scoreCells = guide
      .split("## Approvals")[0]
      .split(/\r?\n/)
      .filter((line) => line.startsWith("|"))
      .flatMap((line) => line.split("|").map((cell) => cell.trim()));
    assert.ok(scoreCells.includes(expected));
  }
});

test("limits name all four agents and cover run_tool blanket permission", () => {
  const table = guide.split("## Limits of Each Agent")[1];
  assert.ok(table);
  for (const agent of ["Claude Code", "Codex", "Antigravity", "Pi"]) {
    assert.ok(
      table
        .split(/\r?\n/)
        .some((line) => line.split("|").some((cell) => cell.trim() === agent)),
      `${agent} row is missing`,
    );
  }
  assert.match(table, /always allow[\s\S]*every belt tool/i);
  for (const column of [
    "Panel",
    "Context size",
    "Headless permissions and test status",
  ]) {
    assert.ok(table.includes(column), `${column} column is missing`);
  }
});

test("relative local links in the guide point to existing files", async () => {
  const links = [...guide.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(
    (match) => match[1],
  );
  const localLinks = links.filter(
    (link) => !/^[a-z][a-z\d+.-]*:/i.test(link) && !link.startsWith("#"),
  );
  assert.ok(localLinks.length > 0);
  for (const link of localLinks) {
    const target = path.resolve(
      path.dirname(path.join(repoRoot, "docs/user-guide.md")),
      link.split("#")[0],
    );
    await access(target);
  }
});

test("scanner results never call items safe", () => {
  assert.match(guide, /no known patterns found/i);
  assert.match(guide, /never \*\*“safe”\*\*/i);
  assert.doesNotMatch(guide, /\b(?:item|skill|tool|belt) is safe\b/i);
});
