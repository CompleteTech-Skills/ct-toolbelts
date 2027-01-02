import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const REPOSITORY = "example-org/growing-skills";
const FOLDER = "skills/growing-skill";
const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const aName = a.mode === "040000" ? `${a.name}/` : a.name;
    const bName = b.mode === "040000" ? `${b.name}/` : b.name;
    return Buffer.compare(Buffer.from(aName), Buffer.from(bName));
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(
        `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.name}\0`,
      ),
      Buffer.from(entry.sha, "hex"),
    ]),
  );
}

function sideband(channel, bytes) {
  const body = Buffer.concat([Buffer.from([channel]), bytes]);
  return Buffer.concat([
    Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"),
    body,
  ]);
}

function commitPack(commitBytes) {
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

function rawResponse(bytes) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    body: new ReadableStream({
      start(controller) {
        if (bytes.length) controller.enqueue(bytes);
        controller.close();
      },
    }),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function jsonResponse(value) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => value,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function makeRevision(fileCount, timestamp) {
  const files = [{ path: "SKILL.md", bytes: Buffer.from("# Growing skill\n") }];
  for (let index = 1; index < fileCount; index++) {
    const path =
      index < 11
        ? `guides/file-${String(index).padStart(2, "0")}.md`
        : `reference/nested/file-${String(index).padStart(2, "0")}.md`;
    files.push({
      path,
      bytes: Buffer.from(`Synthetic distinct revision payload ${index}\n`),
    });
  }

  const root = { dirs: new Map(), files: new Map() };
  const blobs = new Map();
  for (const file of files) {
    let node = root;
    const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part))
        node.dirs.set(part, { dirs: new Map(), files: new Map() });
      node = node.dirs.get(part);
    }
    node.files.set(parts.at(-1), file.bytes);
    blobs.set(`${FOLDER}/${file.path}`, file.bytes);
  }

  const trees = new Map();
  const recursive = [];
  function materialize(node, prefix = "") {
    const entries = [];
    for (const [name, child] of node.dirs) {
      const sha = materialize(child, prefix ? `${prefix}/${name}` : name);
      entries.push({ name, mode: "040000", type: "tree", sha });
    }
    for (const [name, bytes] of node.files) {
      const sha = objectId("blob", bytes);
      entries.push({
        name,
        mode: "100644",
        type: "blob",
        sha,
        size: bytes.length,
      });
    }
    const sha = objectId("tree", encodeTree(entries));
    trees.set(sha, entries);
    return sha;
  }

  const skillTree = materialize(root);
  function flatten(treeSha, prefix = "") {
    for (const entry of trees.get(treeSha)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      recursive.push({
        path,
        mode: entry.mode,
        type: entry.type,
        sha: entry.sha,
        ...(entry.size === undefined ? {} : { size: entry.size }),
      });
      if (entry.type === "tree") flatten(entry.sha, path);
    }
  }
  flatten(skillTree);
  recursive.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let selected = skillTree;
  for (const segment of [...FOLDER.split("/")].reverse()) {
    const entries = [
      { name: segment, mode: "040000", type: "tree", sha: selected },
    ];
    selected = objectId("tree", encodeTree(entries));
    trees.set(selected, entries);
  }
  const rootTree = selected;
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${AUTHOR.replace("1700000000", String(timestamp))}\ncommitter ${AUTHOR.replace("1700000000", String(timestamp))}\n\nsynthetic growth ${fileCount}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const counts = { api: 0, git: 0, raw: 0 };
  const fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.host === "api.github.com") {
      counts.api++;
      const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
      assert.ok(match, `unexpected API URL: ${parsed.pathname}`);
      const sha = match[1];
      const entries = trees.get(sha);
      assert.ok(entries, `unknown tree ${sha}`);
      const recursiveRequest = parsed.searchParams.get("recursive") === "1";
      if (recursiveRequest) assert.equal(sha, skillTree);
      return jsonResponse({
        sha,
        truncated: false,
        tree: recursiveRequest
          ? recursive
          : entries.map(({ name, ...entry }) => ({ path: name, ...entry })),
      });
    }
    if (parsed.host === "github.com") {
      counts.git++;
      assert.ok(parsed.pathname.endsWith("/git-upload-pack"));
      return rawResponse(commitPack(commitBytes));
    }
    if (parsed.host === "raw.githubusercontent.com") {
      counts.raw++;
      const path = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      const bytes = blobs.get(path);
      assert.ok(bytes, `unknown raw file ${path}`);
      return rawResponse(bytes);
    }
    assert.fail(`unexpected host ${parsed.host}`);
  };
  return { commit, counts, fetch, files };
}

test("snapshot request counts stay bounded as a skill grows across fixed-depth pins", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "snapshot-file-growth-"));
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const revisions = [
    makeRevision(1, 1700000001),
    makeRevision(12, 1700000002),
    makeRevision(32, 1700000003),
  ];
  const cached = [];
  const countsByRevision = [];

  for (const revision of revisions) {
    const reader = createGitHubSnapshotReader({ fetch: revision.fetch });
    const result = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: reader,
    });
    assert.equal(result.files.length, revision.files.length);
    assert.deepEqual(revision.counts, {
      api: 3,
      git: 1,
      raw: revision.files.length,
    });
    if (revision.files.length === 12) assert.ok(revision.counts.api <= 3);
    cached.push(result);
    countsByRevision.push({ commit: revision.commit, ...revision.counts });
  }

  for (const [index, revision] of revisions.entries()) {
    const before = { ...revision.counts };
    const warm = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async () => {
        assert.fail("exact cached pin must not call the snapshot reader");
      },
    });
    assert.deepEqual(warm.identity, cached[index].identity);
    assert.deepEqual(warm.files, cached[index].files);
    assert.deepEqual(revision.counts, before);
  }

  assert.deepEqual(
    countsByRevision.map(({ api, git, raw }) => ({ api, git, raw })),
    [
      { api: 3, git: 1, raw: 1 },
      { api: 3, git: 1, raw: 12 },
      { api: 3, git: 1, raw: 32 },
    ],
  );
});
