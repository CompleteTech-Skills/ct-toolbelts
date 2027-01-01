import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";

const repository = "example-org/renamed-companions";
const folder = "skills/companions";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(message, files) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const parts = `${folder}/${path}`.split("/");
    let node = root;
    for (const segment of parts.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(parts.at(-1), Buffer.from(bytes));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => {
        const leftIsDir = directory.get(left) instanceof Map;
        const rightIsDir = directory.get(right) instanceof Map;
        return Buffer.compare(
          Buffer.from(`${left}${leftIsDir ? "/" : ""}`),
          Buffer.from(`${right}${rightIsDir ? "/" : ""}`),
        );
      })
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

function identity(snapshot) {
  return { repository, folder, commit: snapshot.commit };
}

function resultAt(results, requestIndex, path) {
  return results.find(
    (result) => result.requestIndex === requestIndex && result.path === path,
  );
}

test("retries a missing middle pin after companions swap paths through a temporary name", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "renamed-companions-retry-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const bytesA = Buffer.from("companion A bytes\n");
  const bytesB = Buffer.from("companion B bytes\n");
  const emptyBytes = Buffer.alloc(0);
  const skillBytes = Buffer.from("# Synthetic companion fixture\n");
  const first = makeSnapshot("initial companion paths", {
    "SKILL.md": skillBytes,
    "first.dat": bytesA,
    "second.dat": bytesB,
    "empty.dat": emptyBytes,
  });
  const middle = makeSnapshot("first companion moved aside", {
    "SKILL.md": skillBytes,
    "temporary.dat": bytesA,
    "second.dat": bytesB,
    "empty.dat": emptyBytes,
  });
  const last = makeSnapshot("companions finish their swap", {
    "SKILL.md": skillBytes,
    "first.dat": bytesB,
    "second.dat": bytesA,
    "empty.dat": emptyBytes,
  });
  const snapshots = new Map(
    [first, middle, last].map((snapshot) => [snapshot.commit, snapshot]),
  );

  let middleAvailable = false;
  const readCalls = [];
  const readSnapshot = async (requested) => {
    readCalls.push(requested.commit);
    if (requested.commit === middle.commit && !middleAvailable) {
      throw new Error("middle snapshot temporarily unavailable");
    }
    const snapshot = snapshots.get(requested.commit);
    if (!snapshot) throw new Error("unknown synthetic commit");
    return snapshot;
  };
  const requestedPaths = [
    "first.dat",
    "second.dat",
    "temporary.dat",
    "empty.dat",
    "absent.dat",
  ];
  const requests = [first, middle, last].map((snapshot) => ({
    ...identity(snapshot),
    files: [...requestedPaths],
  }));

  const run = await runRenamedFileRetry({ requests, cacheRoot, readSnapshot });
  for (const path of requestedPaths) {
    assert.equal(resultAt(run.results, 1, path).status, "missing-pin");
  }
  assert.deepEqual(
    readCalls.sort(),
    [first.commit, middle.commit, last.commit].sort(),
  );
  for (const [requestIndex, expected] of [
    { "first.dat": bytesA, "second.dat": bytesB, "empty.dat": emptyBytes },
    { "first.dat": bytesB, "second.dat": bytesA, "empty.dat": emptyBytes },
  ].entries()) {
    const actualRequestIndex = requestIndex === 0 ? 0 : 2;
    for (const [path, bytes] of Object.entries(expected)) {
      const result = resultAt(run.results, actualRequestIndex, path);
      assert.equal(result.status, "read", `${actualRequestIndex}:${path}`);
      assert.deepEqual(Buffer.from(result.bytes), bytes);
    }
  }
  assert.equal(
    resultAt(run.results, 0, "temporary.dat").status,
    "missing-file",
  );
  assert.equal(
    resultAt(run.results, 2, "temporary.dat").status,
    "missing-file",
  );
  assert.equal(resultAt(run.results, 0, "absent.dat").status, "missing-file");
  assert.equal(resultAt(run.results, 2, "absent.dat").status, "missing-file");
  assert.equal(resultAt(run.results, 0, "empty.dat").bytes.length, 0);

  readCalls.length = 0;
  const repeated = await runRenamedFileRetry({
    requests: [
      { ...identity(first), files: [...requestedPaths] },
      {
        ...identity(middle),
        files: [
          "empty.dat",
          "absent.dat",
          "temporary.dat",
          "second.dat",
          "first.dat",
        ],
      },
      { ...identity(last), files: [...requestedPaths] },
    ],
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(readCalls, [middle.commit]);
  assert.equal(
    resultAt(repeated.results, 1, "first.dat").status,
    "missing-pin",
  );
  assert.equal(
    resultAt(repeated.results, 1, "empty.dat").status,
    "missing-pin",
  );

  middleAvailable = true;
  readCalls.length = 0;
  const retried = await repeated.retryFailedPins([1]);
  assert.deepEqual(readCalls, [middle.commit]);
  for (const [path, status] of [
    ["first.dat", "missing-file"],
    ["second.dat", "read"],
    ["temporary.dat", "read"],
    ["empty.dat", "read"],
    ["absent.dat", "missing-file"],
  ]) {
    assert.equal(resultAt(retried, 1, path).status, status, path);
  }
  assert.deepEqual(
    Buffer.from(resultAt(retried, 1, "temporary.dat").bytes),
    bytesA,
  );
  assert.deepEqual(
    Buffer.from(resultAt(retried, 1, "second.dat").bytes),
    bytesB,
  );
  assert.equal(resultAt(retried, 1, "empty.dat").bytes.length, 0);

  const sequence = await compareCachedSkillFolderRevisionSequence({
    identities: [identity(first), identity(middle), identity(last)],
    cacheRoot,
  });
  assert.equal(sequence.complete, true);
  assert.deepEqual(
    sequence.steps.map(({ diff }) => [
      diff.added,
      diff.removed,
      diff.byteChanged,
    ]),
    [
      [["temporary.dat"], ["first.dat"], []],
      [["first.dat"], ["temporary.dat"], ["second.dat"]],
    ],
  );
  assert.deepEqual(sequence.netChanges.added, []);
  assert.deepEqual(sequence.netChanges.removed, []);
  assert.deepEqual(sequence.netChanges.byteChanged, [
    "first.dat",
    "second.dat",
  ]);
  assert.deepEqual(sequence.netChanges.executableOnly, []);
  assert.deepEqual(sequence.netChanges.executableChanged, []);

  const reopened = await runRenamedFileRetry({
    requests: [
      {
        ...identity(first),
        files: [
          "empty.dat",
          "second.dat",
          "first.dat",
          "temporary.dat",
          "absent.dat",
        ],
      },
      {
        ...identity(middle),
        files: [
          "empty.dat",
          "temporary.dat",
          "second.dat",
          "first.dat",
          "absent.dat",
        ],
      },
      {
        ...identity(last),
        files: [
          "empty.dat",
          "first.dat",
          "second.dat",
          "temporary.dat",
          "absent.dat",
        ],
      },
    ],
    cacheRoot,
    readSnapshot: async () => {
      assert.fail("cached replay must not call the snapshot reader");
    },
  });
  for (const [requestIndex, paths] of [
    ["empty.dat", "second.dat", "first.dat", "temporary.dat", "absent.dat"],
    ["empty.dat", "temporary.dat", "second.dat", "first.dat", "absent.dat"],
    ["empty.dat", "first.dat", "second.dat", "temporary.dat", "absent.dat"],
  ].entries()) {
    for (const [fileIndex, path] of paths.entries()) {
      assert.equal(
        reopened.results.find(
          (result) =>
            result.requestIndex === requestIndex &&
            result.fileIndex === fileIndex,
        ).path,
        path,
      );
      assert.equal(
        resultAt(reopened.results, requestIndex, path).status,
        path === "absent.dat" ||
          (path === "first.dat" && requestIndex === 1) ||
          (path === "temporary.dat" && requestIndex !== 1)
          ? "missing-file"
          : "read",
      );
    }
  }
  assert.deepEqual(
    Buffer.from(resultAt(reopened.results, 2, "first.dat").bytes),
    bytesB,
  );
  assert.deepEqual(
    Buffer.from(resultAt(reopened.results, 2, "second.dat").bytes),
    bytesA,
  );
  assert.equal(resultAt(reopened.results, 1, "empty.dat").bytes.length, 0);
});
