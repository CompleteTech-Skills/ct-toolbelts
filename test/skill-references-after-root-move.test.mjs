import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-root-move";
const skillName = "layout-demo";
const sharedDescription = "Shared compact fixture summary";
const sharedReference = "references/shared.md";
const rootOnlyReference = "references/root-only.md";
const nestedOnlyReference = "references/deep/nested-only.md";
const commitAuthor = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildCommit(message, files) {
  const trees = {};
  const makeTree = (entries) => {
    const sorted = [...entries].sort(([, a], [, b]) => {
      const aKey = a.mode === "40000" ? `${a.name}/` : a.name;
      const bKey = b.mode === "40000" ? `${b.name}/` : b.name;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });
    const bytes = Buffer.concat(
      sorted.flatMap(([, entry]) => [
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };

  const rootDir = new Map();
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    let current = rootDir;
    for (const part of parts.slice(0, -1)) {
      if (!current.has(part)) current.set(part, new Map());
      current = current.get(part);
    }
    const name = parts.at(-1);
    current.set(name, Buffer.from(text));
  }

  const writeDir = (dir) => {
    const entries = [];
    for (const [name, value] of dir.entries()) {
      if (value instanceof Map) {
        entries.push([name, { mode: "40000", name, id: writeDir(value) }]);
      } else {
        entries.push([
          name,
          { mode: "100644", name, id: objectId("blob", value) },
        ]);
      }
    }
    return makeTree(entries);
  };

  const rootTree = writeDir(rootDir);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${commitAuthor}\ncommitter ${commitAuthor}\n\n${message}\n`,
  );
  return {
    commit: objectId("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

function skillMarkdown(instructions) {
  return [
    "---",
    `name: ${skillName}`,
    `description: ${sharedDescription}`,
    "---",
    instructions,
    "",
  ].join("\n");
}

function makeLayout(label, folder, instructions, files) {
  const skillFiles = {
    "SKILL.md": skillMarkdown(instructions),
    ...files,
  };
  const prefix = folder === "." ? "" : `${folder}/`;
  const repoFiles = Object.fromEntries(
    Object.entries(skillFiles).map(([path, text]) => [
      `${prefix}${path}`,
      text,
    ]),
  );
  const source = buildCommit(`synthetic ${label} layout`, repoFiles);
  return {
    folder,
    instructions,
    files,
    skillFiles,
    source,
    snapshot() {
      return {
        repository,
        folder,
        commit: source.commit,
        complete: true,
        git: source.git,
        entries: Object.entries(skillFiles).map(([path, text]) => ({
          path,
          kind: "file",
          executable: false,
          bytes: Buffer.from(text),
        })),
      };
    },
  };
}

const rootLayout = makeLayout("root", ".", "ROOT_INSTRUCTIONS_SENTINEL", {
  [sharedReference]: "ROOT_SHARED_REFERENCE_SENTINEL\n",
  [rootOnlyReference]: "ROOT_ONLY_REFERENCE_SENTINEL\n",
});

const nestedLayout = makeLayout(
  "nested",
  `skills/${skillName}`,
  "NESTED_INSTRUCTIONS_SENTINEL",
  {
    [sharedReference]: "NESTED_SHARED_REFERENCE_SENTINEL\n",
    [nestedOnlyReference]: "NESTED_ONLY_REFERENCE_SENTINEL\n",
  },
);

function expectedInstructions(layout, cached) {
  const otherFiles = Object.keys(layout.files).sort().join(", ");
  return `${layout.skillFiles["SKILL.md"]}\n\nFolder: ${resolve(cached.path)}\nOther shipped files: ${otherFiles}. Pass the file path as file to read one.`;
}

const offline = async () => {
  throw new Error("snapshot source unavailable offline");
};

test("cached skill preserves compact summary and isolates references across root-to-nested move and return", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-references-after-root-move-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const rootCached = await cacheSkillFolder({
    repository,
    folder: rootLayout.folder,
    commit: rootLayout.source.commit,
    cacheRoot,
    readSnapshot: async () => rootLayout.snapshot(),
  });
  const nestedCached = await cacheSkillFolder({
    repository,
    folder: nestedLayout.folder,
    commit: nestedLayout.source.commit,
    cacheRoot,
    readSnapshot: async () => nestedLayout.snapshot(),
  });

  assert.notEqual(rootLayout.source.commit, nestedLayout.source.commit);
  assert.notEqual(resolve(rootCached.path), resolve(nestedCached.path));
  assert.equal(rootCached.identity.folder, ".");
  assert.equal(nestedCached.identity.folder, `skills/${skillName}`);

  const loaded = new Set();
  const reader = createSkillReader((name) => loaded.has(name));

  // First pin: repository root layout, opened offline from cache.
  const rootOffline = await cacheSkillFolder({
    repository,
    folder: rootLayout.folder,
    commit: rootLayout.source.commit,
    cacheRoot,
    readSnapshot: offline,
  });
  assert.deepEqual(rootOffline, rootCached);

  const rootDelivered = await describeSkill(skillName, rootOffline);
  assert.equal(rootDelivered.shown, `skill ${skillName}: ${sharedDescription}`);
  assert.doesNotMatch(
    rootDelivered.shown,
    /INSTRUCTIONS_SENTINEL|REFERENCE_SENTINEL|root-only|nested-only/,
  );

  reader.add(rootDelivered);
  loaded.add(skillName);

  assert.equal(
    await reader.read(skillName),
    expectedInstructions(rootLayout, rootOffline),
  );
  assert.equal(
    await reader.read(skillName, sharedReference),
    rootLayout.files[sharedReference],
  );
  assert.equal(
    await reader.read(skillName, rootOnlyReference),
    rootLayout.files[rootOnlyReference],
  );
  await assert.rejects(
    reader.read(skillName, nestedOnlyReference),
    /File is not shipped with this skill/,
  );
  await assert.rejects(
    reader.read(skillName, `skills/${skillName}/SKILL.md`),
    /File is not shipped with this skill/,
  );

  // Unload between layouts.
  loaded.delete(skillName);
  reader.remove(skillName);
  await assert.rejects(
    reader.read(skillName),
    /is not loaded\. Do not follow it from memory\./,
  );
  await assert.rejects(
    reader.read(skillName, sharedReference),
    /is not loaded\. Do not follow it from memory\./,
  );
  await assert.rejects(
    reader.read(skillName, rootOnlyReference),
    /is not loaded\. Do not follow it from memory\./,
  );

  // Second pin: nested skill folder at another commit, opened offline.
  const nestedOffline = await cacheSkillFolder({
    repository,
    folder: nestedLayout.folder,
    commit: nestedLayout.source.commit,
    cacheRoot,
    readSnapshot: offline,
  });
  assert.deepEqual(nestedOffline, nestedCached);

  const nestedDelivered = await describeSkill(skillName, nestedOffline);
  assert.equal(nestedDelivered.shown, rootDelivered.shown);
  assert.doesNotMatch(
    nestedDelivered.shown,
    /INSTRUCTIONS_SENTINEL|REFERENCE_SENTINEL|root-only|nested-only/,
  );

  reader.add(nestedDelivered);
  loaded.add(skillName);

  const nestedBody = await reader.read(skillName);
  assert.equal(nestedBody, expectedInstructions(nestedLayout, nestedOffline));
  assert.doesNotMatch(nestedBody, /ROOT_INSTRUCTIONS_SENTINEL|root-only\.md/);
  assert.equal(
    await reader.read(skillName, sharedReference),
    nestedLayout.files[sharedReference],
  );
  assert.equal(
    await reader.read(skillName, nestedOnlyReference),
    nestedLayout.files[nestedOnlyReference],
  );
  await assert.rejects(
    reader.read(skillName, rootOnlyReference),
    /File is not shipped with this skill/,
  );
  assert.equal(
    await reader.read(skillName, sharedReference),
    nestedLayout.files[sharedReference],
    "rejecting a stale root-layout file does not disrupt active reads",
  );

  // Unload nested layout and return to the first cached pin offline.
  loaded.delete(skillName);
  reader.remove(skillName);
  await assert.rejects(
    reader.read(skillName),
    /is not loaded\. Do not follow it from memory\./,
  );
  await assert.rejects(
    reader.read(skillName, nestedOnlyReference),
    /is not loaded\. Do not follow it from memory\./,
  );

  const returnedRoot = await cacheSkillFolder({
    repository,
    folder: rootLayout.folder,
    commit: rootLayout.source.commit,
    cacheRoot,
    readSnapshot: offline,
  });
  assert.deepEqual(returnedRoot, rootCached);

  const returnedDelivered = await describeSkill(skillName, returnedRoot);
  assert.equal(returnedDelivered.shown, rootDelivered.shown);
  reader.add(returnedDelivered);
  loaded.add(skillName);

  const returnedBody = await reader.read(skillName);
  assert.equal(returnedBody, expectedInstructions(rootLayout, returnedRoot));
  assert.doesNotMatch(
    returnedBody,
    /NESTED_INSTRUCTIONS_SENTINEL|nested-only\.md/,
  );
  assert.equal(
    await reader.read(skillName, sharedReference),
    rootLayout.files[sharedReference],
  );
  assert.equal(
    await reader.read(skillName, rootOnlyReference),
    rootLayout.files[rootOnlyReference],
  );
  await assert.rejects(
    reader.read(skillName, nestedOnlyReference),
    /File is not shipped with this skill/,
  );
  assert.equal(
    await reader.read(skillName, sharedReference),
    rootLayout.files[sharedReference],
    "rejecting a stale nested-layout file does not disrupt returned root reads",
  );
});
