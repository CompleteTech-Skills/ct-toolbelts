import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-replay";
const commitMessage = "shared pinned commit";

function gitObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeSnapshot(folder, allContent) {
  const content = allContent[folder];
  const entries = Object.entries(content).map(([path, text]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(text),
  }));
  const trees = {};
  const saveTree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const allFiles = Object.entries(allContent).flatMap(([root, files]) =>
    Object.entries(files).map(([path, text]) => ({
      path: `${root}/${path}`,
      bytes: Buffer.from(text),
    })),
  );
  const root = new Map();
  for (const file of allFiles) {
    const segments = file.path.split("/");
    let directory = root;
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), file.bytes);
  }
  const buildDirectory = (directory) =>
    saveTree(
      [...directory]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, buildDirectory(value)]
            : ["100644", name, gitObject("blob", value)],
        ),
    );
  const rootTree = buildDirectory(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${commitMessage}\n`,
  );
  const fullCommit = gitObject("commit", commitBody);
  const targetEntries = entries;
  return {
    repository,
    folder,
    commit: fullCommit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: targetEntries,
  };
}

test("cached pinned folders replay after their source tree is gone", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-replay-no-source-"));
  const root = await realpath(temporary);
  const sourceRoot = join(root, "synthetic-repository");
  const cacheRoot = join(root, "cache");
  await mkdir(sourceRoot);
  await mkdir(cacheRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const expected = new Map([
    [
      "skills/alpha",
      {
        "SKILL.md": "alpha skill text\n",
        "references/shared.md": "shared fixture bytes\n",
        "references/alpha-only.md": "alpha specific bytes\n",
      },
    ],
    [
      "skills/beta",
      {
        "SKILL.md": "beta skill text\n",
        "references/shared.md": "shared fixture bytes\n",
        "references/beta-only.md": "beta specific bytes\n",
      },
    ],
    [
      "skills/gamma",
      {
        "SKILL.md": "never fetched sibling\n",
      },
    ],
  ]);
  // Store a real temporary source tree and independently retain expected bytes.
  for (const [folder, files] of expected) {
    for (const [path, text] of Object.entries(files)) {
      const destination = join(sourceRoot, folder, path);
      await mkdir(join(destination, ".."), { recursive: true });
      await writeFile(destination, text);
    }
  }
  let sourceContent = Object.fromEntries(expected);
  const snapshots = new Map(
    [...expected].map(([folder]) => [
      folder,
      makeSnapshot(folder, sourceContent),
    ]),
  );
  const commit = snapshots.get("skills/alpha").commit;
  const identities = [...expected.keys()].map((folder) => ({
    repository,
    folder,
    commit,
  }));
  const readerCalls = [];
  const reader = async (identity) => {
    readerCalls.push(identity.folder);
    const snapshot = snapshots.get(identity.folder);
    if (!snapshot) throw new Error(`offline miss for ${identity.folder}`);
    return snapshot;
  };

  for (const identity of identities.slice(0, 2)) {
    await cacheSkillFolder({ ...identity, cacheRoot, readSnapshot: reader });
  }
  assert.deepEqual(readerCalls, ["skills/alpha", "skills/beta"]);

  // Drop all source state and retain only serialized pin identities and cache root.
  await rm(sourceRoot, { recursive: true, force: true });
  snapshots.clear();
  sourceContent = undefined;
  const reopenedPins = JSON.parse(JSON.stringify(identities.slice(0, 2)));
  let reopenReaderCalls = 0;
  const offlineReader = async () => {
    reopenReaderCalls += 1;
    throw new Error("reader must not be called for cached pins");
  };

  for (const identity of reopenedPins) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    const expectedFiles = expected.get(identity.folder);
    assert.deepEqual(cached.files, Object.keys(expectedFiles).sort());
    for (const [path, text] of Object.entries(expectedFiles)) {
      assert.deepEqual(
        await readFile(join(cached.path, path)),
        Buffer.from(text),
      );
    }
  }
  assert.equal(reopenReaderCalls, 0);

  const neverFetched = JSON.parse(JSON.stringify(identities[2]));
  await assert.rejects(
    cacheSkillFolder({
      ...neverFetched,
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /reader must not be called for cached pins/,
  );
  assert.equal(reopenReaderCalls, 1);

  // The failed miss does not disturb either previously cached sibling.
  for (const identity of reopenedPins) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    for (const [path, text] of Object.entries(expected.get(identity.folder))) {
      assert.deepEqual(
        await readFile(join(cached.path, path)),
        Buffer.from(text),
      );
    }
  }
  assert.equal(reopenReaderCalls, 1);
});
