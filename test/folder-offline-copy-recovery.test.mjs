import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/copy-recovery";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function snapshot({ folder, message, files }) {
  const trees = {};
  const tree = (entries) => {
    const ordered = [...entries].sort((left, right) => {
      const leftName = left[0] === "40000" ? `${left[1]}/` : left[1];
      const rightName = right[0] === "40000" ? `${right[1]}/` : right[1];
      return leftName.localeCompare(rightName, "en");
    });
    const body = Buffer.concat(
      ordered.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const entries = Object.entries(files).map(([path, value]) => {
    const file = typeof value === "string" ? { text: value } : value;
    const bytes = Buffer.isBuffer(file.bytes)
      ? file.bytes
      : Buffer.from(file.text);
    return { path, bytes, executable: file.executable ?? false };
  });
  let folderTree = tree(
    entries.map(({ path, bytes, executable }) => [
      executable ? "100755" : "100644",
      path,
      objectId("blob", bytes),
    ]),
  );
  for (const segment of folder.split("/").toReversed()) {
    folderTree = tree([["40000", segment, folderTree]]);
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${folderTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: entries.map(({ path, bytes, executable }) => ({
      path,
      kind: "file",
      executable,
      bytes,
    })),
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

async function cacheFixture(root, fixture) {
  return cacheSkillFolder({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
    cacheRoot: root,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, {
        repository: fixture.repository,
        folder: fixture.folder,
        commit: fixture.commit,
      });
      return fixture;
    },
  });
}

async function transferEntry(fromRoot, toRoot, identity) {
  const key = cacheKey(identity);
  const record = (await readFile(join(fromRoot, key), "utf8")).trim();
  const [recordKey, entryId] = record.split(" ");
  assert.equal(recordKey, key);
  const entryName = `.entry-${entryId}`;
  await cp(join(fromRoot, entryName), join(toRoot, entryName), {
    recursive: true,
    errorOnExist: true,
  });
  await writeFile(join(toRoot, key), record, { flag: "wx" });
}

async function assertSnapshot(cached, expected) {
  assert.deepEqual(
    cached.files,
    expected.entries.map(({ path }) => path).sort(),
  );
  for (const entry of expected.entries) {
    const path = join(cached.path, ...entry.path.split("/"));
    assert.deepEqual(await readFile(path), entry.bytes);
    if (process.platform !== "win32") {
      assert.equal(
        (await stat(path)).mode & 0o111,
        entry.executable ? 0o111 : 0,
      );
    }
  }
}

test("recovers a partial offline copy by exact folder pins", async (t) => {
  const sandbox = await realpath(
    await (
      await import("node:fs/promises")
    ).mkdtemp(join(tmpdir(), "folder-offline-copy-recovery-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const sourceRoot = join(sandbox, "source");
  const copyRoot = join(sandbox, "copy");
  await mkdir(sourceRoot);
  await mkdir(copyRoot);

  const alphaFolder = "skills/alpha";
  const betaFolder = "skills/beta";
  const alphaOld = snapshot({
    folder: alphaFolder,
    message: "alpha first pin",
    files: {
      "SKILL.md": "alpha stable\n",
      "run.sh": { text: "echo alpha\n", executable: true },
    },
  });
  const alphaSame = snapshot({
    folder: alphaFolder,
    message: "alpha identical contents, distinct commit",
    files: {
      "SKILL.md": "alpha stable\n",
      "run.sh": { text: "echo alpha\n", executable: true },
    },
  });
  const alphaNext = snapshot({
    folder: alphaFolder,
    message: "alpha changed pin",
    files: {
      "SKILL.md": "alpha updated\n",
      "run.sh": { text: "echo alpha\n", executable: true },
    },
  });
  const betaOld = snapshot({
    folder: betaFolder,
    message: "beta missing pin",
    files: {
      "SKILL.md": "beta old\n",
      "data.bin": { bytes: Buffer.from([0, 255, 12]) },
    },
  });
  const betaNew = snapshot({
    folder: betaFolder,
    message: "beta copied pin",
    files: {
      "SKILL.md": "beta new\n",
      "data.bin": { bytes: Buffer.from([0, 254, 12]) },
    },
  });
  assert.notEqual(alphaOld.commit, alphaSame.commit);
  const fixtures = [alphaOld, alphaSame, alphaNext, betaOld, betaNew];
  for (const fixture of fixtures) await cacheFixture(sourceRoot, fixture);

  const copied = [alphaOld, alphaSame, betaNew];
  for (const fixture of copied) {
    await transferEntry(sourceRoot, copyRoot, {
      repository,
      folder: fixture.folder,
      commit: fixture.commit,
    });
  }
  await rm(sourceRoot, { recursive: true, force: true });

  const pins = fixtures.map(({ folder, commit }) => ({
    repository,
    folder,
    commit,
  }));
  const before = await inventoryOfflineFolderPins({
    cacheRoot: copyRoot,
    pins,
  });
  assert.deepEqual(
    before.map(({ status }) => status),
    ["available", "available", "missing", "missing", "available"],
  );
  for (const index of [0, 1, 4])
    await assertSnapshot(before[index].folder, fixtures[index]);

  const alphaMissing = await compareCachedSkillFolderRevisions({
    from: { repository, folder: alphaFolder, commit: alphaOld.commit },
    to: { repository, folder: alphaFolder, commit: alphaNext.commit },
    cacheRoot: copyRoot,
  });
  assert.equal(alphaMissing.complete, false);
  assert.deepEqual(alphaMissing.missing, [pins[2]]);
  const betaMissing = await compareCachedSkillFolderRevisions({
    from: { repository, folder: betaFolder, commit: betaOld.commit },
    to: { repository, folder: betaFolder, commit: betaNew.commit },
    cacheRoot: copyRoot,
  });
  assert.equal(betaMissing.complete, false);
  assert.deepEqual(betaMissing.missing, [pins[3]]);
  const unchanged = await compareCachedSkillFolderRevisions({
    from: { repository, folder: alphaFolder, commit: alphaOld.commit },
    to: { repository, folder: alphaFolder, commit: alphaSame.commit },
    cacheRoot: copyRoot,
  });
  assert.equal(unchanged.complete, true);
  assert.deepEqual(unchanged.added, []);
  assert.deepEqual(unchanged.removed, []);
  assert.deepEqual(unchanged.byteChanged, []);
  assert.deepEqual(unchanged.executableOnly, []);
  assert.deepEqual(unchanged.executableChanged, []);

  await cacheFixture(copyRoot, alphaNext);
  const after = await inventoryOfflineFolderPins({ cacheRoot: copyRoot, pins });
  assert.deepEqual(
    after.map(({ status }) => status),
    ["available", "available", "available", "missing", "available"],
  );
  await assertSnapshot(after[2].folder, alphaNext);
  const recoveredDiff = await compareCachedSkillFolderRevisions({
    from: { repository, folder: alphaFolder, commit: alphaOld.commit },
    to: { repository, folder: alphaFolder, commit: alphaNext.commit },
    cacheRoot: copyRoot,
  });
  assert.equal(recoveredDiff.complete, true);
  assert.deepEqual(recoveredDiff.byteChanged, ["SKILL.md"]);
  const stillMissing = await compareCachedSkillFolderRevisions({
    from: { repository, folder: betaFolder, commit: betaOld.commit },
    to: { repository, folder: betaFolder, commit: betaNew.commit },
    cacheRoot: copyRoot,
  });
  assert.equal(stillMissing.complete, false);
  assert.deepEqual(stillMissing.missing, [pins[3]]);

  const secondPassReads = [];
  for (const pin of pins) {
    await cacheSkillFolder({
      ...pin,
      cacheRoot: copyRoot,
      readSnapshot: async (identity) => {
        secondPassReads.push(identity);
        throw new Error(
          `offline missing ${identity.folder}@${identity.commit}`,
        );
      },
    }).then(
      () => undefined,
      (error) => assert.match(error.message, /^offline missing /),
    );
  }
  assert.deepEqual(secondPassReads, [pins[3]]);
});
