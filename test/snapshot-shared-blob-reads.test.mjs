import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  GitHubSnapshotError,
  createGitHubSnapshotReader,
} from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const REPOSITORY = "example-org/sample-skills";
const FOLDER = "skills/sample-skill";
const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";

function sha1Object(type, body) {
  return createHash("sha1")
    .update(`${type} ${body.length}\0`)
    .update(body)
    .digest("hex");
}

function sideband(channel, payload) {
  const body = Buffer.concat([Buffer.from([channel]), payload]);
  const length = (body.length + 4).toString(16).padStart(4, "0");
  return Buffer.concat([Buffer.from(length, "ascii"), body]);
}

function wirePack(commitBytes) {
  let size = commitBytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const header = [];
  if (size) first |= 0x80;
  header.push(first);
  while (size) {
    let byte = size & 127;
    size >>>= 7;
    if (size) byte |= 128;
    header.push(byte);
  }
  const packHeader = Buffer.alloc(12);
  packHeader.write("PACK");
  packHeader.writeUInt32BE(2, 4);
  packHeader.writeUInt32BE(1, 8);
  const pack = Buffer.concat([
    packHeader,
    Buffer.from(header),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(1, pack),
    Buffer.from("0000"),
  ]);
}

function rawResponse(bytes, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected raw body, not JSON");
    },
    body: new ReadableStream({
      start(controller) {
        if (bytes.length > 0) controller.enqueue(bytes);
        controller.close();
      },
    }),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function jsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => value,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function serializeTree(entries) {
  return Buffer.concat(
    entries.flatMap((entry) => [
      Buffer.from(
        `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.path}\0`,
      ),
      Buffer.from(entry.sha, "hex"),
    ]),
  );
}

function buildFixture(files, { overrideRaw = null, overrideSize = null } = {}) {
  const folderParts = FOLDER.split("/");
  const rootDir = { dirs: new Map(), blobs: new Map() };
  const rawBlobs = new Map();

  for (const file of files) {
    const parts = file.path.split("/");
    let node = rootDir;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i];
      if (!node.dirs.has(segment)) {
        node.dirs.set(segment, { dirs: new Map(), blobs: new Map() });
      }
      node = node.dirs.get(segment);
    }
    node.blobs.set(parts.at(-1), {
      bytes: file.bytes,
      mode: file.mode ?? "100644",
    });
    rawBlobs.set(`${FOLDER}/${file.path}`, file.bytes);
  }

  const treesBySha = new Map();
  const recursiveEntries = [];

  function materialize(node, prefix) {
    const rawEntries = [
      ...[...node.dirs.entries()].map(([name, child]) => ({
        name,
        kind: "dir",
        child,
      })),
      ...[...node.blobs.entries()].map(([name, data]) => ({
        name,
        kind: "blob",
        data,
      })),
    ].sort((a, b) => {
      const aKey = a.kind === "dir" ? `${a.name}/` : a.name;
      const bKey = b.kind === "dir" ? `${b.name}/` : b.name;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });

    const entries = [];
    for (const item of rawEntries) {
      const relPath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.kind === "dir") {
        const sha = materialize(item.child, relPath);
        const entry = { path: item.name, mode: "040000", type: "tree", sha };
        entries.push(entry);
        recursiveEntries.push({ ...entry, path: relPath });
      } else {
        const sha = sha1Object("blob", item.data.bytes);
        const listedSize = overrideSize
          ? overrideSize(relPath, item.data.bytes.length)
          : item.data.bytes.length;
        const entry = {
          path: item.name,
          mode: item.data.mode,
          type: "blob",
          sha,
          size: listedSize,
        };
        entries.push(entry);
        recursiveEntries.push({ ...entry, path: relPath });
      }
    }

    const sha = sha1Object("tree", serializeTree(entries));
    treesBySha.set(sha, entries);
    return sha;
  }

  const folderSha = materialize(rootDir, "");
  recursiveEntries.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );

  let currentSha = folderSha;
  for (let i = folderParts.length - 1; i >= 0; i--) {
    const segment = folderParts[i];
    const entries = [
      { path: segment, mode: "040000", type: "tree", sha: currentSha },
    ];
    const sha = sha1Object("tree", serializeTree(entries));
    treesBySha.set(sha, entries);
    currentSha = sha;
  }
  const rootSha = currentSha;

  const commitBytes = Buffer.from(
    `tree ${rootSha}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nfixture\n`,
  );
  const commit = sha1Object("commit", commitBytes);

  const recorded = {
    api: [],
    git: [],
    raw: [],
    other: [],
  };

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    assert.equal(init.headers.authorization, undefined);

    if (parsed.host === "github.com") {
      recorded.git.push({ url, method: init.method, headers: init.headers });
      if (parsed.pathname.endsWith("/git-upload-pack")) {
        return rawResponse(wirePack(commitBytes));
      }
      return rawResponse(Buffer.alloc(0), 404);
    }

    if (parsed.host === "api.github.com") {
      const recursive = parsed.searchParams.get("recursive") === "1";
      recorded.api.push({ url, method: init.method, recursive });
      const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
      if (!match) return rawResponse(Buffer.alloc(0), 404);
      const id = match[1];
      const entries = treesBySha.get(id);
      if (!entries) return rawResponse(Buffer.alloc(0), 404);
      const tree = recursive && id === folderSha ? recursiveEntries : entries;
      return jsonResponse({ sha: id, truncated: false, tree });
    }

    if (parsed.host === "raw.githubusercontent.com") {
      const rel = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      recorded.raw.push({ url, method: init.method, path: rel });
      if (overrideRaw) {
        const custom = await overrideRaw(
          rel,
          rawBlobs.get(rel),
          recorded.raw.length,
        );
        if (custom !== undefined) return custom;
      }
      const bytes = rawBlobs.get(rel);
      if (bytes === undefined) return rawResponse(Buffer.alloc(0), 404);
      return rawResponse(bytes);
    }

    recorded.other.push({ url, method: init.method });
    return rawResponse(Buffer.alloc(0), 404);
  };

  return {
    commit,
    recorded,
    fetch,
  };
}

function makeTwelveSharedFiles() {
  const empty = Buffer.alloc(0);
  const sharedText = Buffer.from("shared documentation content\n");
  const sharedScript = Buffer.from("#!/bin/sh\necho ok\n");
  const uniqueAlpha = Buffer.from("unique alpha payload\n");
  const uniqueBeta = Buffer.from("unique beta payload\n");

  // 12 files across 3 directories backed by only 5 unique Git blobs:
  // - empty (3 paths)
  // - sharedText (4 paths, mixed modes)
  // - sharedScript (3 paths, mixed modes)
  // - uniqueAlpha (1 path)
  // - uniqueBeta (1 path)
  return [
    { path: "SKILL.md", bytes: sharedText, mode: "100644" },
    { path: "empty.txt", bytes: empty, mode: "100644" },
    { path: "run.sh", bytes: sharedScript, mode: "100755" },
    { path: "docs/copy.md", bytes: sharedText, mode: "100644" },
    { path: "docs/empty-placeholder", bytes: empty, mode: "100644" },
    { path: "docs/alpha.md", bytes: uniqueAlpha, mode: "100644" },
    { path: "scripts/helper.sh", bytes: sharedScript, mode: "100755" },
    { path: "scripts/helper.txt", bytes: sharedScript, mode: "100644" },
    { path: "scripts/empty.marker", bytes: empty, mode: "100644" },
    { path: "nested/deeper/mirror.md", bytes: sharedText, mode: "100644" },
    { path: "nested/deeper/exec-copy", bytes: sharedText, mode: "100755" },
    { path: "nested/deeper/beta.md", bytes: uniqueBeta, mode: "100644" },
  ];
}

function uniqueBlobCount(files) {
  return new Set(files.map((file) => sha1Object("blob", file.bytes))).size;
}

function totalMaterializedBytes(files) {
  return files.reduce((sum, file) => sum + file.bytes.length, 0);
}

function uniqueBlobBytes(files) {
  const seen = new Map();
  for (const file of files) {
    seen.set(sha1Object("blob", file.bytes), file.bytes.length);
  }
  let total = 0;
  for (const length of seen.values()) total += length;
  return total;
}

test("reuses verified blobs within one request while preserving paths, modes, buffers, and API ceiling", async () => {
  const files = makeTwelveSharedFiles();
  const uniqueCount = uniqueBlobCount(files);
  assert.equal(files.length, 12);
  assert.equal(uniqueCount, 5);

  const fixture = buildFixture(files);
  const reader = createGitHubSnapshotReader({ fetch: fixture.fetch });

  const snapshot = await reader({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
  });

  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.entries.length, 12);
  assert.equal(fixture.recorded.other.length, 0);
  assert.equal(fixture.recorded.git.length, 1);
  assert.ok(!fixture.recorded.git[0].url.includes("/info/refs"));
  assert.equal(fixture.recorded.api.length, 3);
  assert.deepEqual(
    fixture.recorded.api.map((req) => req.recursive),
    [false, false, true],
  );
  assert.equal(fixture.recorded.raw.length, uniqueCount);

  const byPath = new Map(snapshot.entries.map((entry) => [entry.path, entry]));
  assert.deepEqual(
    [...byPath.keys()].sort(),
    files.map((file) => file.path).sort(),
  );

  for (const file of files) {
    const entry = byPath.get(file.path);
    assert.ok(entry, `missing entry for ${file.path}`);
    assert.equal(entry.kind, "file");
    assert.equal(entry.executable, file.mode === "100755");
    assert.deepEqual(Buffer.from(entry.bytes), file.bytes);
  }

  // Mutating one output buffer must not affect any other path sharing the blob.
  const firstText = byPath.get("SKILL.md");
  const secondText = byPath.get("docs/copy.md");
  const thirdText = byPath.get("nested/deeper/mirror.md");
  const execText = byPath.get("nested/deeper/exec-copy");
  assert.equal(firstText.executable, false);
  assert.equal(execText.executable, true);

  firstText.bytes[0] ^= 0xff;
  assert.equal(secondText.bytes[0], "s".charCodeAt(0));
  assert.equal(thirdText.bytes[0], "s".charCodeAt(0));
  assert.equal(execText.bytes[0], "s".charCodeAt(0));

  secondText.bytes[1] ^= 0xff;
  assert.equal(thirdText.bytes[1], "h".charCodeAt(0));
  assert.equal(execText.bytes[1], "h".charCodeAt(0));
});

test("charges file and byte limits for the full materialized folder and checks repeated sizes", async () => {
  const files = makeTwelveSharedFiles();
  const uniqueBytes = uniqueBlobBytes(files);
  const fullBytes = totalMaterializedBytes(files);
  assert.ok(uniqueBytes < fullBytes);

  // maxFiles allows unique blobs (5) but must refuse materialized folder (12).
  const fileLimitFixture = buildFixture(files);
  await assert.rejects(
    createGitHubSnapshotReader({
      fetch: fileLimitFixture.fetch,
      maxFiles: 11,
    })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fileLimitFixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "too-large",
  );
  assert.equal(fileLimitFixture.recorded.api.length, 3);
  assert.equal(fileLimitFixture.recorded.raw.length, 0);

  // maxBytes allows unique blobs but must refuse materialized total.
  const byteLimitFixture = buildFixture(files);
  await assert.rejects(
    createGitHubSnapshotReader({
      fetch: byteLimitFixture.fetch,
      maxBytes: fullBytes - 1,
    })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: byteLimitFixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "too-large",
  );
  assert.equal(byteLimitFixture.recorded.api.length, 3);
  assert.equal(byteLimitFixture.recorded.raw.length, 0);

  // A repeated blob entry whose listed size disagrees with the verified blob fails.
  const mismatchFixture = buildFixture(files, {
    overrideSize: (relPath, actualSize) =>
      relPath === "nested/deeper/mirror.md" ? actualSize + 1 : actualSize,
  });
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: mismatchFixture.fetch })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: mismatchFixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );
});

test("cancels failing stream read and retries cleanly without cross-request caching", async () => {
  const files = makeTwelveSharedFiles();
  const uniqueCount = uniqueBlobCount(files);
  let shouldFail = true;
  let cancelled = false;

  const fixture = buildFixture(files, {
    overrideRaw: (rel, bytes, rawAttempt) => {
      if (shouldFail && rawAttempt === 2) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => {
            throw new Error("expected raw body");
          },
          body: new ReadableStream({
            pull(controller) {
              // Emit more bytes than listed size so the reader rejects and cancels the stream.
              controller.enqueue(Buffer.alloc(bytes.length + 16, 0x41));
            },
            cancel() {
              cancelled = true;
            },
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return undefined;
    },
  });

  const reader = createGitHubSnapshotReader({ fetch: fixture.fetch });

  await assert.rejects(
    reader({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    }),
    (error) => error instanceof GitHubSnapshotError,
  );
  assert.equal(cancelled, true);

  const apiAfterFailure = fixture.recorded.api.length;
  const gitAfterFailure = fixture.recorded.git.length;
  const rawAfterFailure = fixture.recorded.raw.length;
  assert.equal(apiAfterFailure, 3);
  assert.equal(gitAfterFailure, 1);
  assert.equal(rawAfterFailure, 2);

  // Clean retry succeeds and does not reuse anything from the failed request.
  shouldFail = false;
  const retried = await reader({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
  });

  assert.equal(retried.complete, true);
  assert.equal(retried.entries.length, 12);
  assert.equal(fixture.recorded.git.length, gitAfterFailure + 1);
  assert.equal(fixture.recorded.api.length, apiAfterFailure + 3);
  assert.equal(fixture.recorded.raw.length, rawAfterFailure + uniqueCount);

  // A subsequent independent request also reads fresh unique blobs (no cross-request cache).
  const second = await reader({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
  });
  assert.equal(second.complete, true);
  assert.equal(second.entries.length, 12);
  assert.equal(fixture.recorded.git.length, gitAfterFailure + 2);
  assert.equal(fixture.recorded.api.length, apiAfterFailure + 6);
  assert.equal(fixture.recorded.raw.length, rawAfterFailure + uniqueCount * 2);
});
