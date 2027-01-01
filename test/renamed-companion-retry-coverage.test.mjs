import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";

const repository = "example-org/renamed-companions";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function snapshot(folder, message, files) {
  const root = new Map();
  for (const [path, value] of Object.entries(files)) {
    let directory = root;
    const parts = `${folder}/${path}`.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => {
        const leftDirectory = directory.get(left) instanceof Map;
        const rightDirectory = directory.get(right) instanceof Map;
        return Buffer.compare(
          Buffer.from(`${left}${leftDirectory ? "/" : ""}`),
          Buffer.from(`${right}${rightDirectory ? "/" : ""}`),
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

function slotSummary(results) {
  return results.map(({ requestIndex, fileIndex, path, status }) => ({
    requestIndex,
    fileIndex,
    path,
    status,
  }));
}

test("retries exchanged companions and checks every request slot from offline coverage", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "renamed-companion-coverage-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const folder = "skills/paired";
  const olderAlpha = Buffer.from("older alpha exact bytes\n");
  const newerBeta = Buffer.from("newer beta exact bytes\n");
  const empty = Buffer.alloc(0);
  const older = snapshot(folder, "older revision", {
    "SKILL.md": Buffer.from("# Paired\n"),
    "alpha.md": olderAlpha,
    "empty.bin": empty,
  });
  const newer = snapshot(folder, "newer revision exchanges companion names", {
    "SKILL.md": Buffer.from("# Paired newer\n"),
    "beta.md": newerBeta,
    "empty.bin": empty,
  });
  const snapshots = new Map([older, newer].map((item) => [item.commit, item]));
  const unavailableCommit = "f".repeat(40);
  let newerAvailable = false;
  const readerCalls = [];
  const readSnapshot = async (identity) => {
    readerCalls.push(`${identity.commit}:${identity.folder}`);
    if (identity.commit === newer.commit && !newerAvailable)
      throw new Error("newer exact commit is temporarily unavailable");
    const found = snapshots.get(identity.commit);
    if (!found) throw new Error("exact commit is unavailable");
    return found;
  };

  const requests = [
    {
      repository,
      folder,
      commit: older.commit,
      files: ["alpha.md", "beta.md", "empty.bin"],
    },
    {
      repository,
      folder,
      commit: newer.commit,
      files: ["beta.md", "alpha.md", "empty.bin", "gone.md"],
    },
    {
      repository,
      folder,
      commit: newer.commit,
      files: ["alpha.md", "beta.md"],
    },
    {
      repository,
      folder,
      commit: unavailableCommit,
      files: ["alpha.md"],
    },
  ];

  const run = await runRenamedFileRetry({ requests, cacheRoot, readSnapshot });
  assert.deepEqual(
    [...readerCalls].sort(),
    [older.commit, newer.commit, newer.commit, unavailableCommit]
      .map((commit) => `${commit}:${folder}`)
      .sort(),
  );
  assert.deepEqual(
    slotSummary(run.results),
    [
      [0, 0, "alpha.md", "read"],
      [0, 1, "beta.md", "missing-file"],
      [0, 2, "empty.bin", "read"],
      [1, 0, "beta.md", "missing-pin"],
      [1, 1, "alpha.md", "missing-pin"],
      [1, 2, "empty.bin", "missing-pin"],
      [1, 3, "gone.md", "missing-pin"],
      [2, 0, "alpha.md", "missing-pin"],
      [2, 1, "beta.md", "missing-pin"],
      [3, 0, "alpha.md", "missing-pin"],
    ].map(([requestIndex, fileIndex, path, status]) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
  );
  assert.deepEqual(Buffer.from(run.results[0].bytes), olderAlpha);
  assert.deepEqual(Buffer.from(run.results[2].bytes), empty);
  const stableOlderBytes = run.results[0].bytes;
  const stableEmptyBytes = run.results[2].bytes;

  newerAvailable = true;
  readerCalls.length = 0;
  const afterFirstRetry = await run.retryFailedPins([1]);
  assert.deepEqual(readerCalls, [`${newer.commit}:${folder}`]);
  assert.deepEqual(
    slotSummary(afterFirstRetry).slice(3, 10),
    [
      [1, 0, "beta.md", "read"],
      [1, 1, "alpha.md", "missing-file"],
      [1, 2, "empty.bin", "read"],
      [1, 3, "gone.md", "missing-file"],
      [2, 0, "alpha.md", "missing-pin"],
      [2, 1, "beta.md", "missing-pin"],
      [3, 0, "alpha.md", "missing-pin"],
    ].map(([requestIndex, fileIndex, path, status]) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
  );
  assert.deepEqual(Buffer.from(afterFirstRetry[3].bytes), newerBeta);
  assert.equal(afterFirstRetry[5].bytes.byteLength, 0);
  assert.strictEqual(afterFirstRetry[0].bytes, stableOlderBytes);
  assert.strictEqual(afterFirstRetry[2].bytes, stableEmptyBytes);

  const coverageRequests = requests.map(
    ({ repository, folder, commit, files }) => ({
      repository,
      folder,
      commit,
      supportingFiles: files,
    }),
  );
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.deepEqual(
    coverage.map(({ status, entry, supportingFiles }) => ({
      status,
      entry,
      supportingFiles: supportingFiles.map(({ path, status: fileStatus }) => ({
        path,
        status: fileStatus,
      })),
    })),
    [
      {
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { path: "alpha.md", status: "present" },
          { path: "beta.md", status: "missing" },
          { path: "empty.bin", status: "present" },
        ],
      },
      {
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { path: "beta.md", status: "present" },
          { path: "alpha.md", status: "missing" },
          { path: "empty.bin", status: "present" },
          { path: "gone.md", status: "missing" },
        ],
      },
      {
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { path: "alpha.md", status: "missing" },
          { path: "beta.md", status: "present" },
        ],
      },
      {
        status: "missing-pin",
        entry: "unavailable",
        supportingFiles: [{ path: "alpha.md", status: "unavailable" }],
      },
    ],
  );
  assert.deepEqual(readerCalls, [`${newer.commit}:${folder}`]);

  const earlierResults = afterFirstRetry.map((result) => ({
    ...result,
    bytes: result.bytes && new Uint8Array(result.bytes),
  }));
  readerCalls.length = 0;
  const afterSecondRetry = await run.retryFailedPins([2]);
  assert.deepEqual(
    readerCalls,
    [],
    "the selected retry reuses the exact cached commit",
  );
  assert.deepEqual(slotSummary(afterSecondRetry).slice(7), [
    { requestIndex: 2, fileIndex: 0, path: "alpha.md", status: "missing-file" },
    { requestIndex: 2, fileIndex: 1, path: "beta.md", status: "read" },
    { requestIndex: 3, fileIndex: 0, path: "alpha.md", status: "missing-pin" },
  ]);
  assert.deepEqual(Buffer.from(afterSecondRetry[8].bytes), newerBeta);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 9]) {
    assert.deepEqual(
      { ...afterSecondRetry[index], bytes: undefined },
      { ...earlierResults[index], bytes: undefined },
    );
    if (earlierResults[index].bytes)
      assert.deepEqual(
        Buffer.from(afterSecondRetry[index].bytes),
        Buffer.from(earlierResults[index].bytes),
      );
  }

  const refreshedCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.deepEqual(
    refreshedCoverage.map(({ status }) => status),
    [
      "missing-companions",
      "missing-companions",
      "missing-companions",
      "missing-pin",
    ],
  );
  assert.deepEqual(readerCalls, []);
});
