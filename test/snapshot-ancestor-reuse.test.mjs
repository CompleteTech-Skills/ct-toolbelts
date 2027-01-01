import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";
const sha = (type, bytes) =>
  createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
const treeBody = (entries) =>
  Buffer.concat(
    entries.flatMap((e) => [
      Buffer.from(`${e.mode === "040000" ? "40000" : e.mode} ${e.path}\0`),
      Buffer.from(e.sha, "hex"),
    ]),
  );

function pack(commitBytes) {
  let size = commitBytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const header = [first | (size ? 128 : 0)];
  while (size) {
    let byte = size & 127;
    size >>>= 7;
    if (size) byte |= 128;
    header.push(byte);
  }
  const body = Buffer.alloc(12);
  body.write("PACK");
  body.writeUInt32BE(2, 4);
  body.writeUInt32BE(1, 8);
  const packed = Buffer.concat([
    body,
    Buffer.from(header),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  const sideband = Buffer.concat([Buffer.from([1]), packed]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    packet(sideband),
    Buffer.from("0000"),
  ]);
}

const response = (bytes, jsonValue) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => jsonValue,
  body: new ReadableStream({
    start(c) {
      if (bytes?.length) c.enqueue(bytes);
      c.close();
    },
  }),
  arrayBuffer: async () =>
    bytes?.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) ?? new ArrayBuffer(0),
});

function fixture(repository = "owner/repo") {
  const trees = new Map();
  const blobs = new Map();
  const skillEntries = [];
  for (const skill of ["alpha", "beta"]) {
    const files = [];
    for (let i = 0; i < 12; i++) {
      const path = `file-${i}.txt`;
      const bytes = Buffer.from(`${skill}:${i}\n`);
      const id = sha("blob", bytes);
      blobs.set(`skills/${skill}/${path}`, bytes);
      files.push({
        path,
        mode: "100644",
        type: "blob",
        sha: id,
        size: bytes.length,
      });
    }
    const id = sha("tree", treeBody(files));
    trees.set(id, files);
    skillEntries.push({ path: skill, mode: "040000", type: "tree", sha: id });
  }
  const skillsId = sha("tree", treeBody(skillEntries));
  trees.set(skillsId, skillEntries);
  const rootEntries = [
    { path: "skills", mode: "040000", type: "tree", sha: skillsId },
  ];
  const rootId = sha("tree", treeBody(rootEntries));
  trees.set(rootId, rootEntries);
  const commitBytes = Buffer.from(
    `tree ${rootId}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nfixture\n`,
  );
  const commit = sha("commit", commitBytes);
  const counts = { git: 0, tree: 0, recursive: 0, raw: 0 };
  let failTree = null;
  const fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.host === "github.com") {
      counts.git++;
      return response(pack(commitBytes));
    }
    if (parsed.host === "raw.githubusercontent.com") {
      counts.raw++;
      const key = decodeURIComponent(
        parsed.pathname.split(`/${commit}/`)[1] ?? "",
      );
      const bytes = blobs.get(key);
      return bytes
        ? response(bytes)
        : { ...response(Buffer.alloc(0)), ok: false, status: 404 };
    }
    const id = parsed.pathname.split("/").at(-1);
    const recursive = parsed.searchParams.has("recursive");
    counts.tree++;
    if (recursive) counts.recursive++;
    if (id === failTree) {
      failTree = null;
      return { ...response(Buffer.alloc(0)), ok: false, status: 500 };
    }
    const entries = trees.get(id);
    return entries
      ? response(null, { sha: id, truncated: false, tree: entries })
      : { ...response(null, {}), ok: false, status: 404 };
  };
  return {
    repository,
    commit,
    fetch,
    counts,
    trees,
    blobs,
    rootId,
    skillsId,
    failNext() {
      failTree = rootId;
    },
  };
}

const identity = (f, name) => ({
  repository: f.repository,
  folder: `skills/${name}`,
  commit: f.commit,
});

test("reuses verified ancestors locally while preserving snapshot evidence", async () => {
  const f = fixture();
  const reader = createGitHubSnapshotReader({ fetch: f.fetch });
  const first = await reader(identity(f, "alpha"));
  assert.deepEqual(f.counts, { git: 1, tree: 3, recursive: 1, raw: 12 });
  const second = await reader(identity(f, "beta"));
  assert.deepEqual(f.counts, { git: 2, tree: 4, recursive: 2, raw: 24 });
  assert.equal(second.entries.length, 12);
  assert.equal(Object.keys(second.git.trees).length, 3);
  for (const snapshot of [first, second]) {
    assert.deepEqual(
      snapshot.entries.map((entry) => entry.path).sort(),
      Array.from({ length: 12 }, (_, i) => `file-${i}.txt`).sort(),
    );
    for (const [id, encoded] of Object.entries(snapshot.git.trees)) {
      const bytes = Buffer.from(encoded, "base64");
      assert.equal(sha("tree", bytes), id);
    }
  }
  assert.equal(
    Buffer.from(second.git.trees[f.rootId], "base64").length,
    treeBody(f.trees.get(f.rootId)).length,
  );
  const freshFixture = fixture();
  const fresh = await createGitHubSnapshotReader({ fetch: freshFixture.fetch })(
    identity(freshFixture, "beta"),
  );
  assert.deepEqual(second.entries, fresh.entries);
  assert.deepEqual(second.git, fresh.git);
});

test("does not retain a failed ancestor response and retries it", async () => {
  const f = fixture();
  const reader = createGitHubSnapshotReader({ fetch: f.fetch });
  f.failNext();
  await assert.rejects(reader(identity(f, "alpha")), { kind: "bad-response" });
  const snapshot = await reader(identity(f, "alpha"));
  assert.equal(snapshot.entries.length, 12);
  assert.equal(f.counts.tree, 4);
});

test("keeps ancestor entries isolated by repository and evicts old records", async () => {
  const fixtures = Array.from({ length: 65 }, (_, i) =>
    fixture(`owner/repo-${i}`),
  );
  const byHost = new Map(
    fixtures.map((f) => [`api.github.com:${f.repository.split("/")[1]}`, f]),
  );
  const reader = createGitHubSnapshotReader({
    fetch: async (url, init) => {
      const parsed = new URL(url);
      const segments = parsed.pathname.split("/");
      const repo = (
        parsed.host === "api.github.com" ? segments[3] : segments[2]
      )?.replace(/\.git$/, "");
      const f = fixtures.find((candidate) =>
        candidate.repository.endsWith(`/${repo}`),
      );
      assert.ok(f, `unexpected request ${url}`);
      return f.fetch(url, init);
    },
  });
  const [a, b] = fixtures;
  await reader(identity(a, "alpha"));
  await reader(identity(b, "alpha"));
  assert.equal(a.counts.tree, 3);
  assert.equal(b.counts.tree, 3);
  for (const f of fixtures.slice(2)) await reader(identity(f, "alpha"));
  // Repeated reads also prove callers cannot mutate the reader's saved evidence.
  const first = await reader(identity(a, "beta"));
  first.git.trees[a.rootId] = "corrupted";
  const again = await reader(identity(a, "alpha"));
  assert.notEqual(again.git.trees[a.rootId], "corrupted");
  assert.equal(a.counts.tree, 7, "the oldest ancestor records were evicted");
});
