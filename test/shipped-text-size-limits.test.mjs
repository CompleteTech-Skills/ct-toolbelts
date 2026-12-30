import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const MAX_FILE_BYTES = 256 * 1024;

function makeMultibyteContent(targetBytes, prefix, unit, suffix) {
  const prefixBytes = Buffer.byteLength(prefix, "utf8");
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const unitBytes = Buffer.byteLength(unit, "utf8");
  const remaining = targetBytes - prefixBytes - suffixBytes;
  assert.ok(remaining >= 0, "prefix and suffix must fit in targetBytes");
  const repeatCount = Math.floor(remaining / unitBytes);
  const padBytes = remaining - repeatCount * unitBytes;
  const content =
    prefix + unit.repeat(repeatCount) + "x".repeat(padBytes) + suffix;
  assert.equal(Buffer.byteLength(content, "utf8"), targetBytes);
  return content;
}

async function createTempFolder(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(raw, { recursive: true, force: true }));
  return realpath(raw);
}

test("handles multibyte shipped text files below, at, and above the 256 KiB limit", async (t) => {
  const root = await createTempFolder(t, "shipped-text-size-limits-");
  const skillPath = join(root, "size-demo");
  await mkdir(join(skillPath, "references"), { recursive: true });

  const shortInstructions = [
    "---",
    "name: size-demo",
    "description: Short summary for size limit checks",
    "---",
    "SKILL-BODY-SENTINEL: keep this out of the loaded description.",
    "",
  ].join("\n");

  const belowText = makeMultibyteContent(
    MAX_FILE_BYTES - 1,
    "START-BELOW\n",
    "漢",
    "\nEND-BELOW",
  );
  const atText = makeMultibyteContent(
    MAX_FILE_BYTES,
    "START-AT\n",
    "é",
    "\nEND-AT",
  );
  const aboveText = makeMultibyteContent(
    MAX_FILE_BYTES + 1,
    "START-ABOVE\n",
    "🧭",
    "\nEND-ABOVE",
  );

  assert.ok(
    belowText.length < Buffer.byteLength(belowText, "utf8"),
    "below-limit fixture uses multibyte characters",
  );
  assert.ok(
    atText.length < Buffer.byteLength(atText, "utf8"),
    "at-limit fixture uses multibyte characters",
  );
  assert.ok(
    aboveText.length < MAX_FILE_BYTES,
    "above-limit fixture is under the limit by UTF-16 code units but over by UTF-8 bytes",
  );

  await writeFile(join(skillPath, "SKILL.md"), shortInstructions, "utf8");
  await writeFile(
    join(skillPath, "references", "below-limit.md"),
    belowText,
    "utf8",
  );
  await writeFile(join(skillPath, "references", "at-limit.md"), atText, "utf8");
  await writeFile(
    join(skillPath, "references", "above-limit.md"),
    aboveText,
    "utf8",
  );

  const folder = {
    path: skillPath,
    files: [
      "SKILL.md",
      "references/below-limit.md",
      "references/at-limit.md",
      "references/above-limit.md",
    ],
    identity: {
      repository: "example/size-limit-skills",
      folder: "size-demo",
      commit: "synthetic-size-limits",
    },
  };

  const skill = await describeSkill("size-demo", folder);
  assert.equal(
    skill.shown,
    "skill size-demo: Short summary for size limit checks",
  );
  assert.doesNotMatch(skill.shown, /SKILL-BODY-SENTINEL/);
  assert.doesNotMatch(skill.shown, /START-BELOW|START-AT|START-ABOVE/);

  const reader = createSkillReader((name) => name === "size-demo");
  reader.add(skill);

  const deliveredSkill = await reader.read("size-demo");
  assert.match(deliveredSkill, /SKILL-BODY-SENTINEL/);
  assert.match(deliveredSkill, /references\/below-limit\.md/);
  assert.match(deliveredSkill, /references\/at-limit\.md/);
  assert.match(deliveredSkill, /references\/above-limit\.md/);
  assert.doesNotMatch(deliveredSkill, /START-BELOW|START-AT|START-ABOVE/);

  const readBelow = await reader.read("size-demo", "references/below-limit.md");
  assert.equal(readBelow, belowText);
  assert.equal(Buffer.byteLength(readBelow, "utf8"), MAX_FILE_BYTES - 1);

  const readAt = await reader.read("size-demo", "references/at-limit.md");
  assert.equal(readAt, atText);
  assert.equal(Buffer.byteLength(readAt, "utf8"), MAX_FILE_BYTES);

  const readAbove = await reader.read("size-demo", "references/above-limit.md");
  const expectedAbovePath = join(skillPath, "references", "above-limit.md");
  assert.equal(
    readAbove,
    `${expectedAbovePath} (${MAX_FILE_BYTES + 1} bytes; content omitted)`,
  );
  assert.doesNotMatch(readAbove, /START-ABOVE|END-ABOVE|🧭/);

  await t.test(
    "oversized SKILL.md fails description without affecting a readable skill",
    async () => {
      const oversizedPath = join(root, "oversized-skill");
      await mkdir(oversizedPath, { recursive: true });
      const oversizedInstructions = makeMultibyteContent(
        MAX_FILE_BYTES + 1,
        "---\nname: oversized-skill\ndescription: Valid header but oversized body\n---\nSTART-OVERSIZED-SKILL\n",
        "漢",
        "\nEND-OVERSIZED-SKILL",
      );
      assert.ok(
        oversizedInstructions.length < MAX_FILE_BYTES,
        "oversized SKILL.md is under the limit by UTF-16 code units but over by UTF-8 bytes",
      );
      await writeFile(
        join(oversizedPath, "SKILL.md"),
        oversizedInstructions,
        "utf8",
      );

      const oversizedFolder = {
        path: oversizedPath,
        files: ["SKILL.md"],
        identity: {
          repository: "example/size-limit-skills",
          folder: "oversized-skill",
          commit: "synthetic-oversized-skill",
        },
      };

      await assert.rejects(
        () => describeSkill("oversized-skill", oversizedFolder),
        (error) => {
          assert.ok(error instanceof Error);
          assert.equal(
            error.message,
            "Skill oversized-skill has no front matter description",
          );
          assert.doesNotMatch(error.message, /START-OVERSIZED-SKILL/);
          return true;
        },
      );

      assert.equal(
        await reader.read("size-demo", "references/at-limit.md"),
        atText,
      );
      assert.equal(
        await reader.read("size-demo", "references/above-limit.md"),
        `${expectedAbovePath} (${MAX_FILE_BYTES + 1} bytes; content omitted)`,
      );
      assert.match(await reader.read("size-demo"), /SKILL-BODY-SENTINEL/);
    },
  );
});
