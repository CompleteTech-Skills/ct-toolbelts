import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const OWNER = "example-org";
const REPO = "sample-skills";
const REPOSITORY = `${OWNER}/${REPO}`;
const FOLDER = "skills/sample-skill";
const FOLDER_SEGMENTS = FOLDER.split("/");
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

function buildFixture(files) {
  const rootDir = { dirs: new Map(), blobs: new Map() };
  const rawBlobsByEncodedPath = new Map();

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
    const encodedKey = [...FOLDER_SEGMENTS, ...parts]
      .map(encodeURIComponent)
      .join("/");
    assert.ok(
      !rawBlobsByEncodedPath.has(encodedKey),
      `fixture collision on encoded path ${encodedKey}`,
    );
    rawBlobsByEncodedPath.set(encodedKey, file.bytes);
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
  for (let i = FOLDER_SEGMENTS.length - 1; i >= 0; i--) {
    const segment = FOLDER_SEGMENTS[i];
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
  const rawPrefix = `https://raw.githubusercontent.com/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}/${encodeURIComponent(commit)}/`;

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
      assert.ok(url.startsWith(rawPrefix), `unexpected raw URL: ${url}`);
      const encodedPath = url.slice(rawPrefix.length);
      const rawSegments = encodedPath.split("/");
      assert.deepEqual(
        rawSegments.slice(0, FOLDER_SEGMENTS.length),
        FOLDER_SEGMENTS,
      );
      recorded.raw.push({
        url,
        method: init.method,
        segments: rawSegments.slice(FOLDER_SEGMENTS.length),
      });
      const bytes = rawBlobsByEncodedPath.get(encodedPath);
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

function expectedFirstOccurrences(files) {
  const sorted = [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const seen = new Set();
  const segments = [];
  for (const file of sorted) {
    const sha = sha1Object("blob", file.bytes);
    if (seen.has(sha)) continue;
    seen.add(sha);
    segments.push(file.path.split("/").map(encodeURIComponent));
  }
  return segments;
}

function assertSnapshotBytes(snapshot, files) {
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.entries.length, files.length);
  const byPath = new Map(snapshot.entries.map((entry) => [entry.path, entry]));
  assert.deepEqual(
    [...byPath.keys()].sort(),
    files.map((file) => file.path).sort(),
  );
  for (const file of files) {
    const entry = byPath.get(file.path);
    assert.ok(entry, `missing entry for ${file.path}`);
    assert.equal(entry.kind, "file");
    assert.equal(entry.executable, (file.mode ?? "100644") === "100755");
    assert.deepEqual(Buffer.from(entry.bytes), file.bytes);
  }
  return byPath;
}

test("encodes first shared occurrence with spaces, literal percent, and non-ASCII names while keeping distinct similarly spelled blobs separate", async () => {
  const sharedBytes = Buffer.from("shared encoded fixture payload\n");
  const spaceDecoyBytes = Buffer.from("different blob at encoded spelling\n");
  const percentDecoyBytes = Buffer.from("different blob at spaced spelling\n");
  const nonAsciiDecoyBytes = Buffer.from("different blob at ascii spelling\n");

  // First occurrence of sharedBytes contains spaces and sorts before the
  // similarly spelled literal-%20 decoy path (' ' 0x20 < '%' 0x25).
  const fixtureOneFiles = [
    { path: "a shared note.md", bytes: sharedBytes },
    { path: "a%20shared%20note.md", bytes: spaceDecoyBytes },
    { path: "percent 50%20copy/report 100%.md", bytes: sharedBytes },
    { path: "percent 50 copy/report 100%.md", bytes: percentDecoyBytes },
    { path: "notes/café résumé.md", bytes: sharedBytes },
    { path: "notes/cafe resume.md", bytes: nonAsciiDecoyBytes },
    { path: "z-plain/mirror.md", bytes: sharedBytes },
  ];

  const fixtureOne = buildFixture(fixtureOneFiles);
  const snapshotOne = await createGitHubSnapshotReader({
    fetch: fixtureOne.fetch,
  })({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixtureOne.commit,
  });

  const byPathOne = assertSnapshotBytes(snapshotOne, fixtureOneFiles);
  assert.equal(fixtureOne.recorded.other.length, 0);
  assert.equal(fixtureOne.recorded.git.length, 1);
  assert.equal(fixtureOne.recorded.api.length, 3);
  assert.deepEqual(
    fixtureOne.recorded.api.map((req) => req.recursive),
    [false, false, true],
  );
  assert.equal(fixtureOne.recorded.raw.length, 4);
  assert.deepEqual(
    fixtureOne.recorded.raw.map((req) => req.segments),
    [
      ["a%20shared%20note.md"],
      ["a%2520shared%2520note.md"],
      ["notes", "cafe%20resume.md"],
      ["percent%2050%20copy", "report%20100%25.md"],
    ],
  );
  assert.deepEqual(
    fixtureOne.recorded.raw.map((req) => req.segments),
    expectedFirstOccurrences(fixtureOneFiles),
  );

  // Confirm shared copies are distinct buffers in the returned snapshot.
  byPathOne.get("a shared note.md").bytes[0] ^= 0xff;
  assert.equal(byPathOne.get("notes/café résumé.md").bytes[0], sharedBytes[0]);
  assert.equal(
    byPathOne.get("percent 50%20copy/report 100%.md").bytes[0],
    sharedBytes[0],
  );
  assert.equal(byPathOne.get("z-plain/mirror.md").bytes[0], sharedBytes[0]);

  // Second fixture swaps which occurrence sorts first: the literal percent
  // sequence now precedes the spaced and non-ASCII occurrences of sharedBytes.
  const fixtureTwoFiles = [
    { path: "a%20shared%20note.md", bytes: sharedBytes },
    { path: "a shared note.md", bytes: spaceDecoyBytes },
    { path: "percent 50 copy/report 100%.md", bytes: sharedBytes },
    { path: "percent 50%20copy/report 100%.md", bytes: percentDecoyBytes },
    { path: "00-café/résumé guide.md", bytes: sharedBytes },
    { path: "00-cafe/resume guide.md", bytes: nonAsciiDecoyBytes },
    { path: "z-plain/mirror.md", bytes: sharedBytes },
  ];

  const fixtureTwo = buildFixture(fixtureTwoFiles);
  const snapshotTwo = await createGitHubSnapshotReader({
    fetch: fixtureTwo.fetch,
  })({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixtureTwo.commit,
  });

  assertSnapshotBytes(snapshotTwo, fixtureTwoFiles);
  assert.equal(fixtureTwo.recorded.other.length, 0);
  assert.equal(fixtureTwo.recorded.git.length, 1);
  assert.equal(fixtureTwo.recorded.api.length, 3);
  assert.deepEqual(
    fixtureTwo.recorded.api.map((req) => req.recursive),
    [false, false, true],
  );
  assert.equal(fixtureTwo.recorded.raw.length, 4);
  assert.deepEqual(
    fixtureTwo.recorded.raw.map((req) => req.segments),
    [
      ["00-cafe", "resume%20guide.md"],
      ["00-caf%C3%A9", "r%C3%A9sum%C3%A9%20guide.md"],
      ["a%20shared%20note.md"],
      ["percent%2050%2520copy", "report%20100%25.md"],
    ],
  );
  assert.deepEqual(
    fixtureTwo.recorded.raw.map((req) => req.segments),
    expectedFirstOccurrences(fixtureTwoFiles),
  );
});

test("adding more encoded copies of shared blobs leaves API and raw request counts unchanged", async () => {
  const sharedBytes = Buffer.from("repeated encoded blob content\n");
  const decoyBytes = Buffer.from("similarly spelled distinct blob\n");

  const baseFiles = [
    { path: "00 first café/résumé.md", bytes: sharedBytes },
    { path: "00 first cafe/resume.md", bytes: decoyBytes },
    { path: "10 literal %20/value 50%.txt", bytes: sharedBytes },
    { path: "20 space folder/plain name.md", bytes: sharedBytes },
  ];

  const expandedFiles = [
    ...baseFiles,
    { path: "30 extra/copy one.md", bytes: sharedBytes },
    {
      path: "40 extra %25/copy two 99%.md",
      bytes: sharedBytes,
      mode: "100755",
    },
    { path: "50 extra café/naïve copy.md", bytes: sharedBytes },
    { path: "60 nested/deeper space/copy four.md", bytes: sharedBytes },
    { path: "70 nested/deeper %20/copy five.md", bytes: sharedBytes },
    { path: "80 extra decoy/copy six.md", bytes: decoyBytes },
    { path: "90 extra decoy %25/copy seven.md", bytes: decoyBytes },
  ];

  const baseFixture = buildFixture(baseFiles);
  const baseSnapshot = await createGitHubSnapshotReader({
    fetch: baseFixture.fetch,
  })({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: baseFixture.commit,
  });

  assertSnapshotBytes(baseSnapshot, baseFiles);
  assert.equal(baseFixture.recorded.api.length, 3);
  assert.equal(baseFixture.recorded.git.length, 1);
  assert.equal(baseFixture.recorded.raw.length, 2);
  assert.deepEqual(
    baseFixture.recorded.raw.map((req) => req.segments),
    [
      ["00%20first%20cafe", "resume.md"],
      ["00%20first%20caf%C3%A9", "r%C3%A9sum%C3%A9.md"],
    ],
  );

  const expandedFixture = buildFixture(expandedFiles);
  const expandedSnapshot = await createGitHubSnapshotReader({
    fetch: expandedFixture.fetch,
  })({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: expandedFixture.commit,
  });

  assertSnapshotBytes(expandedSnapshot, expandedFiles);
  assert.equal(expandedFixture.recorded.other.length, 0);
  assert.equal(
    expandedFixture.recorded.git.length,
    baseFixture.recorded.git.length,
  );
  assert.equal(
    expandedFixture.recorded.api.length,
    baseFixture.recorded.api.length,
  );
  assert.equal(
    expandedFixture.recorded.raw.length,
    baseFixture.recorded.raw.length,
  );
  assert.deepEqual(
    expandedFixture.recorded.raw.map((req) => req.segments),
    baseFixture.recorded.raw.map((req) => req.segments),
  );
  assert.deepEqual(
    expandedFixture.recorded.raw.map((req) => req.segments),
    expectedFirstOccurrences(expandedFiles),
  );
});
