import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const skillName = "pinned-guide";
const description = "A synthetic pinned guide";
const sharedReference = "references/shared.md";

async function makePinnedFolder(parent, folderName, instructions, reference) {
  const path = join(parent, folderName);
  await mkdir(join(path, "references"), { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: ${description}\n---\n${instructions}\n`,
  );
  await writeFile(join(path, sharedReference), reference);
  return {
    path,
    files: ["SKILL.md", sharedReference],
    identity: {
      repository: "example-org/synthetic-skills",
      folder: `skills/${folderName}`,
      commit: `${folderName}-pinned-commit`,
    },
  };
}

test("pinned skill summaries keep revision bodies separate across sessions and offline reopen", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-summary-body-separation-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const firstFolder = await makePinnedFolder(
    temporary,
    "first-revision",
    "FIRST_REVISION_INSTRUCTIONS_SENTINEL",
    "FIRST_REVISION_REFERENCE_SENTINEL\n",
  );
  const secondFolder = await makePinnedFolder(
    temporary,
    "second-revision",
    "SECOND_REVISION_INSTRUCTIONS_SENTINEL",
    "SECOND_REVISION_REFERENCE_SENTINEL\n",
  );

  const firstSkill = await describeSkill(skillName, firstFolder);
  const secondSkill = await describeSkill(skillName, secondFolder);
  const summary = `skill ${skillName}: ${description}`;
  for (const skill of [firstSkill, secondSkill]) {
    assert.equal(skill.shown, summary);
    assert.doesNotMatch(
      skill.shown,
      /INSTRUCTIONS_SENTINEL|REFERENCE_SENTINEL/,
    );
  }

  let firstLoaded = true;
  const firstSession = createSkillReader(() => firstLoaded);
  firstSession.add(firstSkill);
  let secondLoaded = true;
  const secondSession = createSkillReader(() => secondLoaded);
  secondSession.add(secondSkill);

  assert.match(
    await firstSession.read(skillName),
    /FIRST_REVISION_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await firstSession.read(skillName, sharedReference),
    "FIRST_REVISION_REFERENCE_SENTINEL\n",
  );
  assert.match(
    await secondSession.read(skillName),
    /SECOND_REVISION_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await secondSession.read(skillName, sharedReference),
    "SECOND_REVISION_REFERENCE_SENTINEL\n",
  );

  firstLoaded = false;
  firstSession.remove(skillName);
  await assert.rejects(firstSession.read(skillName), /is not loaded/);
  await assert.rejects(
    firstSession.read(skillName, sharedReference),
    /is not loaded/,
  );
  assert.match(
    await secondSession.read(skillName),
    /SECOND_REVISION_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await secondSession.read(skillName, sharedReference),
    "SECOND_REVISION_REFERENCE_SENTINEL\n",
  );

  // The first pinned folder is the local offline copy; reopening it needs no source.
  const reopenedFirstSkill = await describeSkill(skillName, firstFolder);
  const reopenedFirstSession = createSkillReader(() => true);
  reopenedFirstSession.add(reopenedFirstSkill);
  assert.match(
    await reopenedFirstSession.read(skillName),
    /FIRST_REVISION_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await reopenedFirstSession.read(skillName, sharedReference),
    "FIRST_REVISION_REFERENCE_SENTINEL\n",
  );
});
