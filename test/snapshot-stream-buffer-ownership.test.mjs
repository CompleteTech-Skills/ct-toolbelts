import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  packet,
  readBoundedBody,
} from "../packages/connectors/src/git-protocol.ts";
import {
  GitHubSnapshotError,
  createGitHubSnapshotReader,
} from "../packages/connectors/src/github-snapshot.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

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
    sideband(2, Buffer.from("Counting objects: 1\n")),
    sideband(1, pack),
    Buffer.from("0000"),
  ]);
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

function independentStreamResponse(bytes, chunkSizes) {
  const chunks = [];
  let offset = 0;
  let i = 0;
  while (offset < bytes.length) {
    const size = chunkSizes[i % chunkSizes.length];
    chunks.push(new Uint8Array(bytes.subarray(offset, offset + size)));
    offset += size;
    i++;
  }
  let index = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected binary stream, not JSON");
    },
    arrayBuffer: async () => {
      throw new Error("expected reader stream, not arrayBuffer");
    },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true };
            return { done: false, value: chunks[index++] };
          },
          async cancel() {},
        };
      },
    },
  };
}

/**
 * Returns a response whose stream reuses a single backing ArrayBuffer across
 * every read, serving overlapping nonzero-offset views with sentinel padding
 * and a short final read. Each read overwrites the entire backing buffer with
 * a fresh poison byte before writing the new chunk, so any reader that retains
 * a view instead of copying its visible range will see corrupted earlier data.
 */
function reusedBufferStreamResponse(
  bytes,
  chunkSizes,
  { asBuffer = false, onCancel = () => {} } = {},
) {
  const maxChunk = Math.max(1, ...chunkSizes);
  // Wide enough for overlapping nonzero offsets plus sentinel bytes on both sides.
  const backing = new ArrayBuffer(maxChunk + 17);
  const backingView = new Uint8Array(backing);
  const offsets = [5, 3, 7, 4, 6];
  let cursor = 0;
  let step = 0;
  let cancelled = false;
  let poison = 0xa1;

  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected binary stream, not JSON");
    },
    arrayBuffer: async () => {
      throw new Error("expected reader stream, not arrayBuffer");
    },
    body: {
      getReader() {
        return {
          async read() {
            if (cancelled || cursor >= bytes.length) {
              // Overwrite the reused buffer on completion too.
              backingView.fill(0xfe);
              return { done: true };
            }
            const remaining = bytes.length - cursor;
            const requested = chunkSizes[step % chunkSizes.length];
            const size = Math.min(requested, remaining);
            const byteOffset = offsets[step % offsets.length];
            // Clobber the previous chunk's range and surrounding sentinel bytes.
            backingView.fill(poison);
            poison = (poison + 17) & 0xff;
            backingView.set(bytes.subarray(cursor, cursor + size), byteOffset);
            cursor += size;
            step++;
            const view = asBuffer
              ? Buffer.from(backing, byteOffset, size)
              : new Uint8Array(backing, byteOffset, size);
            return { done: false, value: view };
          },
          async cancel() {
            cancelled = true;
            backingView.fill(0xdd);
            onCancel();
          },
        };
      },
    },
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

function buildFixture(folder, files, { makeStream, overrideRaw } = {}) {
  const folderParts = folder.split("/");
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
    rawBlobs.set(`${folder}/${file.path}`, file.bytes);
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
        const entry = {
          path: item.name,
          mode: item.data.mode,
          type: "blob",
          sha,
          size: item.data.bytes.length,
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
    `tree ${rootSha}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nstream ownership fixture\n`,
  );
  const commit = sha1Object("commit", commitBytes);
  const packWire = wirePack(commitBytes);

  const recorded = {
    git: [],
    api: [],
    raw: [],
    infoRefs: 0,
    other: [],
  };

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    assert.equal(init.headers.authorization, undefined);

    if (parsed.pathname.includes("/info/refs")) {
      recorded.infoRefs++;
      return jsonResponse({}, 404);
    }

    if (parsed.host === "github.com") {
      recorded.git.push({ url, method: init.method, headers: init.headers });
      if (parsed.pathname.endsWith("/git-upload-pack")) {
        return makeStream("git", packWire);
      }
      return jsonResponse({}, 404);
    }

    if (parsed.host === "api.github.com") {
      const recursive = parsed.searchParams.get("recursive") === "1";
      recorded.api.push({ url, method: init.method, recursive });
      const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
      if (!match) return jsonResponse({}, 404);
      const id = match[1];
      const entries = treesBySha.get(id);
      if (!entries) return jsonResponse({}, 404);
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
      const bytes = rawBlobs.get(rel);
      if (overrideRaw) {
        const custom = overrideRaw(rel, bytes, recorded.raw.length);
        if (custom !== undefined) return custom;
      }
      if (bytes === undefined) return jsonResponse({}, 404);
      return makeStream(rel, bytes);
    }

    recorded.other.push({ url, method: init.method });
    return jsonResponse({}, 404);
  };

  return { commit, recorded, fetch };
}

function makeTwelveFiles() {
  const repeated = Buffer.from(
    "repeated blob payload shared across paths and modes\n",
  );
  return [
    {
      path: "SKILL.md",
      bytes: Buffer.from(
        "# Sample Skill\n\nInstructions for synthetic stream ownership verification.\n",
      ),
      mode: "100644",
    },
    { path: "shared-a.txt", bytes: repeated, mode: "100644" },
    { path: "shared-b.sh", bytes: repeated, mode: "100755" },
    {
      path: "file-04.txt",
      bytes: Buffer.from("content for file four\n"),
      mode: "100644",
    },
    {
      path: "file-05.txt",
      bytes: Buffer.from("content for file five\n"),
      mode: "100644",
    },
    {
      path: "file-06.txt",
      bytes: Buffer.from("content for file six\n"),
      mode: "100644",
    },
    {
      path: "docs/guide.md",
      bytes: Buffer.from("nested documentation guide with multiple chunks\n"),
      mode: "100644",
    },
    { path: "docs/shared-c.txt", bytes: repeated, mode: "100644" },
    {
      path: "docs/notes.txt",
      bytes: Buffer.from("notes inside docs folder\n"),
      mode: "100644",
    },
    {
      path: "scripts/run.sh",
      bytes: Buffer.from("#!/bin/sh\necho running synthetic check\n"),
      mode: "100755",
    },
    {
      path: "scripts/helper.sh",
      bytes: Buffer.from("#!/bin/sh\necho helper output\n"),
      mode: "100755",
    },
    {
      path: "scripts/data.txt",
      bytes: Buffer.from("trailing data payload for short final read\n"),
      mode: "100644",
    },
  ];
}

test("readBoundedBody copies overlapping nonzero-offset reused views and preserves byte limit", async () => {
  const payload = Buffer.from(
    "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!",
  );
  const chunkSizes = [11, 7, 13, 5];

  const independent = await readBoundedBody(
    independentStreamResponse(payload, chunkSizes),
    payload.length,
  );
  const fromUint8 = await readBoundedBody(
    reusedBufferStreamResponse(payload, chunkSizes, { asBuffer: false }),
    payload.length,
  );
  const fromBuffer = await readBoundedBody(
    reusedBufferStreamResponse(payload, chunkSizes, { asBuffer: true }),
    payload.length,
  );

  assert.deepEqual(Buffer.from(independent), payload);
  assert.deepEqual(Buffer.from(fromUint8), payload);
  assert.deepEqual(Buffer.from(fromBuffer), payload);

  // Over-limit stream cancels reader and throws too-large.
  let cancelled = false;
  await assert.rejects(
    readBoundedBody(
      reusedBufferStreamResponse(payload, chunkSizes, {
        onCancel: () => {
          cancelled = true;
        },
      }),
      payload.length - 1,
    ),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "too-large",
  );
  assert.equal(cancelled, true);
});

test("twelve-file two-segment snapshot retains bytes across reused buffers, uses at most 3 tree API calls, and reopens offline", async (t) => {
  const files = makeTwelveFiles();
  assert.equal(files.length, 12);
  const gitChunks = [19, 13, 17, 11];
  const blobChunks = [9, 7, 11, 5];

  const baselineFixture = buildFixture(FOLDER, files, {
    makeStream: (label, bytes) =>
      independentStreamResponse(
        bytes,
        label === "git" ? gitChunks : blobChunks,
      ),
  });
  const reusedFixture = buildFixture(FOLDER, files, {
    makeStream: (label, bytes) =>
      reusedBufferStreamResponse(
        bytes,
        label === "git" ? gitChunks : blobChunks,
        { asBuffer: label !== "git" && label.endsWith(".sh") },
      ),
  });

  const baseline = await createGitHubSnapshotReader({
    fetch: baselineFixture.fetch,
  })({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: baselineFixture.commit,
  });

  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "ct-stream-ownership-")),
  );
  t.after(async () => {
    await rm(tempBase, { recursive: true, force: true });
  });

  const snapshotReader = createGitHubSnapshotReader({
    fetch: reusedFixture.fetch,
  });
  const cached = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: reusedFixture.commit,
    cacheRoot: tempBase,
    readSnapshot: snapshotReader,
  });

  assert.equal(reusedFixture.recorded.infoRefs, 0);
  assert.equal(reusedFixture.recorded.other.length, 0);
  assert.equal(reusedFixture.recorded.git.length, 1);
  assert.equal(
    reusedFixture.recorded.git[0].headers["Git-Protocol"],
    "version=2",
  );
  assert.ok(
    reusedFixture.recorded.api.length <= 3,
    `expected at most 3 tree API calls, got ${reusedFixture.recorded.api.length}`,
  );
  assert.deepEqual(
    reusedFixture.recorded.api.map((r) => r.recursive),
    [false, false, true],
  );
  // 12 files, 1 blob repeated across 3 paths => 10 unique raw blob reads.
  assert.equal(reusedFixture.recorded.raw.length, 10);

  // Compare snapshot directly against independent-buffer baseline.
  const reusedSnapshot = await snapshotReader({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: reusedFixture.commit,
  });
  assert.deepEqual(reusedSnapshot, baseline);
  assert.equal(reusedSnapshot.entries.length, 12);

  // Verify every materialized file on disk has exact expected contents.
  assert.equal(cached.files.length, 12);
  for (const file of files) {
    const diskBytes = await readFile(join(cached.path, file.path));
    assert.deepEqual(
      diskBytes,
      file.bytes,
      `content mismatch for ${file.path}`,
    );
  }

  // Offline reopen must perform zero snapshot/network reads.
  let offlineReads = 0;
  const reopened = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: reusedFixture.commit,
    cacheRoot: tempBase,
    readSnapshot: async () => {
      offlineReads++;
      throw new Error("unexpected network read on offline reopen");
    },
  });
  assert.equal(offlineReads, 0);
  assert.equal(reopened.path, cached.path);
  assert.deepEqual([...reopened.files].sort(), [...cached.files].sort());
});

test("blob stream over limit cancels and retries cleanly with reused buffers", async () => {
  const files = makeTwelveFiles();
  const totalBytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  let cancelled = false;
  let shouldOverrun = true;

  const fixture = buildFixture(FOLDER, files, {
    makeStream: (label, bytes) =>
      reusedBufferStreamResponse(bytes, label === "git" ? [17, 13] : [9, 7]),
    overrideRaw: (rel, bytes, attempt) => {
      if (shouldOverrun && attempt === 1) {
        return reusedBufferStreamResponse(
          Buffer.alloc(bytes.length + 12, 0x42),
          [8, 6],
          {
            onCancel: () => {
              cancelled = true;
            },
          },
        );
      }
      return undefined;
    },
  });

  const reader = createGitHubSnapshotReader({
    fetch: fixture.fetch,
    maxBytes: totalBytes,
  });

  await assert.rejects(
    reader({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError &&
      error.kind === "bad-response" &&
      /size does not match listing/.test(error.message),
  );
  assert.equal(cancelled, true);

  shouldOverrun = false;
  const recovered = await reader({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
  });
  assert.equal(recovered.complete, true);
  assert.equal(recovered.entries.length, 12);
});

test("small repository control downloads cleanly with reused overlapping views", async () => {
  const smallFiles = [
    {
      path: "SKILL.md",
      bytes: Buffer.from("small repo skill\n"),
      mode: "100644",
    },
    {
      path: "README.txt",
      bytes: Buffer.from("short\n"),
      mode: "100644",
    },
  ];
  const baselineFixture = buildFixture("mini", smallFiles, {
    makeStream: (label, bytes) =>
      independentStreamResponse(bytes, label === "git" ? [15, 9] : [4, 3]),
  });
  const reusedFixture = buildFixture("mini", smallFiles, {
    makeStream: (label, bytes) =>
      reusedBufferStreamResponse(bytes, label === "git" ? [15, 9] : [4, 3]),
  });

  const baseline = await createGitHubSnapshotReader({
    fetch: baselineFixture.fetch,
  })({
    repository: "example-org/small-repo",
    folder: "mini",
    commit: baselineFixture.commit,
  });
  const reused = await createGitHubSnapshotReader({
    fetch: reusedFixture.fetch,
  })({
    repository: "example-org/small-repo",
    folder: "mini",
    commit: reusedFixture.commit,
  });

  assert.deepEqual(reused, baseline);
  assert.equal(reusedFixture.recorded.infoRefs, 0);
  assert.equal(
    reusedFixture.recorded.git[0].headers["Git-Protocol"],
    "version=2",
  );
  assert.equal(reusedFixture.recorded.api.length, 2);
  assert.equal(reusedFixture.recorded.raw.length, 2);
});
