import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

test("skill reference reads recover after a temporarily missing shipped file", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-reference-recovery-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const path = await realpath(temporary);
  const files = ["SKILL.md", "references/first.txt", "references/second.txt"];
  const firstText = "First ordinary reference text.\n";
  const secondText = "Second ordinary reference text.\n";
  const secondPath = join(path, "references", "second.txt");

  await writeFile(
    join(path, "SKILL.md"),
    "---\nname: synthetic\ndescription: A synthetic reference skill\n---\nPrivate instructions for the fixture.\n",
  );
  await mkdir(join(path, "references"));
  await writeFile(join(path, "references", "first.txt"), firstText);
  await writeFile(secondPath, secondText);

  const folder = {
    path,
    files,
    identity: {
      repository: "example-org/synthetic-skills",
      folder: "skills/synthetic",
      commit: "synthetic-commit",
    },
  };
  const skill = await describeSkill("synthetic", folder);
  assert.equal(skill.shown, "skill synthetic: A synthetic reference skill");
  assert.doesNotMatch(skill.shown, /Private instructions|ordinary reference/);

  let loaded = true;
  const reader = createSkillReader(() => loaded);
  reader.add(skill);
  assert.match(await reader.read("synthetic"), /Private instructions/);
  assert.equal(
    await reader.read("synthetic", "references/first.txt"),
    firstText,
  );

  await rm(secondPath);
  await assert.rejects(
    reader.read("synthetic", "references/second.txt"),
    /second\.txt/i,
  );
  assert.equal(
    await reader.read("synthetic", "references/first.txt"),
    firstText,
  );

  await writeFile(secondPath, secondText);
  assert.equal(
    await reader.read("synthetic", "references/second.txt"),
    secondText,
  );

  loaded = false;
  reader.remove("synthetic");
  await assert.rejects(
    reader.read("synthetic", "references/first.txt"),
    /is not loaded/,
  );
  await assert.rejects(
    reader.read("synthetic", "references/second.txt"),
    /is not loaded/,
  );
});
