import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPublicBelt } from "../packages/core/src/public-belt-file.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

test("worked update validates both files and shows only the advertised tool change", async () => {
  const example = await readFile(
    join(root, "docs/belt-update-example.md"),
    "utf8",
  );
  const files = [...example.matchAll(/```yaml\r?\n([\s\S]*?)\r?\n```/g)].map(
    (match) => match[1],
  );
  assert.equal(files.length, 2, "expected old and proposed YAML files");

  const oldResult = checkPublicBelt("sample-belt.yaml", files[0]);
  const proposedResult = checkPublicBelt("sample-belt.yaml", files[1]);
  assert.equal(oldResult.ok, true);
  assert.equal(proposedResult.ok, true);
  if (!oldResult.ok || !proposedResult.ok) return;

  const oldBelt = oldResult.belt;
  const proposedBelt = proposedResult.belt;
  assert.equal(oldBelt.format_version, 1);
  assert.equal(proposedBelt.format_version, 1);
  assert.equal(oldBelt.version, "1.2.0");
  assert.equal(proposedBelt.version, "1.3.0");

  const oldSkill = oldBelt.items.find((item) => item.kind === "skill");
  const proposedSkill = proposedBelt.items.find(
    (item) => item.kind === "skill",
  );
  assert.deepEqual(proposedSkill, oldSkill);
  assert.equal(oldSkill?.commit, "0123456789abcdef0123456789abcdef01234567");

  const oldTool = oldBelt.items.find((item) => item.kind === "tool");
  const proposedTool = proposedBelt.items.find((item) => item.kind === "tool");
  assert.ok(
    oldTool &&
      proposedTool &&
      oldTool.kind === "tool" &&
      proposedTool.kind === "tool",
  );
  assert.equal(oldTool.package, "npm:@example-org/site-tools@1.2.3");
  assert.equal(proposedTool.package, oldTool.package);
  assert.equal(oldTool.tools[0].name, "check_links");
  assert.equal(proposedTool.tools[0].name, oldTool.tools[0].name);
  assert.notEqual(
    proposedTool.tools[0].fingerprint,
    oldTool.tools[0].fingerprint,
  );
});
