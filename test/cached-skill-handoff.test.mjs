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
const folder = "skills/demo";

function snapshot(referenceText) {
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
  const skill = Buffer.from(
    "---\nname: demo\ndescription: A synthetic skill\n---\nPrivate instructions\n",
  );
  const reference = Buffer.from(referenceText);
  const references = tree(["100644", "guide.txt", objectId("blob", reference)]);
  const skillFolder = tree(
    ["100644", "SKILL.md", objectId("blob", skill)],
    ["40000", "references", references],
  );
  const skills = tree(["40000", "demo", skillFolder]);
  const root = tree(["40000", "skills", skills]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic fixture\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", executable: false, bytes: skill },
      {
        path: "references/guide.txt",
        kind: "file",
        executable: false,
        bytes: reference,
      },
    ],
  };
}

test("cached skill handoff serves the pinned folder offline and stops on unload", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cached-skill-handoff-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  for (const [referenceText, expectedCommit] of [
    ["Original reference text\n", "first"],
    ["Updated reference text\n", "second"],
  ]) {
    const source = snapshot(referenceText);
    const cached = await cacheSkillFolder({
      ...source,
      cacheRoot,
      readSnapshot: async () => source,
    });
    const reopened = await cacheSkillFolder({
      ...source,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("source unavailable");
      },
    });
    assert.deepEqual(reopened, cached);
    assert.equal(reopened.identity.commit, source.commit);

    let loaded = true;
    const reader = createSkillReader(() => loaded);
    const skill = await describeSkill(`demo-${expectedCommit}`, reopened);
    assert.equal(
      skill.shown,
      `skill demo-${expectedCommit}: A synthetic skill`,
    );
    assert.doesNotMatch(
      skill.shown,
      /Private instructions|Original reference|Updated reference/,
    );
    reader.add(skill);

    const initial = await reader.read(skill.name);
    assert.match(initial, /Private instructions/);
    assert.match(initial, /references\/guide\.txt/);
    assert.doesNotMatch(
      initial,
      /Original reference text|Updated reference text/,
    );
    assert.equal(
      await reader.read(skill.name, "references/guide.txt"),
      referenceText,
    );

    loaded = false;
    reader.remove(skill.name);
    await assert.rejects(reader.read(skill.name), /is not loaded/);
    await assert.rejects(
      reader.read(skill.name, "references/guide.txt"),
      /is not loaded/,
    );
  }
});
