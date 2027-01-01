import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { checkPublicBeltForSubmission } from "../packages/core/src/public-belt-file.ts";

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

function withoutLicense(jsonText) {
  const parsed = JSON.parse(jsonText);
  delete parsed.license;
  return JSON.stringify(parsed);
}

test("duplicate entry troubleshooting snippets work with readBelt and checkPublicBeltForSubmission", async () => {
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

  assert.match(text, /`belts\/dup-skill\.yaml`/);
  assert.match(text, /`belts\/dup-tool\.yaml`/);
  assert.match(text, /`belts\/shared-tool-name\.yaml`/);

  for (const [label, source] of [
    ["broken dup-skill", dupSkillText],
    ["broken dup-tool", dupToolText],
  ]) {
    const fileName =
      label === "broken dup-skill" ? "dup-skill.yaml" : "dup-tool.yaml";
    const portable = readBelt(source, "portable");
    const submission = checkPublicBeltForSubmission(fileName, source);
    assert.equal(portable.ok, false, `${label} should fail readBelt`);
    assert.equal(
      submission.ok,
      false,
      `${label} should fail checkPublicBeltForSubmission`,
    );
    if (portable.ok || submission.ok) return;
    if (label === "broken dup-skill") {
      for (const result of [portable, submission]) {
        assert.ok(
          result.problems.some(
            (p) =>
              p.field === "items[1]" &&
              p.message === "Skill repository and path are repeated.",
          ),
          `Unexpected skill duplicate problems: ${JSON.stringify(result.problems)}`,
        );
      }
    } else {
      for (const result of [portable, submission]) {
        assert.ok(
          result.problems.some(
            (p) =>
              p.field === "items[1].server" &&
              p.message === "Server name is repeated.",
          ),
          `Missing repeated server error: ${JSON.stringify(result.problems)}`,
        );
        assert.ok(
          result.problems.some(
            (p) =>
              p.field === "items[0].tools[1].name" &&
              p.message === "Tool name is repeated on this server.",
          ),
          `Missing repeated tool name error: ${JSON.stringify(result.problems)}`,
        );
      }
    }
  }

  const repairedSkill = readBelt(repairedSkillText, "portable");
  const repairedSkillPublic = checkPublicBeltForSubmission(
    "dup-skill.yaml",
    repairedSkillText,
  );
  assert.equal(
    repairedSkill.ok,
    true,
    repairedSkill.ok ? "" : JSON.stringify(repairedSkill.problems, null, 2),
  );
  assert.equal(
    repairedSkillPublic.ok,
    true,
    repairedSkillPublic.ok
      ? ""
      : JSON.stringify(repairedSkillPublic.problems, null, 2),
  );
  if (!repairedSkill.ok || !repairedSkillPublic.ok) return;
  for (const result of [repairedSkill, repairedSkillPublic]) {
    assert.equal(result.belt.name, "dup-skill");
    assert.equal(result.belt.license, "CC-BY-4.0");
    assert.equal(result.belt.items.length, 1);
    assert.equal(result.belt.items[0].kind, "skill");
    assert.equal(
      result.belt.items[0].repo,
      "github.com/example-org/sample-skills",
    );
    assert.equal(result.belt.items[0].path, "skills/site-check");
    assert.equal(
      result.belt.items[0].commit,
      "89abcdef0123456789abcdef0123456789abcdef",
    );
  }

  const repairedTool = readBelt(repairedToolText, "portable");
  const repairedToolPublic = checkPublicBeltForSubmission(
    "dup-tool.yaml",
    repairedToolText,
  );
  assert.equal(
    repairedTool.ok,
    true,
    repairedTool.ok ? "" : JSON.stringify(repairedTool.problems, null, 2),
  );
  assert.equal(
    repairedToolPublic.ok,
    true,
    repairedToolPublic.ok
      ? ""
      : JSON.stringify(repairedToolPublic.problems, null, 2),
  );
  if (!repairedTool.ok || !repairedToolPublic.ok) return;
  for (const result of [repairedTool, repairedToolPublic]) {
    assert.equal(result.belt.name, "dup-tool");
    assert.equal(result.belt.license, "CC-BY-4.0");
    assert.equal(result.belt.items.length, 1);
    assert.equal(result.belt.items[0].kind, "tool");
    assert.equal(result.belt.items[0].server, "site-tools");
    assert.deepEqual(
      result.belt.items[0].tools.map((t) => t.name),
      ["check_links", "check_images"],
    );
    assert.equal(
      result.belt.items[0].tools[0].fingerprint,
      "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
    assert.equal(
      result.belt.items[0].tools[1].fingerprint,
      "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    );
  }

  const sharedTool = readBelt(sharedToolText, "portable");
  const sharedToolPublic = checkPublicBeltForSubmission(
    "shared-tool-name.yaml",
    sharedToolText,
  );
  assert.equal(
    sharedTool.ok,
    true,
    sharedTool.ok ? "" : JSON.stringify(sharedTool.problems, null, 2),
  );
  assert.equal(
    sharedToolPublic.ok,
    true,
    sharedToolPublic.ok
      ? ""
      : JSON.stringify(sharedToolPublic.problems, null, 2),
  );
  if (!sharedTool.ok || !sharedToolPublic.ok) return;
  for (const result of [sharedTool, sharedToolPublic]) {
    assert.equal(result.belt.name, "shared-tool-name");
    assert.equal(result.belt.license, "CC-BY-4.0");
    assert.equal(result.belt.items.length, 2);
    assert.deepEqual(
      result.belt.items.map((item) => item.server),
      ["site-tools", "docs-tools"],
    );
    assert.deepEqual(
      result.belt.items.map((item) => item.tools[0].name),
      ["check_links", "check_links"],
    );
  }

  const skillWithoutLicense = withoutLicense(repairedSkillText);
  assert.equal(readBelt(skillWithoutLicense, "portable").ok, true);
  const missingLicenseResult = checkPublicBeltForSubmission(
    "dup-skill.yaml",
    skillWithoutLicense,
  );
  assert.equal(missingLicenseResult.ok, false);
  if (missingLicenseResult.ok) return;
  assert.ok(
    missingLicenseResult.problems.some(
      (p) =>
        p.field === "license" &&
        p.message === "Public belts must use the CC-BY-4.0 license.",
    ),
    `Missing public license diagnostic: ${JSON.stringify(missingLicenseResult.problems)}`,
  );
});

test("troubleshooting section tells contributors to verify intended pins", async () => {
  const text = await readFile(contributingPath, "utf8");
  assert.match(text, /verify which commit is the intended pin/i);
  assert.match(
    text,
    /verify which server origin .* and tool fingerprint are the intended pins/i,
  );
  assert.match(text, /still need separate verification/i);
});
