import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-skills";
const folder = "skills/progressive";

function snapshot(version, files) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const tree = (...entries) => {
    const bytes = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const directories = new Map();
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let children = directories;
    for (const part of parts.slice(0, -1)) {
      if (!children.has(part)) children.set(part, new Map());
      children = children.get(part);
    }
    children.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) =>
    tree(
      ...[...entries]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, makeTree(value)]
            : ["100644", name, objectId("blob", value)],
        ),
    );
  const skillTree = makeTree(directories);
  const root = tree([
    "40000",
    "skills",
    tree(["40000", "progressive", skillTree]),
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${version}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, contents]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(contents),
    })),
  };
}

test("cached skill delivers requested text progressively across a version change", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "skill-progressive-delivery-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);
  const instructions = [
    "---",
    "name: progressive",
    "description: A synthetic progressive skill",
    "---",
    "MAIN-INSTRUCTIONS-ONLY",
    "Use the two reference files when needed.",
    "",
  ].join("\n");
  const firstReference = "FIRST-REFERENCE-ONLY\n";
  const secondReference = "SECOND-REFERENCE-ONLY\n";
  const removedReference = "REMOVED-REFERENCE-OLD-VERSION-ONLY\n";
  const firstSnapshot = snapshot("version one", {
    "SKILL.md": instructions,
    "references/first.txt": firstReference,
    "references/removed.txt": removedReference,
    "references/second.txt": secondReference,
  });
  const firstFolder = await cacheSkillFolder({
    ...firstSnapshot,
    cacheRoot,
    readSnapshot: async () => firstSnapshot,
  });

  const loaded = new Set(["progressive"]);
  const reader = createSkillReader((name) => loaded.has(name));
  const firstSkill = await describeSkill("progressive", firstFolder);
  assert.equal(
    firstSkill.shown,
    "skill progressive: A synthetic progressive skill",
  );
  assert.doesNotMatch(
    firstSkill.shown,
    /MAIN-INSTRUCTIONS|FIRST-REFERENCE|SECOND-REFERENCE|REMOVED-REFERENCE/,
  );
  reader.add(firstSkill);

  assert.equal(
    await reader.read("progressive", "references/first.txt"),
    firstReference,
  );
  assert.doesNotMatch(firstReference, /MAIN-INSTRUCTIONS|SECOND-REFERENCE/);

  const mainDelivery = await reader.read("progressive");
  assert.equal(
    mainDelivery,
    `${instructions}\n\nFolder: ${firstFolder.path}\nOther shipped files: references/first.txt, references/removed.txt, references/second.txt. Pass the file path as file to read one.`,
  );
  assert.doesNotMatch(
    mainDelivery,
    /FIRST-REFERENCE-ONLY|SECOND-REFERENCE-ONLY|REMOVED-REFERENCE-OLD-VERSION-ONLY/,
  );

  assert.equal(
    await reader.read("progressive", "references/second.txt"),
    secondReference,
  );
  assert.doesNotMatch(secondReference, /MAIN-INSTRUCTIONS|FIRST-REFERENCE/);

  loaded.delete("progressive");
  reader.remove("progressive");
  await assert.rejects(
    reader.read("progressive", "references/removed.txt"),
    /progressive is not loaded/,
  );

  const secondSnapshot = snapshot("version two", {
    "SKILL.md": instructions,
    "references/first.txt": firstReference,
    "references/second.txt": secondReference,
  });
  const secondFolder = await cacheSkillFolder({
    ...secondSnapshot,
    cacheRoot,
    readSnapshot: async () => secondSnapshot,
  });
  const secondSkill = await describeSkill("progressive", secondFolder);
  assert.equal(
    secondSkill.shown,
    "skill progressive: A synthetic progressive skill",
  );
  reader.add(secondSkill);
  loaded.add("progressive");

  await assert.rejects(
    reader.read("progressive", "references/removed.txt"),
    /File is not shipped with this skill: references\/removed\.txt/,
  );
  assert.equal(
    await reader.read("progressive", "references/second.txt"),
    secondReference,
  );
  const replacementMain = await reader.read("progressive");
  assert.equal(
    replacementMain,
    `${instructions}\n\nFolder: ${secondFolder.path}\nOther shipped files: references/first.txt, references/second.txt. Pass the file path as file to read one.`,
  );
  assert.doesNotMatch(replacementMain, /REMOVED-REFERENCE-OLD-VERSION-ONLY/);
});
