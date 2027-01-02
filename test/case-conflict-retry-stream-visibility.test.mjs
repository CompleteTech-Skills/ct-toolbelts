import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-case-retry";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function tree(items) {
  const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) =>
    Buffer.compare(
      Buffer.from(`${nameA}${modeA === "40000" ? "/" : ""}`),
      Buffer.from(`${nameB}${modeB === "40000" ? "/" : ""}`),
    ),
  );
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function snapshot({ folder, files, message, timestamp, reverse = false }) {
  const trees = {};
  const recordTree = (items) => {
    const body = tree(items);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const root = new Map();
  for (const { path, bytes } of files) {
    const parts = path.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }
  const writeTree = (directory) =>
    recordTree(
      [...directory].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );
  let rootTree = writeTree(root);
  for (const part of folder.split("/").reverse()) {
    rootTree = recordTree([["40000", part, rootTree]]);
  }
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const entries = files.map(({ path, bytes }) => ({
    path,
    kind: "file",
    bytes,
    executable: false,
  }));
  if (reverse) entries.reverse();
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function identityOf(value) {
  return {
    repository: value.repository,
    folder: value.folder,
    commit: value.commit,
  };
}

function streamOptions(cacheRoot, requests, missCalls) {
  return {
    cacheRoot,
    requests,
    readSnapshotOnMiss: async (identity) => {
      missCalls.push({ ...identity });
      throw new Error("controlled offline miss");
    },
  };
}

async function collectStream(options) {
  const rows = [];
  for await (const row of streamOfflineSkillFolderFiles(options, 1))
    rows.push(row);
  return rows;
}

function assertRowIdentity(
  row,
  requestIndex,
  fileIndex,
  identity,
  path,
  status,
) {
  assert.equal(row.requestIndex, requestIndex);
  assert.equal(row.fileIndex, fileIndex);
  assert.deepEqual(row.identity, identity);
  assert.equal(row.path, path);
  assert.equal(row.status, status);
}

test("rejected case-colliding batch pins never become partly readable streams", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "case-retry-stream-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const collisionFiles = [
    { path: "SKILL.md", bytes: Buffer.from("collision skill\n") },
    { path: "Docs/Readme.md", bytes: Buffer.from("upper directory\n") },
    { path: "docs/guide.md", bytes: Buffer.from("lower directory\n") },
  ];
  const rejected = snapshot({
    folder: "skills/colliding",
    files: collisionFiles,
    message: "directory case collision",
    timestamp: 1700001001,
  });
  const reversed = snapshot({
    folder: rejected.folder,
    files: collisionFiles,
    message: "directory case collision",
    timestamp: 1700001001,
    reverse: true,
  });
  assert.equal(rejected.commit, reversed.commit);

  const siblingFiles = [
    { path: "SKILL.md", bytes: Buffer.from("sibling skill\n") },
    { path: "Docs/Readme.md", bytes: Buffer.from("sibling original case\n") },
  ];
  const sibling = snapshot({
    folder: "skills/sibling",
    files: siblingFiles,
    message: "clean sibling pin",
    timestamp: 1700001002,
  });
  const correctedFiles = [
    { path: "SKILL.md", bytes: Buffer.from("corrected skill\n") },
    { path: "Docs/README.md", bytes: Buffer.from("corrected spelling\n") },
  ];
  const corrected = snapshot({
    folder: rejected.folder,
    files: correctedFiles,
    message: "corrected directory casing",
    timestamp: 1700001003,
  });

  const rejectedIdentity = identityOf(rejected);
  const siblingIdentity = identityOf(sibling);
  const correctedIdentity = identityOf(corrected);
  const requests = [rejectedIdentity, siblingIdentity, rejectedIdentity];
  const attempts = [];
  let conflictSnapshot = rejected;
  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot: async (identity) => {
      attempts.push({ ...identity });
      if (identity.folder === rejected.folder) return conflictSnapshot;
      assert.deepEqual(identity, siblingIdentity);
      return sibling;
    },
  });

  assert.deepEqual(
    attempts.map((identity) => identity.folder).sort(),
    [rejected.folder, rejected.folder, sibling.folder].sort(),
  );
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["failed", "cached", "failed"],
  );
  assert.deepEqual(
    batch.outcomes.map(({ identity }) => identity),
    requests,
  );
  for (const position of [0, 2]) {
    assert.match(
      String(batch.outcomes[position].error),
      /Duplicate portable snapshot path/,
    );
  }

  const initialMisses = [];
  const initialRows = await collectStream(
    streamOptions(
      cacheRoot,
      [
        { ...rejectedIdentity, files: ["SKILL.md"] },
        { ...siblingIdentity, files: ["Docs/Readme.md"] },
        { ...rejectedIdentity, files: ["SKILL.md"] },
      ],
      initialMisses,
    ),
  );
  assert.deepEqual(initialMisses, [rejectedIdentity, rejectedIdentity]);
  assert.equal(initialRows.length, 3);
  assertRowIdentity(
    initialRows[0],
    0,
    0,
    rejectedIdentity,
    "SKILL.md",
    "missing-pin",
  );
  assertRowIdentity(
    initialRows[1],
    1,
    0,
    siblingIdentity,
    "Docs/Readme.md",
    "read",
  );
  assert.deepEqual(initialRows[1].bytes, new Uint8Array(siblingFiles[1].bytes));
  assertRowIdentity(
    initialRows[2],
    2,
    0,
    rejectedIdentity,
    "SKILL.md",
    "missing-pin",
  );

  conflictSnapshot = reversed;
  await batch.retry([0, 2]);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["failed", "cached", "failed"],
  );
  assert.deepEqual(attempts.slice(-2), [rejectedIdentity, rejectedIdentity]);
  for (const position of [0, 2]) {
    assert.match(
      String(batch.outcomes[position].error),
      /Duplicate portable snapshot path/,
    );
  }

  const reversedMisses = [];
  const reversedRows = await collectStream(
    streamOptions(
      cacheRoot,
      [
        { ...rejectedIdentity, files: ["Docs/Readme.md"] },
        { ...siblingIdentity, files: ["Docs/Readme.md"] },
        { ...rejectedIdentity, files: ["SKILL.md"] },
      ],
      reversedMisses,
    ),
  );
  assert.deepEqual(reversedMisses, [rejectedIdentity, rejectedIdentity]);
  assert.equal(reversedRows.length, 3);
  assertRowIdentity(
    reversedRows[0],
    0,
    0,
    rejectedIdentity,
    "Docs/Readme.md",
    "missing-pin",
  );
  assertRowIdentity(
    reversedRows[1],
    1,
    0,
    siblingIdentity,
    "Docs/Readme.md",
    "read",
  );
  assert.deepEqual(
    reversedRows[1].bytes,
    new Uint8Array(siblingFiles[1].bytes),
  );
  assertRowIdentity(
    reversedRows[2],
    2,
    0,
    rejectedIdentity,
    "SKILL.md",
    "missing-pin",
  );

  const correctedBatch = await cacheSkillFolderBatch([correctedIdentity], {
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, correctedIdentity);
      return corrected;
    },
  });
  assert.equal(correctedBatch.outcomes[0].status, "cached");
  const finalMisses = [];
  const finalRows = await collectStream(
    streamOptions(
      cacheRoot,
      [
        { ...rejectedIdentity, files: ["SKILL.md"] },
        { ...siblingIdentity, files: ["Docs/Readme.md"] },
        { ...rejectedIdentity, files: ["SKILL.md"] },
        { ...correctedIdentity, files: ["Docs/README.md", "SKILL.md"] },
      ],
      finalMisses,
    ),
  );
  assert.deepEqual(finalMisses, [rejectedIdentity, rejectedIdentity]);
  assert.equal(finalRows.length, 5);
  assertRowIdentity(
    finalRows[0],
    0,
    0,
    rejectedIdentity,
    "SKILL.md",
    "missing-pin",
  );
  assertRowIdentity(
    finalRows[1],
    1,
    0,
    siblingIdentity,
    "Docs/Readme.md",
    "read",
  );
  assert.deepEqual(finalRows[1].bytes, new Uint8Array(siblingFiles[1].bytes));
  assertRowIdentity(
    finalRows[2],
    2,
    0,
    rejectedIdentity,
    "SKILL.md",
    "missing-pin",
  );
  assertRowIdentity(
    finalRows[3],
    3,
    0,
    correctedIdentity,
    "Docs/README.md",
    "read",
  );
  assert.deepEqual(finalRows[3].bytes, new Uint8Array(correctedFiles[1].bytes));
  assertRowIdentity(finalRows[4], 3, 1, correctedIdentity, "SKILL.md", "read");
  assert.deepEqual(finalRows[4].bytes, new Uint8Array(correctedFiles[0].bytes));

  const correctedFile = finalRows[3];
  assert.equal(correctedFile.path, "Docs/README.md");
  assert.deepEqual(
    await readFile(
      join(correctedBatch.outcomes[0].value.path, "Docs", "README.md"),
    ),
    correctedFiles[1].bytes,
  );
});
