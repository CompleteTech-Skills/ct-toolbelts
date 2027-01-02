import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/cross-root-history";
const folder = "skills/guide";
const selectedPaths = ["SKILL.md", "notes.md", "empty.txt", "run.sh"];

function makeCommitSnapshot(files, parentCommit, timestamp) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const writeTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootMap = new Map();
  for (const { path, bytes, executable = false } of files) {
    const segments = path.split("/");
    let current = rootMap;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: executable ? "100755" : "100644",
      id: objectId("blob", bytes),
    });
  }

  const buildTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = buildTree(rootMap);
  for (const segment of folder.split("/").reverse()) {
    rootTree = writeTree([["40000", segment, rootTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\nrevision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    identity: { repository, folder, commit },
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: files.map(({ path, bytes, executable = false }) => ({
        path,
        kind: "file",
        executable,
        bytes,
      })),
    },
    filesByPath: new Map(files.map(({ path, bytes }) => [path, bytes])),
  };
}

function isInsideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function captureTreeState(root) {
  const files = new Map();
  async function walk(directory) {
    const items = await readdir(directory, { withFileTypes: true });
    for (const item of items) {
      const fullPath = join(directory, item.name);
      const rel = relative(root, fullPath).split(sep).join("/");
      assert.equal(
        item.isSymbolicLink(),
        false,
        `unexpected symlink: ${fullPath}`,
      );
      if (item.isDirectory()) {
        await walk(fullPath);
      } else if (item.isFile()) {
        files.set(rel, await readFile(fullPath));
      } else {
        assert.fail(`unexpected filesystem entry: ${fullPath}`);
      }
    }
  }
  await walk(root);
  return [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function assertBytesEqual(actual, expected, label) {
  assert.deepEqual(Buffer.from(actual), Buffer.from(expected), label);
}

function assertTreeStateEqual(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: file count mismatch`);
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(
      actual[i][0],
      expected[i][0],
      `${label}: path mismatch at ${i}`,
    );
    assertBytesEqual(
      actual[i][1],
      expected[i][1],
      `${label}: bytes mismatch for ${expected[i][0]}`,
    );
  }
}

async function assertInventoryMatchesHistory({
  label,
  cacheRoot,
  pins,
  inventory,
  history,
  revisionsByCommit,
}) {
  assert.equal(inventory.length, pins.length, `${label}: inventory length`);
  assert.equal(history.length, selectedPaths.length, `${label}: history paths`);

  for (const [position, pin] of pins.entries()) {
    const inv = inventory[position];
    const fixture = revisionsByCommit.get(pin.commit);
    assert.ok(fixture, `${label}: missing fixture for ${pin.commit}`);

    if (inv.status === "available") {
      assert.equal(
        isInsideRoot(cacheRoot, inv.folder.path),
        true,
        `${label}: cached path must stay inside requested root`,
      );
      assert.deepEqual(inv.folder.identity, pin);
      assert.deepEqual(
        inv.folder.files,
        [...fixture.filesByPath.keys()].sort(),
      );
    } else {
      assert.equal(
        inv.status,
        "missing",
        `${label}: expected missing or available at position ${position + 1}`,
      );
    }

    for (const fileHistory of history) {
      const obs = fileHistory.observations[position];
      assert.equal(obs.position, position + 1);
      assert.deepEqual(obs.identity, pin);

      if (inv.status === "missing") {
        assert.equal(obs.status, "missing-pin");
        assert.equal("bytes" in obs, false);
        continue;
      }

      const expectedBytes = fixture.filesByPath.get(fileHistory.path);
      if (expectedBytes === undefined) {
        assert.equal(obs.status, "missing-file");
        assert.equal("bytes" in obs, false);
        assert.equal(
          inv.folder.files.includes(fileHistory.path),
          false,
          `${label}: inventory must not list absent companion file ${fileHistory.path}`,
        );
      } else {
        assert.equal(obs.status, "read");
        assertBytesEqual(
          obs.bytes,
          expectedBytes,
          `${label}: observation bytes for ${fileHistory.path} at position ${position + 1}`,
        );
        const diskBytes = await readFile(
          join(inv.folder.path, ...fileHistory.path.split("/")),
        );
        assertBytesEqual(
          diskBytes,
          expectedBytes,
          `${label}: disk bytes for ${fileHistory.path} at position ${position + 1}`,
        );
        assertBytesEqual(
          diskBytes,
          obs.bytes,
          `${label}: disk vs observation bytes for ${fileHistory.path} at position ${position + 1}`,
        );
      }
    }
  }
}

test("offline pin inventory and selected file history stay local to each cache root", async (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected network fetch during offline test");
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "offline-history-across-roots-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const rootOne = join(sandbox, "cache-one");
  const rootTwo = join(sandbox, "cache-two");
  const sentinelPath = join(sandbox, "must-not-exist-sentinel");
  const scriptBytes = Buffer.from(`#!/bin/sh\necho ran > "${sentinelPath}"\n`);

  const revA = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide v1\n") },
      { path: "notes.md", bytes: Buffer.from("notes from revision A\n") },
      { path: "empty.txt", bytes: Buffer.alloc(0) },
      { path: "run.sh", bytes: scriptBytes, executable: true },
    ],
    undefined,
    1700000101,
  );
  const revB = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide v2 without notes\n") },
      { path: "empty.txt", bytes: Buffer.alloc(0) },
      { path: "run.sh", bytes: scriptBytes, executable: true },
    ],
    revA.identity.commit,
    1700000102,
  );
  const revC = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide v3\n") },
      {
        path: "notes.md",
        bytes: Buffer.from([0x00, 0x0a, 0x68, 0x69, 0x7f, 0xff]),
      },
      { path: "empty.txt", bytes: Buffer.from("non-empty in C\n") },
      { path: "run.sh", bytes: scriptBytes, executable: false },
    ],
    revB.identity.commit,
    1700000103,
  );
  const revD = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide v4\n") },
      { path: "notes.md", bytes: Buffer.from("notes from revision D\n") },
      { path: "empty.txt", bytes: Buffer.alloc(0) },
      { path: "run.sh", bytes: scriptBytes, executable: false },
    ],
    revC.identity.commit,
    1700000104,
  );

  const revisionsByCommit = new Map([
    [revA.identity.commit, revA],
    [revB.identity.commit, revB],
    [revC.identity.commit, revC],
    [revD.identity.commit, revD],
  ]);

  // Sequence includes repeated revA, revB (present folder lacking notes.md),
  // empty.txt, revC (binary notes.md, non-empty empty.txt), and revD.
  const pins = [
    revA.identity,
    revB.identity,
    revA.identity,
    revC.identity,
    revD.identity,
  ];

  const fillPin = async (cacheRoot, revision) =>
    cacheSkillFolder({
      ...revision.identity,
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.deepEqual(identity, revision.identity);
        return revision.snapshot;
      },
    });

  const missError = new Error("offline cache miss");
  const readRoot = async (cacheRoot, expectedMissingCommits, label) => {
    const missCalls = [];
    const inventory = await inventoryOfflineFolderPins({ cacheRoot, pins });
    const history = await compareOfflineSkillFileHistory({
      identities: pins,
      paths: selectedPaths,
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        missCalls.push(identity.commit);
        assert.equal(
          expectedMissingCommits.has(identity.commit),
          true,
          `${label}: unexpected fetch for cached commit ${identity.commit}`,
        );
        throw missError;
      },
    });
    assert.deepEqual(
      new Set(missCalls),
      expectedMissingCommits,
      `${label}: miss callbacks should match only missing pins`,
    );
    await assertInventoryMatchesHistory({
      label,
      cacheRoot,
      pins,
      inventory,
      history,
      revisionsByCommit,
    });
    assert.deepEqual(
      inventory[0],
      inventory[2],
      `${label}: repeated pin must produce identical inventory entries`,
    );
    return { inventory, history };
  };

  let rootOneBeforeFill;
  let rootTwoBeforeFill;

  await t.test(
    "populate two cache roots with overlapping revisions",
    async () => {
      await fillPin(rootOne, revA);
      await fillPin(rootOne, revB);
      await fillPin(rootTwo, revA);
      await fillPin(rootTwo, revC);
      await fillPin(rootTwo, revD);
    },
  );

  await t.test("alternate reads between roots before gap fill", async () => {
    const oneMissing = new Set([revC.identity.commit, revD.identity.commit]);
    const twoMissing = new Set([revB.identity.commit]);

    const firstOne = await readRoot(rootOne, oneMissing, "rootOne-pass1");
    const firstTwo = await readRoot(rootTwo, twoMissing, "rootTwo-pass1");
    const secondOne = await readRoot(rootOne, oneMissing, "rootOne-pass2");
    const secondTwo = await readRoot(rootTwo, twoMissing, "rootTwo-pass2");

    assert.deepEqual(
      firstOne.inventory.map(({ status }) => status),
      ["available", "available", "available", "missing", "missing"],
    );
    assert.deepEqual(
      firstTwo.inventory.map(({ status }) => status),
      ["available", "missing", "available", "available", "available"],
    );

    const oneNotes = firstOne.history.find((h) => h.path === "notes.md");
    assert.deepEqual(
      oneNotes.observations.map(({ status }) => status),
      ["read", "missing-file", "read", "missing-pin", "missing-pin"],
    );
    const oneEmpty = firstOne.history.find((h) => h.path === "empty.txt");
    assert.deepEqual(
      oneEmpty.observations.map(({ status }) => status),
      ["read", "read", "read", "missing-pin", "missing-pin"],
    );
    assertBytesEqual(oneEmpty.observations[0].bytes, Buffer.alloc(0));
    assertBytesEqual(oneEmpty.observations[1].bytes, Buffer.alloc(0));
    assertBytesEqual(oneEmpty.observations[2].bytes, Buffer.alloc(0));

    const twoNotes = firstTwo.history.find((h) => h.path === "notes.md");
    assert.deepEqual(
      twoNotes.observations.map(({ status }) => status),
      ["read", "missing-pin", "read", "read", "read"],
    );
    const twoEmpty = firstTwo.history.find((h) => h.path === "empty.txt");
    assert.deepEqual(
      twoEmpty.observations.map(({ status }) => status),
      ["read", "missing-pin", "read", "read", "read"],
    );
    assertBytesEqual(twoEmpty.observations[0].bytes, Buffer.alloc(0));
    assertBytesEqual(
      twoEmpty.observations[3].bytes,
      Buffer.from("non-empty in C\n"),
    );

    assert.deepEqual(secondOne, firstOne);
    assert.deepEqual(secondTwo, firstTwo);

    rootOneBeforeFill = firstOne;
    rootTwoBeforeFill = {
      result: firstTwo,
      tree: await captureTreeState(rootTwo),
    };
  });

  await t.test(
    "fill one gap in rootOne and confirm rootTwo is unchanged",
    async () => {
      await fillPin(rootOne, revC);

      const afterOne = await readRoot(
        rootOne,
        new Set([revD.identity.commit]),
        "rootOne-after-fill",
      );
      const afterTwo = await readRoot(
        rootTwo,
        new Set([revB.identity.commit]),
        "rootTwo-after-fill",
      );

      assert.deepEqual(
        afterOne.inventory.map(({ status }) => status),
        ["available", "available", "available", "available", "missing"],
      );
      const afterOneNotes = afterOne.history.find((h) => h.path === "notes.md");
      assert.deepEqual(
        afterOneNotes.observations.map(({ status }) => status),
        ["read", "missing-file", "read", "read", "missing-pin"],
      );
      assertBytesEqual(
        afterOneNotes.observations[3].bytes,
        Buffer.from([0x00, 0x0a, 0x68, 0x69, 0x7f, 0xff]),
      );
      assertBytesEqual(
        afterOne.history.find((h) => h.path === "empty.txt").observations[3]
          .bytes,
        Buffer.from("non-empty in C\n"),
      );
      assert.deepEqual(
        afterOne.inventory[0],
        rootOneBeforeFill.inventory[0],
        "previously cached pin in rootOne must remain identical",
      );

      assert.deepEqual(afterTwo, rootTwoBeforeFill.result);
      const rootTwoAfterTree = await captureTreeState(rootTwo);
      assertTreeStateEqual(rootTwoAfterTree, rootTwoBeforeFill.tree, "rootTwo");
    },
  );

  await t.test(
    "no network fetches occurred and file contents never executed",
    async () => {
      assert.equal(fetchCalls, 0);
      await assert.rejects(
        lstat(sentinelPath),
        (error) => error?.code === "ENOENT",
        "script fixture must never execute",
      );
    },
  );
});
