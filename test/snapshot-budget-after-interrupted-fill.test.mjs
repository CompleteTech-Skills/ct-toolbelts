import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  GitHubSnapshotError,
  createGitHubSnapshotReader,
} from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";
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

function failingStreamResponse(prefixBytes) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected raw body, not JSON");
    },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(prefixBytes);
        controller.error(new Error("simulated interrupted download"));
      },
    }),
    arrayBuffer: async () => {
      throw new Error("simulated interrupted download");
    },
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

function emptyCounts() {
  return { api: 0, git: 0, raw: 0, other: 0 };
}

function makeSkillFiles(count = 12) {
  const files = [
    {
      path: "SKILL.md",
      bytes: Buffer.from(
        "---\nname: sample-skill\ndescription: Synthetic fixture skill\n---\n\n# Sample skill\n",
      ),
    },
  ];
  for (let i = 1; i < count; i++) {
    const label = String(i).padStart(2, "0");
    files.push({
      path: `note-${label}.md`,
      bytes: Buffer.from(`synthetic note ${label}\n`),
    });
  }
  return files;
}

function buildFixture(files) {
  const folderParts = FOLDER.split("/");
  assert.equal(
    folderParts.length,
    2,
    "skill must sit two directories below root",
  );

  const entries = files
    .map((file) => {
      const sha = sha1Object("blob", file.bytes);
      return {
        path: file.path,
        mode: "100644",
        type: "blob",
        sha,
        size: file.bytes.length,
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const rawBlobs = new Map(
    files.map((file) => [`${FOLDER}/${file.path}`, file.bytes]),
  );
  const treesBySha = new Map();

  const folderSha = sha1Object("tree", serializeTree(entries));
  treesBySha.set(folderSha, entries);

  // Build ancestor chain: root -> skills -> sample-skill
  let currentSha = folderSha;
  for (let i = folderParts.length - 1; i >= 0; i--) {
    const parentEntries = [
      { path: folderParts[i], mode: "040000", type: "tree", sha: currentSha },
    ];
    const sha = sha1Object("tree", serializeTree(parentEntries));
    treesBySha.set(sha, parentEntries);
    currentSha = sha;
  }
  const rootSha = currentSha;

  const commitBytes = Buffer.from(
    `tree ${rootSha}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nfixture\n`,
  );
  const commit = sha1Object("commit", commitBytes);

  function createTransport({
    counts,
    rawPaths = [],
    failRawIndex = null,
    failureMode = "http-500",
    disabled = false,
  }) {
    return async (url, init) => {
      if (disabled) {
        counts.other += 1;
        throw new Error(`Transport disabled: ${url}`);
      }
      const parsed = new URL(url);
      assert.equal(init.headers.authorization, undefined);

      if (parsed.host === "github.com") {
        counts.git += 1;
        if (parsed.pathname.endsWith("/git-upload-pack")) {
          return rawResponse(wirePack(commitBytes));
        }
        return rawResponse(Buffer.alloc(0), 404);
      }

      if (parsed.host === "api.github.com") {
        counts.api += 1;
        const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
        if (!match) return rawResponse(Buffer.alloc(0), 404);
        const id = match[1];
        const tree = treesBySha.get(id);
        if (!tree) return rawResponse(Buffer.alloc(0), 404);
        return jsonResponse({ sha: id, truncated: false, tree });
      }

      if (parsed.host === "raw.githubusercontent.com") {
        counts.raw += 1;
        const rel = parsed.pathname
          .split("/")
          .slice(4)
          .map(decodeURIComponent)
          .join("/");
        rawPaths.push(rel);
        const bytes = rawBlobs.get(rel);
        if (!bytes) return rawResponse(Buffer.alloc(0), 404);
        if (failRawIndex !== null && counts.raw === failRawIndex) {
          if (failureMode === "stream-error") {
            return failingStreamResponse(bytes.subarray(0, 4));
          }
          return rawResponse(Buffer.from("upstream error"), 500);
        }
        return rawResponse(bytes);
      }

      counts.other += 1;
      return rawResponse(Buffer.alloc(0), 404);
    };
  }

  return {
    commit,
    expectedOrderedPaths: entries.map((entry) => entry.path),
    createTransport,
  };
}

async function createTempCacheRoot(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "ct-budget-")));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });
  return join(base, "cache");
}

async function assertRecoveredBytes(cached, files) {
  const expectedByPath = new Map(files.map((file) => [file.path, file.bytes]));
  const expectedPaths = [...expectedByPath.keys()].sort();
  assert.deepEqual(cached.files, expectedPaths);

  const onDisk = (await readdir(cached.path)).sort();
  assert.deepEqual(onDisk, expectedPaths);

  for (const relPath of expectedPaths) {
    const recovered = await readFile(join(cached.path, ...relPath.split("/")));
    assert.deepEqual(
      recovered,
      expectedByPath.get(relPath),
      `recovered byte mismatch for ${relPath}`,
    );
  }
}

async function assertNoCacheEntries(cacheRoot) {
  let entries;
  try {
    entries = await readdir(cacheRoot);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
  assert.deepEqual(entries, [], "interrupted fill must leave no cache entry");
}

for (const failureMode of ["http-500", "stream-error"]) {
  test(`interrupted cold download (${failureMode}) leaves no cache hit, retries within budget, and reopens offline`, async (t) => {
    const files = makeSkillFiles(12);
    const fixture = buildFixture(files);
    const cacheRoot = await createTempCacheRoot(t);
    const lastExpectedPath = `${FOLDER}/${fixture.expectedOrderedPaths.at(-1)}`;

    // Attempt 1: fail the 12th (last) raw file once during a cold download.
    const attempt1Counts = emptyCounts();
    const attempt1RawPaths = [];
    const reader1 = createGitHubSnapshotReader({
      fetch: fixture.createTransport({
        counts: attempt1Counts,
        rawPaths: attempt1RawPaths,
        failRawIndex: files.length,
        failureMode,
      }),
    });
    await assert.rejects(
      cacheSkillFolder({
        repository: REPOSITORY,
        folder: FOLDER,
        commit: fixture.commit,
        cacheRoot,
        readSnapshot: reader1,
      }),
      (error) => error instanceof GitHubSnapshotError,
    );
    assert.equal(attempt1Counts.git, 1);
    assert.equal(attempt1Counts.api, 3);
    assert.equal(attempt1Counts.raw, 12);
    assert.equal(attempt1Counts.other, 0);
    assert.equal(attempt1RawPaths.at(-1), lastExpectedPath);
    await assertNoCacheEntries(cacheRoot);

    // Probe offline immediately after the interrupted fill: no incomplete cache hit.
    const probeCounts = emptyCounts();
    let probeReadSnapshotCalls = 0;
    const probeReader = createGitHubSnapshotReader({
      fetch: fixture.createTransport({ counts: probeCounts, disabled: true }),
    });
    await assert.rejects(
      cacheSkillFolder({
        repository: REPOSITORY,
        folder: FOLDER,
        commit: fixture.commit,
        cacheRoot,
        readSnapshot: (identity) => {
          probeReadSnapshotCalls += 1;
          return probeReader(identity);
        },
      }),
      (error) => error instanceof GitHubSnapshotError,
    );
    assert.equal(probeReadSnapshotCalls, 1);
    assert.equal(probeCounts.git, 0);
    assert.equal(probeCounts.api, 0);
    assert.equal(probeCounts.raw, 0);
    assert.equal(probeCounts.other, 1);

    // Attempt 2: retry the identical pin and succeed within the request budget.
    const attempt2Counts = emptyCounts();
    const attempt2RawPaths = [];
    const reader2 = createGitHubSnapshotReader({
      fetch: fixture.createTransport({
        counts: attempt2Counts,
        rawPaths: attempt2RawPaths,
      }),
    });
    const filled = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
      cacheRoot,
      readSnapshot: reader2,
    });
    assert.equal(attempt2Counts.git, 1);
    assert.ok(
      attempt2Counts.api <= 3,
      `expected at most 3 tree API calls on fill, got ${attempt2Counts.api}`,
    );
    assert.equal(attempt2Counts.api, 3);
    assert.equal(attempt2Counts.raw, 12);
    assert.equal(attempt2Counts.other, 0);
    assert.deepEqual(
      attempt2RawPaths,
      fixture.expectedOrderedPaths.map((p) => `${FOLDER}/${p}`),
    );
    await assertRecoveredBytes(filled, files);

    // Attempt 3: reopen the pinned version from disk with transport disabled.
    const attempt3Counts = emptyCounts();
    let attempt3ReadSnapshotCalls = 0;
    const reader3 = createGitHubSnapshotReader({
      fetch: fixture.createTransport({
        counts: attempt3Counts,
        disabled: true,
      }),
    });
    const reopened = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
      cacheRoot,
      readSnapshot: (identity) => {
        attempt3ReadSnapshotCalls += 1;
        return reader3(identity);
      },
    });
    assert.equal(attempt3ReadSnapshotCalls, 0);
    assert.equal(attempt3Counts.git, 0);
    assert.ok(
      attempt3Counts.api <= 2,
      `expected at most 2 tree API calls on reuse, got ${attempt3Counts.api}`,
    );
    assert.equal(attempt3Counts.api, 0);
    assert.equal(attempt3Counts.raw, 0);
    assert.equal(attempt3Counts.other, 0);
    assert.equal(reopened.path, filled.path);
    await assertRecoveredBytes(reopened, files);
  });
}
