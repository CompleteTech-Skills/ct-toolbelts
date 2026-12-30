import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

test("skill reads return the requested files regardless of order or reader", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-read-order-"));
  const folderPath = await realpath(temporary);
  t.after(() => rm(folderPath, { recursive: true, force: true }));

  const mainText = [
    "---",
    "name: shared-guide",
    "description: A short summary",
    "---",
    "LONG MAIN INSTRUCTIONS BEGIN",
    "Main instruction detail one.",
    "Main instruction detail two.",
    "LONG MAIN INSTRUCTIONS END",
    "",
  ].join("\n");
  const firstReference = "First nested reference only.\n";
  const secondReference = "Second nested reference only.\n";
  await mkdir(join(folderPath, "references", "nested"), { recursive: true });
  await writeFile(join(folderPath, "SKILL.md"), mainText);
  await writeFile(
    join(folderPath, "references", "nested", "first.txt"),
    firstReference,
  );
  await writeFile(
    join(folderPath, "references", "nested", "second.txt"),
    secondReference,
  );

  const folder = {
    path: folderPath,
    files: [
      "SKILL.md",
      "references/nested/first.txt",
      "references/nested/second.txt",
    ],
    identity: {
      repository: "example/synthetic-skills",
      folder: "shared-guide",
      commit: "synthetic",
    },
  };
  const firstReaderLoaded = new Set(["first-reader-skill"]);
  const secondReaderLoaded = new Set(["second-reader-skill"]);
  const firstReader = createSkillReader((name) => firstReaderLoaded.has(name));
  const secondReader = createSkillReader((name) =>
    secondReaderLoaded.has(name),
  );
  const firstSkill = await describeSkill("first-reader-skill", folder);
  const secondSkill = await describeSkill("second-reader-skill", folder);
  firstReader.add(firstSkill);
  secondReader.add(secondSkill);

  assert.equal(firstSkill.shown, "skill first-reader-skill: A short summary");
  assert.equal(secondSkill.shown, "skill second-reader-skill: A short summary");
  for (const shown of [firstSkill.shown, secondSkill.shown]) {
    assert.doesNotMatch(
      shown,
      /LONG MAIN INSTRUCTIONS|First nested|Second nested/,
    );
    assert.doesNotMatch(shown, /references\/nested/);
  }

  const firstRefPath = "references/nested/first.txt";
  const secondRefPath = "references/nested/second.txt";
  const expectedMain = `${mainText}\n\nFolder: ${folderPath}\nOther shipped files: ${firstRefPath}, ${secondRefPath}. Pass the file path as file to read one.`;

  assert.equal(
    await firstReader.read("first-reader-skill", firstRefPath),
    firstReference,
  );
  assert.equal(
    await firstReader.read("first-reader-skill", secondRefPath),
    secondReference,
  );
  assert.equal(
    await firstReader.read("first-reader-skill", firstRefPath),
    firstReference,
  );
  assert.equal(await firstReader.read("first-reader-skill"), expectedMain);

  assert.equal(await secondReader.read("second-reader-skill"), expectedMain);
  assert.equal(
    await secondReader.read("second-reader-skill", secondRefPath),
    secondReference,
  );
  assert.equal(
    await secondReader.read("second-reader-skill", firstRefPath),
    firstReference,
  );
  assert.equal(
    await secondReader.read("second-reader-skill", secondRefPath),
    secondReference,
  );

  firstReaderLoaded.delete("first-reader-skill");
  firstReader.remove("first-reader-skill");
  await assert.rejects(
    firstReader.read("first-reader-skill"),
    /first-reader-skill is not loaded/,
  );
  await assert.rejects(
    firstReader.read("first-reader-skill", firstRefPath),
    /first-reader-skill is not loaded/,
  );

  assert.equal(await secondReader.read("second-reader-skill"), expectedMain);
  assert.equal(
    await secondReader.read("second-reader-skill", firstRefPath),
    firstReference,
  );
});
