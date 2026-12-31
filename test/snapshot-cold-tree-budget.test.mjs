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
        controller.enqueue(bytes);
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

function buildTreeFixture(files, { truncateAt = null } = {}) {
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
    node.blobs.set(parts.at(-1), file.bytes);
    rawBlobs.set(`${FOLDER}/${file.path}`, file.bytes);
  }

  const treesBySha = new Map();
  const recursiveEntries = [];
  let directoryCount = 0;

  function materialize(node, prefix) {
    const entries = [];
    const childDirs = [...node.dirs.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const childBlobs = [...node.blobs.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    for (const [name, child] of childDirs) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      const sha = materialize(child, relPath);
      const entry = { path: name, mode: "040000", type: "tree", sha };
      entries.push(entry);
      directoryCount++;
      recursiveEntries.push({ ...entry, path: relPath });
    }

    for (const [name, bytes] of childBlobs) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      const sha = sha1Object("blob", bytes);
      const entry = {
        path: name,
        mode: "100644",
        type: "blob",
        sha,
        size: bytes.length,
      };
      entries.push(entry);
      recursiveEntries.push({ ...entry, path: relPath });
    }

    const sha = sha1Object("tree", serializeTree(entries));
    treesBySha.set(sha, entries);
    return sha;
  }

  const folderSha = materialize(rootDir, "");
  recursiveEntries.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );

  // Build fixed ancestor chain: root -> skills -> sample-skill
  let currentSha = folderSha;
  const ancestorShas = new Map();
  for (let i = folderParts.length - 1; i >= 0; i--) {
    const segment = folderParts[i];
    const entries = [
      { path: segment, mode: "040000", type: "tree", sha: currentSha },
    ];
    const sha = sha1Object("tree", serializeTree(entries));
    treesBySha.set(sha, entries);
    ancestorShas.set(i === 0 ? "root" : folderParts.slice(0, i).join("/"), sha);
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

      let truncated = false;
      if (truncateAt === "root" && id === rootSha) truncated = true;
      if (truncateAt === "parent" && id === ancestorShas.get(folderParts[0])) {
        truncated = true;
      }
      if (truncateAt === "recursive" && id === folderSha && recursive) {
        truncated = true;
      }

      const tree = recursive && id === folderSha ? recursiveEntries : entries;
      return jsonResponse({ sha: id, truncated, tree });
    }

    if (parsed.host === "raw.githubusercontent.com") {
      recorded.raw.push({ url, method: init.method });
      const rel = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      const bytes = rawBlobs.get(rel);
      if (!bytes) return rawResponse(Buffer.alloc(0), 404);
      return rawResponse(bytes);
    }

    recorded.other.push({ url, method: init.method });
    return rawResponse(Buffer.alloc(0), 404);
  };

  return {
    commit,
    rootSha,
    folderSha,
    directoryCount,
    recorded,
    fetch,
  };
}

function makeFilePayloads(count) {
  return Array.from({ length: count }, (_, index) => {
    const label = String(index).padStart(3, "0");
    return {
      name: `note-${label}.md`,
      bytes: Buffer.from(`fixture file ${label}\n`),
    };
  });
}

function layoutFiles(layout, payloads) {
  if (layout === "flat") {
    return payloads.map(({ name, bytes }) => ({ path: name, bytes }));
  }
  if (layout === "deep") {
    return payloads.map(({ name, bytes }, index) => {
      const chain = Array.from(
        { length: index + 1 },
        (_, depth) => `d${depth}`,
      );
      return { path: `${chain.join("/")}/${name}`, bytes };
    });
  }
  if (layout === "wide") {
    return payloads.map(({ name, bytes }, index) => ({
      path: `sub-${String(index).padStart(3, "0")}/${name}`,
      bytes,
    }));
  }
  throw new Error(`Unknown layout: ${layout}`);
}

function assertSnapshotMatches(snapshot, expectedFiles) {
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.repository, REPOSITORY);
  assert.equal(snapshot.folder, FOLDER);

  const expectedByPath = new Map(
    expectedFiles.map((file) => [file.path, file.bytes]),
  );
  const actualPaths = snapshot.entries.map((entry) => entry.path).sort();
  const expectedPaths = [...expectedByPath.keys()].sort();
  assert.deepEqual(actualPaths, expectedPaths);

  for (const entry of snapshot.entries) {
    assert.equal(entry.kind, "file");
    assert.equal(entry.executable, false);
    assert.ok(
      Buffer.isBuffer(entry.bytes) || entry.bytes instanceof Uint8Array,
    );
    assert.deepEqual(
      Buffer.from(entry.bytes),
      expectedByPath.get(entry.path),
      `bytes mismatch for ${entry.path}`,
    );
  }
}

test("cold request cost is identical across flat, deep, and wide layouts with the same files", async () => {
  const payloads = makeFilePayloads(12);
  const layouts = ["flat", "deep", "wide"];
  const measurements = [];

  for (const layout of layouts) {
    const files = layoutFiles(layout, payloads);
    const fixture = buildTreeFixture(files);
    const reader = createGitHubSnapshotReader({ fetch: fixture.fetch });

    const snapshot = await reader({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    });

    assertSnapshotMatches(snapshot, files);
    assert.equal(fixture.recorded.other.length, 0);
    assert.equal(fixture.recorded.git.length, 1);
    assert.equal(fixture.recorded.git[0].method, "POST");
    assert.equal(fixture.recorded.git[0].headers["Git-Protocol"], "version=2");
    assert.ok(!fixture.recorded.git[0].url.includes("/info/refs"));
    assert.equal(fixture.recorded.api.length, 3);
    assert.deepEqual(
      fixture.recorded.api.map((req) => req.recursive),
      [false, false, true],
    );
    assert.equal(fixture.recorded.raw.length, payloads.length);
    assert.equal(
      Object.keys(snapshot.git.trees).length,
      2 + 1 + fixture.directoryCount,
    );

    measurements.push({
      layout,
      directories: fixture.directoryCount,
      api: fixture.recorded.api.length,
      git: fixture.recorded.git.length,
      raw: fixture.recorded.raw.length,
    });
  }

  assert.equal(measurements[0].directories, 0);
  assert.equal(measurements[1].directories, 12);
  assert.equal(measurements[2].directories, 12);
  assert.ok(measurements.every((m) => m.api === 3));
  assert.ok(measurements.every((m) => m.git === 1));
  assert.ok(measurements.every((m) => m.raw === 12));
});

test("increasing file count under a complete recursive tree adds raw reads without extra API calls", async () => {
  const counts = [12, 36, 72];
  const results = [];

  for (const count of counts) {
    const payloads = makeFilePayloads(count);
    const files = payloads.map(({ name, bytes }, index) => {
      const group = String(index % 12).padStart(2, "0");
      const sub = String(Math.floor(index / 12)).padStart(2, "0");
      return { path: `group-${group}/sub-${sub}/${name}`, bytes };
    });
    const fixture = buildTreeFixture(files);
    const reader = createGitHubSnapshotReader({ fetch: fixture.fetch });

    const snapshot = await reader({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    });

    assertSnapshotMatches(snapshot, files);
    assert.equal(fixture.recorded.other.length, 0);
    assert.equal(fixture.recorded.git.length, 1);
    assert.equal(fixture.recorded.api.length, 3);
    assert.deepEqual(
      fixture.recorded.api.map((req) => req.recursive),
      [false, false, true],
    );
    assert.equal(fixture.recorded.raw.length, count);

    results.push({
      count,
      directories: fixture.directoryCount,
      api: fixture.recorded.api.length,
      git: fixture.recorded.git.length,
      raw: fixture.recorded.raw.length,
    });
  }

  assert.ok(results[2].directories > results[0].directories);
  assert.ok(results.every((r) => r.api === 3));
  assert.ok(results.every((r) => r.git === 1));
  assert.deepEqual(
    results.map((r) => r.raw),
    counts,
  );
});

test("truncated recursive and ancestor tree responses refuse early with zero raw reads", async () => {
  const files = layoutFiles("wide", makeFilePayloads(12));
  const cases = [
    { truncateAt: "root", expectedApi: 1, expectedRecursive: [false] },
    {
      truncateAt: "parent",
      expectedApi: 2,
      expectedRecursive: [false, false],
    },
    {
      truncateAt: "recursive",
      expectedApi: 3,
      expectedRecursive: [false, false, true],
    },
  ];

  for (const { truncateAt, expectedApi, expectedRecursive } of cases) {
    const fixture = buildTreeFixture(files, { truncateAt });
    const reader = createGitHubSnapshotReader({ fetch: fixture.fetch });

    await assert.rejects(
      reader({
        repository: REPOSITORY,
        folder: FOLDER,
        commit: fixture.commit,
      }),
      (error) =>
        error instanceof GitHubSnapshotError && error.kind === "too-large",
    );

    assert.equal(fixture.recorded.other.length, 0);
    assert.equal(fixture.recorded.git.length, 1);
    assert.equal(fixture.recorded.api.length, expectedApi);
    assert.deepEqual(
      fixture.recorded.api.map((req) => req.recursive),
      expectedRecursive,
    );
    assert.equal(fixture.recorded.raw.length, 0);
  }
});
