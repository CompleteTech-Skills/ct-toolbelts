import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const REPOSITORY = "example-org/sample-skills";
const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";
const OLD_FOLDER = "skills/orbit";
const MOVED_FOLDER = "archive/orbit";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function treeBytes(entries) {
  return Buffer.concat(
    entries.flatMap((entry) => [
      Buffer.from(
        `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.path}\0`,
      ),
      Buffer.from(entry.sha, "hex"),
    ]),
  );
}

function sideband(payload) {
  const body = Buffer.concat([Buffer.from([1]), payload]);
  return Buffer.concat([
    Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"),
    body,
  ]);
}

function commitPack(commitBytes) {
  let size = commitBytes.length;
  let header = 0x10 | (size & 15);
  size >>>= 4;
  const objectHeader = [];
  if (size) header |= 0x80;
  objectHeader.push(header);
  while (size) {
    let next = size & 127;
    size >>>= 7;
    if (size) next |= 0x80;
    objectHeader.push(next);
  }
  const packHeader = Buffer.alloc(12);
  packHeader.write("PACK");
  packHeader.writeUInt32BE(2, 4);
  packHeader.writeUInt32BE(1, 8);
  const pack = Buffer.concat([
    packHeader,
    Buffer.from(objectHeader),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(pack),
    Buffer.from("0000"),
  ]);
}

function response(bytes, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => JSON.parse(Buffer.from(bytes).toString("utf8")),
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
  const bytes = Buffer.from(JSON.stringify(value));
  return { ...response(bytes), json: async () => value };
}

function makeRevision({ folder, files, message }) {
  const blobs = new Map();
  const directories = new Map();
  const root = { dirs: new Map(), files: new Map() };
  for (const file of files) {
    const parts = file.path.split("/");
    let current = root;
    for (const name of parts.slice(0, -1)) {
      if (!current.dirs.has(name))
        current.dirs.set(name, { dirs: new Map(), files: new Map() });
      current = current.dirs.get(name);
    }
    current.files.set(parts.at(-1), file);
    blobs.set(`${folder}/${file.path}`, file.bytes);
  }
  function materialize(node) {
    const entries = [];
    for (const [name, child] of [...node.dirs].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      entries.push({
        path: name,
        mode: "040000",
        type: "tree",
        sha: materialize(child),
      });
    }
    for (const [name, file] of [...node.files].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      entries.push({
        path: name,
        mode: file.executable ? "100755" : "100644",
        type: "blob",
        sha: objectId("blob", file.bytes),
        size: file.bytes.length,
      });
    }
    const body = treeBytes(entries);
    const sha = objectId("tree", body);
    directories.set(sha, entries);
    return sha;
  }
  const folderTree = materialize(root);
  let rootTree = folderTree;
  const parts = folder.split("/");
  for (let index = parts.length - 1; index >= 0; index--) {
    const entries = [
      { path: parts[index], mode: "040000", type: "tree", sha: rootTree },
    ];
    const body = treeBytes(entries);
    rootTree = objectId("tree", body);
    directories.set(rootTree, entries);
  }
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\n${message}\n`,
  );
  return {
    folder,
    files,
    commit: objectId("commit", commitBytes),
    commitBytes,
    directories,
    blobs,
    folderTree,
  };
}

function makeFiles(changed = false) {
  return Array.from({ length: 12 }, (_, index) => {
    const name =
      index === 0
        ? "SKILL.md"
        : `parts/file-${String(index).padStart(2, "0")}.txt`;
    const content =
      index === 0
        ? "# Orbit skill\n"
        : `synthetic file ${index}${changed && index === 7 ? " updated" : ""}\n`;
    return { path: name, bytes: Buffer.from(content), executable: false };
  });
}

function makeTransport(revisions) {
  const byCommit = new Map(
    revisions.map((revision) => [revision.commit, revision]),
  );
  const calls = { api: [], git: [], raw: [], other: [] };
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.host === "github.com") {
      calls.git.push({ url, method: init.method });
      const revision = [...byCommit.values()].find(
        (candidate) =>
          parsed.pathname.endsWith("/git-upload-pack") &&
          Buffer.from(init.body ?? []).includes(Buffer.from(candidate.commit)),
      );
      if (!revision) return response(Buffer.alloc(0), 404);
      return response(commitPack(revision.commitBytes));
    }
    if (parsed.host === "api.github.com") {
      const tree = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/)?.[1];
      const revision = [...byCommit.values()].find((candidate) =>
        candidate.directories.has(tree),
      );
      const recursive = parsed.searchParams.get("recursive") === "1";
      calls.api.push({ url, tree, recursive, revision: revision?.commit });
      if (!revision) return response(Buffer.alloc(0), 404);
      const entries = revision.directories.get(tree);
      if (recursive) {
        const flat = [];
        function walk(id, prefix = "") {
          for (const entry of revision.directories.get(id) ?? []) {
            const path = prefix ? `${prefix}/${entry.path}` : entry.path;
            flat.push({ ...entry, path });
            if (entry.type === "tree") walk(entry.sha, path);
          }
        }
        walk(tree);
        return jsonResponse({ sha: tree, truncated: false, tree: flat });
      }
      return jsonResponse({ sha: tree, truncated: false, tree: entries });
    }
    if (parsed.host === "raw.githubusercontent.com") {
      const rel = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      const revision = [...byCommit.values()].find((candidate) =>
        parsed.pathname.includes(`/${candidate.commit}/`),
      );
      calls.raw.push({ url, path: rel, revision: revision?.commit });
      const bytes = revision?.blobs.get(rel);
      return bytes ? response(bytes) : response(Buffer.alloc(0), 404);
    }
    calls.other.push({ url, method: init.method });
    return response(Buffer.alloc(0), 404);
  };
  return { calls, fetch };
}

function manifest(files) {
  return new Map(files.map((file) => [file.path, Buffer.from(file.bytes)]));
}

async function assertCachedMatches(cached, expected, folder) {
  assert.equal(cached.identity.folder, folder);
  assert.deepEqual([...cached.files].sort(), [...expected.keys()].sort());
  for (const [path, bytes] of expected) {
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      bytes,
    );
  }
}

test("snapshot budgets hold across a depth-two folder move and subsequent edit", async (t) => {
  const files1 = makeFiles();
  const files2 = makeFiles();
  const files3 = makeFiles(true);
  const first = makeRevision({
    folder: OLD_FOLDER,
    files: files1,
    message: "first",
  });
  const moved = makeRevision({
    folder: MOVED_FOLDER,
    files: files2,
    message: "moved",
  });
  const changed = makeRevision({
    folder: MOVED_FOLDER,
    files: files3,
    message: "changed",
  });
  const transport = makeTransport([first, moved, changed]);
  const read = createGitHubSnapshotReader({ fetch: transport.fetch });
  const cacheRoot = await mkdtemp(join(tmpdir(), "snapshot-path-move-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const cache = (revision, reader) =>
    cacheSkillFolder({
      repository: REPOSITORY,
      folder: revision.folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: reader,
    });

  const cold = await cache(first, read);
  await assertCachedMatches(cold, manifest(files1), OLD_FOLDER);
  assert.equal(
    transport.calls.api.length,
    3,
    "cold depth-two read uses three API calls",
  );
  assert.equal(
    transport.calls.git.length,
    1,
    "cold read uses one Git transport call",
  );
  assert.equal(
    transport.calls.raw.length,
    12,
    "cold read fetches twelve file bodies",
  );
  assert.deepEqual(
    transport.calls.api.slice(0, 3).map((call) => call.recursive),
    [false, false, true],
  );

  const beforeMove = {
    api: transport.calls.api.length,
    git: transport.calls.git.length,
    raw: transport.calls.raw.length,
  };
  const movedCache = await cache(moved, read);
  await assertCachedMatches(movedCache, manifest(files2), MOVED_FOLDER);
  assert.equal(
    transport.calls.api.length - beforeMove.api,
    3,
    "moved folder is fully resolved within the cold API budget",
  );
  assert.equal(transport.calls.git.length - beforeMove.git, 1);
  assert.equal(transport.calls.raw.length - beforeMove.raw, 12);
  assert.equal(
    first.folderTree,
    moved.folderTree,
    "unchanged subtree retains its Git tree object id",
  );
  assert.deepEqual(
    files1.map((file) => objectId("blob", file.bytes)),
    files2.map((file) => objectId("blob", file.bytes)),
    "all unchanged file contents retain their blob object ids after the move",
  );

  const beforeRepeat = {
    api: transport.calls.api.length,
    git: transport.calls.git.length,
    raw: transport.calls.raw.length,
  };
  const repeated = await cache(moved, read);
  await assertCachedMatches(repeated, manifest(files2), MOVED_FOLDER);
  assert.deepEqual(
    {
      api: transport.calls.api.length - beforeRepeat.api,
      git: transport.calls.git.length - beforeRepeat.git,
      raw: transport.calls.raw.length - beforeRepeat.raw,
    },
    { api: 0, git: 0, raw: 0 },
    "repeat cache lookup makes no network requests and stays under the two-call API budget",
  );

  const beforeChange = {
    api: transport.calls.api.length,
    git: transport.calls.git.length,
    raw: transport.calls.raw.length,
  };
  const changedCache = await cache(changed, read);
  await assertCachedMatches(changedCache, manifest(files3), MOVED_FOLDER);
  assert.equal(transport.calls.api.length - beforeChange.api, 3);
  assert.equal(transport.calls.git.length - beforeChange.git, 1);
  assert.equal(transport.calls.raw.length - beforeChange.raw, 12);
  assert.notEqual(
    changed.folderTree,
    moved.folderTree,
    "editing one file changes the subtree object id",
  );
  for (let index = 0; index < files2.length; index++) {
    const before = objectId("blob", files2[index].bytes);
    const after = objectId("blob", files3[index].bytes);
    assert.equal(
      before === after,
      index !== 7,
      `only the edited file changes its blob id (index ${index})`,
    );
  }

  const freshTransport = makeTransport([moved]);
  const freshReader = createGitHubSnapshotReader({
    fetch: freshTransport.fetch,
  });
  const freshSnapshot = await freshReader({
    repository: REPOSITORY,
    folder: MOVED_FOLDER,
    commit: moved.commit,
  });
  assert.deepEqual(
    new Map(
      freshSnapshot.entries.map((entry) => [
        entry.path,
        Buffer.from(entry.bytes),
      ]),
    ),
    manifest(files2),
  );
  assert.equal(
    freshTransport.calls.api.length,
    3,
    "fresh reader performs all tree reads",
  );
  assert.equal(
    freshTransport.calls.git.length,
    1,
    "fresh reader retrieves the pinned commit",
  );
  assert.equal(
    freshTransport.calls.raw.length,
    12,
    "fresh reader fetches all file bodies",
  );
  assert.equal(freshTransport.calls.other.length, 0);
  assert.equal(transport.calls.other.length, 0);

  assert.ok(transport.calls.api.length <= 12);
  assert.ok(
    beforeRepeat.api - 0 <= 6,
    "cold plus moved reads each stay within three API calls",
  );
});
