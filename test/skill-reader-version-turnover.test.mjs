import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const skillName = "revision-guide";
const sharedFile = "references/shared.md";

async function makeFolder(
  parent,
  folderName,
  { description, instructions, files },
) {
  const path = join(parent, folderName);
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: ${description}\n---\n${instructions}\n`,
  );
  for (const [file, contents] of Object.entries(files)) {
    const target = join(path, ...file.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, contents);
  }
  return {
    path,
    files: ["SKILL.md", ...Object.keys(files)],
    identity: {
      repository: "example/skills",
      folder: `skills/${skillName}`,
      commit: folderName,
    },
  };
}

test("reader binds same-name skill turnover to the current folder revision", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-reader-version-turnover-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const oldFolder = await makeFolder(temporary, "revision-one", {
    description: "First revision summary",
    instructions: "FIRST_REVISION_INSTRUCTIONS",
    files: {
      [sharedFile]: "FIRST_REVISION_SHARED_CONTENT",
      "references/old-extra.md": "FIRST_REVISION_OLD_EXTRA",
    },
  });
  const newFolder = await makeFolder(temporary, "revision-two", {
    description: "Second revision summary",
    instructions: "SECOND_REVISION_INSTRUCTIONS",
    files: {
      [sharedFile]: "SECOND_REVISION_SHARED_CONTENT",
      "references/new-extra.md": "SECOND_REVISION_NEW_EXTRA",
    },
  });
  const otherFolder = await makeFolder(temporary, "other-skill", {
    description: "Independent skill summary",
    instructions: "INDEPENDENT_SKILL_INSTRUCTIONS",
    files: { "references/other.md": "INDEPENDENT_SKILL_REFERENCE" },
  });

  const reader = createSkillReader((name) => loaded.has(name));
  const loaded = new Set();
  const oldSkill = await describeSkill(skillName, oldFolder);
  assert.equal(oldSkill.shown, `skill ${skillName}: First revision summary`);
  assert.doesNotMatch(oldSkill.shown, /INSTRUCTIONS|references|CONTENT/);
  reader.add(oldSkill);
  loaded.add(skillName);

  const otherSkill = await describeSkill("independent-skill", otherFolder);
  assert.equal(
    otherSkill.shown,
    "skill independent-skill: Independent skill summary",
  );
  assert.doesNotMatch(otherSkill.shown, /INSTRUCTIONS|references|REFERENCE/);
  reader.add(otherSkill);
  loaded.add("independent-skill");

  assert.match(await reader.read(skillName), /FIRST_REVISION_INSTRUCTIONS/);
  assert.match(await reader.read(skillName), /references\/old-extra\.md/);
  assert.equal(
    await reader.read(skillName, sharedFile),
    "FIRST_REVISION_SHARED_CONTENT",
  );
  assert.equal(
    await reader.read(skillName, "references/old-extra.md"),
    "FIRST_REVISION_OLD_EXTRA",
  );
  assert.equal(
    await reader.read("independent-skill", "references/other.md"),
    "INDEPENDENT_SKILL_REFERENCE",
  );

  loaded.delete(skillName);
  reader.remove(skillName);
  await assert.rejects(reader.read(skillName), /is not loaded/);
  await assert.rejects(reader.read(skillName, sharedFile), /is not loaded/);
  assert.equal(
    await reader.read("independent-skill", "references/other.md"),
    "INDEPENDENT_SKILL_REFERENCE",
  );

  const newSkill = await describeSkill(skillName, newFolder);
  assert.equal(newSkill.shown, `skill ${skillName}: Second revision summary`);
  assert.doesNotMatch(newSkill.shown, /INSTRUCTIONS|references|CONTENT/);
  reader.add(newSkill);
  loaded.add(skillName);

  const listing = await reader.read(skillName);
  assert.match(listing, /SECOND_REVISION_INSTRUCTIONS/);
  assert.match(listing, /references\/new-extra\.md/);
  assert.doesNotMatch(listing, /FIRST_REVISION|old-extra\.md/);
  assert.equal(
    await reader.read(skillName, sharedFile),
    "SECOND_REVISION_SHARED_CONTENT",
  );
  assert.equal(
    await reader.read(skillName, "references/new-extra.md"),
    "SECOND_REVISION_NEW_EXTRA",
  );
  await assert.rejects(
    reader.read(skillName, "references/old-extra.md"),
    /File is not shipped with this skill/,
  );
  assert.equal(
    await reader.read("independent-skill", "references/other.md"),
    "INDEPENDENT_SKILL_REFERENCE",
  );
});
