import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const contributingPath = join(root, "CONTRIBUTING.md");

function extractJsonBlocks(markdown) {
  const blocks = [];
  const pattern = /```json[ \t]*\r?\n([\s\S]*?)```/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

test("duplicate entry troubleshooting snippets work with readBelt and preserve distinct items", async () => {
  const text = await readFile(contributingPath, "utf8");
  const blocks = extractJsonBlocks(text);
  assert.equal(blocks.length, 5, "Expected five JSON troubleshooting blocks");

  const [
    dupSkillText,
    repairedSkillText,
    dupToolText,
    repairedToolText,
    sharedToolText,
  ] = blocks;

  const dupSkill = readBelt(dupSkillText, "portable");
  assert.equal(dupSkill.ok, false);
  if (dupSkill.ok) return;
  assert.ok(
    dupSkill.problems.some(
      (p) =>
        p.field === "items[1]" &&
        p.message === "Skill repository and path are repeated.",
    ),
    `Unexpected skill duplicate problems: ${JSON.stringify(dupSkill.problems)}`,
  );

  const repairedSkill = readBelt(repairedSkillText, "portable");
  assert.equal(
    repairedSkill.ok,
    true,
    repairedSkill.ok ? "" : JSON.stringify(repairedSkill.problems, null, 2),
  );
  if (!repairedSkill.ok) return;
  assert.equal(repairedSkill.belt.items.length, 1);
  assert.equal(repairedSkill.belt.items[0].kind, "skill");
  assert.equal(
    repairedSkill.belt.items[0].repo,
    "github.com/example-org/sample-skills",
  );
  assert.equal(repairedSkill.belt.items[0].path, "skills/site-check");
  assert.equal(
    repairedSkill.belt.items[0].commit,
    "89abcdef0123456789abcdef0123456789abcdef",
  );

  const dupTool = readBelt(dupToolText, "portable");
  assert.equal(dupTool.ok, false);
  if (dupTool.ok) return;
  assert.ok(
    dupTool.problems.some(
      (p) =>
        p.field === "items[1].server" &&
        p.message === "Server name is repeated.",
    ),
    `Missing repeated server error: ${JSON.stringify(dupTool.problems)}`,
  );
  assert.ok(
    dupTool.problems.some(
      (p) =>
        p.field === "items[0].tools[1].name" &&
        p.message === "Tool name is repeated on this server.",
    ),
    `Missing repeated tool name error: ${JSON.stringify(dupTool.problems)}`,
  );

  const repairedTool = readBelt(repairedToolText, "portable");
  assert.equal(
    repairedTool.ok,
    true,
    repairedTool.ok ? "" : JSON.stringify(repairedTool.problems, null, 2),
  );
  if (!repairedTool.ok) return;
  assert.equal(repairedTool.belt.items.length, 1);
  assert.equal(repairedTool.belt.items[0].kind, "tool");
  assert.equal(repairedTool.belt.items[0].server, "site-tools");
  assert.deepEqual(
    repairedTool.belt.items[0].tools.map((t) => t.name),
    ["check_links", "check_images"],
  );
  assert.equal(
    repairedTool.belt.items[0].tools[0].fingerprint,
    "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  );
  assert.equal(
    repairedTool.belt.items[0].tools[1].fingerprint,
    "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  );

  const sharedTool = readBelt(sharedToolText, "portable");
  assert.equal(
    sharedTool.ok,
    true,
    sharedTool.ok ? "" : JSON.stringify(sharedTool.problems, null, 2),
  );
  if (!sharedTool.ok) return;
  assert.equal(sharedTool.belt.items.length, 2);
  assert.deepEqual(
    sharedTool.belt.items.map((item) => item.server),
    ["site-tools", "docs-tools"],
  );
  assert.deepEqual(
    sharedTool.belt.items.map((item) => item.tools[0].name),
    ["check_links", "check_links"],
  );
});

test("troubleshooting section tells contributors to verify intended pins", async () => {
  const text = await readFile(contributingPath, "utf8");
  assert.match(text, /verify which commit is the intended pin/i);
  assert.match(
    text,
    /verify which server origin .* and tool fingerprint are the intended pins/i,
  );
});
