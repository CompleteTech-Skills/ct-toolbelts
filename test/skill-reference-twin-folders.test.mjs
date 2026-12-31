import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-skills";
const commitAuthor = "Fixture <fixture@example.invalid> 1700000000 +0000";
const sharedReference = "references/shared.md";
const alphaExtra = "references/alpha-only.md";
const folders = [
  {
    name: "alpha",
    folder: "skills/alpha",
    description: "Alpha fixture summary",
    instructions: "ALPHA_INSTRUCTIONS_SENTINEL",
    files: {
      [sharedReference]: "ALPHA_SHARED_REFERENCE_SENTINEL\n",
      [alphaExtra]: "ALPHA_ONLY_REFERENCE_SENTINEL\n",
    },
  },
  {
    name: "beta",
    folder: "skills/beta",
    description: "Beta fixture summary",
    instructions: "BETA_INSTRUCTIONS_SENTINEL",
    files: {
      [sharedReference]: "BETA_SHARED_REFERENCE_SENTINEL\n",
    },
  },
];

function makeSnapshotSource() {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const tree = (entries) => {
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
  const blob = (text) => {
    const bytes = Buffer.from(text);
    return objectId("blob", bytes);
  };

  const skillTrees = folders.map((skill) => {
    const instruction = [
      "---",
      `name: ${skill.name}`,
      `description: ${skill.description}`,
      "---",
      skill.instructions,
      "",
    ].join("\n");
    const referenceEntries = Object.entries(skill.files).map(([path, text]) => [
      "100644",
      path.slice("references/".length),
      blob(text),
    ]);
    const references = tree(referenceEntries);
    const folder = tree([
      ["100644", "SKILL.md", blob(instruction)],
      ["40000", "references", references],
    ]);
    return ["40000", skill.name, folder];
  });
  const skills = tree(skillTrees);
  const root = tree([["40000", "skills", skills]]);
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${commitAuthor}\ncommitter ${commitAuthor}\n\nsynthetic twin skill folders\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
  };
}

const source = makeSnapshotSource();

function snapshot(skill) {
  const instruction = [
    "---",
    `name: ${skill.name}`,
    `description: ${skill.description}`,
    "---",
    skill.instructions,
    "",
  ].join("\n");
  const entries = [
    {
      path: "SKILL.md",
      kind: "file",
      executable: false,
      bytes: Buffer.from(instruction),
    },
    ...Object.entries(skill.files).map(([path, text]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(text),
    })),
  ];
  return {
    repository,
    folder: skill.folder,
    commit: source.commit,
    complete: true,
    git: source.git,
    entries,
  };
}

async function cacheFolder(cacheRoot, skill, readSnapshot) {
  return cacheSkillFolder({
    repository,
    folder: skill.folder,
    commit: source.commit,
    cacheRoot,
    readSnapshot,
  });
}

function expectedInstructions(skill, folder) {
  const instruction = [
    "---",
    `name: ${skill.name}`,
    `description: ${skill.description}`,
    "---",
    skill.instructions,
    "",
  ].join("\n");
  const otherFiles = Object.keys(skill.files).sort().join(", ");
  return `${instruction}\n\nFolder: ${folder.path}\nOther shipped files: ${otherFiles}. Pass the file path as file to read one.`;
}

test("twin skill folders keep shared reference names bound to their offline snapshots", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-reference-twin-folders-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const cached = new Map();

  for (const skill of folders) {
    const current = snapshot(skill);
    cached.set(
      skill.name,
      await cacheFolder(cacheRoot, skill, async () => current),
    );
  }

  const delivered = new Map();
  for (const skill of folders) {
    const description = await describeSkill(skill.name, cached.get(skill.name));
    assert.equal(
      description.shown,
      `skill ${skill.name}: ${skill.description}`,
    );
    assert.doesNotMatch(description.shown, /INSTRUCTIONS_SENTINEL/);
    assert.doesNotMatch(description.shown, /REFERENCE_SENTINEL/);
    delivered.set(skill.name, description);
  }

  let loaded = new Set(folders.map((skill) => skill.name));
  const reader = createSkillReader((name) => loaded.has(name));
  for (const skill of delivered.values()) reader.add(skill);

  for (const skill of folders) {
    const summary = delivered.get(skill.name).shown;
    assert.doesNotMatch(summary, /INSTRUCTIONS_SENTINEL/);
    assert.doesNotMatch(summary, /REFERENCE_SENTINEL/);
    assert.equal(
      await reader.read(skill.name),
      expectedInstructions(skill, cached.get(skill.name)),
    );
    assert.equal(
      await reader.read(skill.name, sharedReference),
      skill.files[sharedReference],
    );
  }
  assert.equal(
    await reader.read("alpha", alphaExtra),
    folders[0].files[alphaExtra],
  );
  await assert.rejects(
    reader.read("beta", alphaExtra),
    /File is not shipped with this skill/,
  );
  assert.equal(
    await reader.read("beta", sharedReference),
    folders[1].files[sharedReference],
    "a missing reference does not prevent reading a valid sibling",
  );

  loaded.delete("alpha");
  reader.remove("alpha");
  await assert.rejects(reader.read("alpha", sharedReference), /is not loaded/);
  assert.equal(
    await reader.read("beta", sharedReference),
    folders[1].files[sharedReference],
  );

  const offlineDelivered = new Map();
  for (const skill of folders) {
    const reopened = await cacheFolder(cacheRoot, skill, async () => {
      throw new Error("snapshot source unavailable offline");
    });
    assert.deepEqual(reopened, cached.get(skill.name));
    assert.equal(reopened.identity.commit, source.commit);
    offlineDelivered.set(skill.name, await describeSkill(skill.name, reopened));
  }

  loaded = new Set(folders.map((skill) => skill.name));
  const offlineReader = createSkillReader((name) => loaded.has(name));
  for (const skill of offlineDelivered.values()) offlineReader.add(skill);
  for (const skill of folders) {
    assert.equal(
      await offlineReader.read(skill.name),
      expectedInstructions(skill, offlineDelivered.get(skill.name).folder),
    );
    assert.equal(
      await offlineReader.read(skill.name, sharedReference),
      skill.files[sharedReference],
    );
    for (const [path, expected] of Object.entries(skill.files)) {
      assert.equal(await offlineReader.read(skill.name, path), expected);
    }
    await assert.rejects(
      offlineReader.read(skill.name, "references/missing.md"),
      /File is not shipped with this skill/,
    );
    assert.equal(
      await offlineReader.read(skill.name, sharedReference),
      skill.files[sharedReference],
    );
  }
});
