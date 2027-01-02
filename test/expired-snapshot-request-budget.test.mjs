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
import {
  packet,
  readBoundedBody,
} from "../packages/connectors/src/git-protocol.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/sample-skills";
const FOLDER = "skills/sample-skill";
const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";
const TIMEOUT_MS = 5000;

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

function jsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => value,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function rawResponse(bytes, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected raw body, not JSON");
    },
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: bytes };
          },
          async cancel() {},
        };
      },
    },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

async function createTempCacheRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "expired-snapshot-cache-"));
  const root = await realpath(raw);
  t.after(() => rm(raw, { recursive: true, force: true }));
  return root;
}

async function assertNoCacheEntries(cacheRoot) {
  let entries;
  try {
    entries = await readdir(cacheRoot);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
  assert.deepEqual(entries, [], "expired read must leave no cache entries");
}

function buildTwoLevelFixture(fileCount = 12) {
  const files = Array.from({ length: fileCount }, (_, index) => {
    const name =
      index === 0 ? "SKILL.md" : `file-${String(index).padStart(2, "0")}.md`;
    const body = Buffer.from(
      index === 0
        ? "---\nname: sample-skill\ndescription: Synthetic test skill.\n---\n"
        : `synthetic file ${index}\n`,
    );
    return { name, body, sha: sha1Object("blob", body) };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const skillEntries = files.map((file) => ({
    path: file.name,
    mode: "100644",
    type: "blob",
    sha: file.sha,
    size: file.body.length,
  }));
  const skillTreeSha = sha1Object("tree", serializeTree(skillEntries));

  const skillsDirEntries = [
    { path: "sample-skill", mode: "040000", type: "tree", sha: skillTreeSha },
  ];
  const skillsDirSha = sha1Object("tree", serializeTree(skillsDirEntries));

  const rootEntries = [
    { path: "skills", mode: "040000", type: "tree", sha: skillsDirSha },
  ];
  const rootTreeSha = sha1Object("tree", serializeTree(rootEntries));

  const commitBytes = Buffer.from(
    `tree ${rootTreeSha}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nSynthetic two-level skill fixture\n`,
  );
  const commit = sha1Object("commit", commitBytes);
  const packWireBytes = wirePack(commitBytes);

  const trees = new Map([
    [rootTreeSha, { sha: rootTreeSha, truncated: false, tree: rootEntries }],
    [
      skillsDirSha,
      { sha: skillsDirSha, truncated: false, tree: skillsDirEntries },
    ],
    [skillTreeSha, { sha: skillTreeSha, truncated: false, tree: skillEntries }],
  ]);
  const rawByPath = new Map(
    files.map((file) => [`${FOLDER}/${file.name}`, file.body]),
  );

  const createTransport = (hooks = {}) => {
    const calls = [];
    const counts = { git: 0, api: 0, raw: 0, refs: 0, other: 0 };
    const fetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers });
      if (url.includes("/info/refs")) {
        counts.refs += 1;
        throw new Error("must not list refs");
      }
      if (hooks.disabled) {
        counts.other += 1;
        throw new Error("offline");
      }
      if (url.endsWith("/git-upload-pack")) {
        counts.git += 1;
        assert.equal(init.method, "POST");
        assert.equal(init.headers["Git-Protocol"], "version=2");
        if (hooks.onCommitPack) return hooks.onCommitPack(packWireBytes, init);
        return rawResponse(packWireBytes);
      }
      const treeMatch = /\/git\/trees\/([a-f\d]{40})(\?recursive=1)?$/i.exec(
        url,
      );
      if (treeMatch) {
        counts.api += 1;
        const sha = treeMatch[1].toLowerCase();
        const tree = trees.get(sha);
        if (!tree) return jsonResponse({ message: "not found" }, 404);
        if (hooks.onTree) return hooks.onTree(sha, tree, init, counts.api);
        return jsonResponse(tree);
      }
      const rawPrefix = `https://raw.githubusercontent.com/${REPOSITORY}/${commit}/`;
      if (url.startsWith(rawPrefix)) {
        counts.raw += 1;
        const path = decodeURIComponent(url.slice(rawPrefix.length));
        const body = rawByPath.get(path);
        if (!body) return rawResponse(Buffer.alloc(0), 404);
        if (hooks.onRaw) return hooks.onRaw(path, body, init, counts.raw);
        return rawResponse(body);
      }
      counts.other += 1;
      throw new Error(`unexpected URL: ${url}`);
    };
    return { fetch, calls, counts };
  };

  return {
    commit,
    files,
    rootTreeSha,
    skillsDirSha,
    skillTreeSha,
    packWireBytes,
    createTransport,
  };
}

function stalledBodyResponse(gate, state) {
  let sentFirst = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("expected stream body");
    },
    body: {
      getReader() {
        return {
          async read() {
            const payload = await gate.promise;
            if (!sentFirst && payload !== undefined) {
              sentFirst = true;
              return { done: false, value: payload };
            }
            return { done: true };
          },
          cancel() {
            state.cancelled = true;
            // Intentionally never resolves to prove reader does not hang on cancel.
            return new Promise(() => {});
          },
        };
      },
    },
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

test("delayed commit body expires as offline, releases reader without hanging, and publishes nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = buildTwoLevelFixture(12);
  const cacheRoot = await createTempCacheRoot(t);
  const entered = deferred();
  const gate = deferred();
  const state = { cancelled: false };
  const transport = fixture.createTransport({
    onCommitPack: () => {
      entered.resolve();
      return stalledBodyResponse(gate, state);
    },
  });

  const reader = createGitHubSnapshotReader({
    fetch: transport.fetch,
    timeoutMs: TIMEOUT_MS,
  });
  const pending = cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  const assertion = assert.rejects(
    pending,
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );

  await entered.promise;
  await flushMicrotasks();
  assert.equal(transport.counts.git, 1);
  assert.equal(transport.counts.api, 0);
  assert.equal(transport.counts.raw, 0);
  assert.equal(transport.counts.refs, 0);

  t.mock.timers.tick(TIMEOUT_MS);
  await assertion;

  assert.equal(state.cancelled, true);
  assert.equal(transport.calls.length, 1);

  // Finish the commit body late and verify no follow-on calls or cache writes.
  gate.resolve(fixture.packWireBytes);
  await flushMicrotasks();
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.counts.api, 0);
  assert.equal(transport.counts.raw, 0);
  assert.equal(transport.counts.refs, 0);
  await assertNoCacheEntries(cacheRoot);
});

test("delayed ancestor tree listing expires as offline and stops follow-on calls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = buildTwoLevelFixture(12);
  const cacheRoot = await createTempCacheRoot(t);
  const entered = deferred();
  const gate = deferred();
  const transport = fixture.createTransport({
    onTree: (sha, tree) => {
      if (sha !== fixture.skillsDirSha) return jsonResponse(tree);
      entered.resolve();
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: () => gate.promise,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    },
  });

  const reader = createGitHubSnapshotReader({
    fetch: transport.fetch,
    timeoutMs: TIMEOUT_MS,
  });
  const pending = cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  const assertion = assert.rejects(
    pending,
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );

  await entered.promise;
  await flushMicrotasks();
  assert.equal(transport.counts.git, 1);
  assert.equal(transport.counts.api, 2);
  assert.equal(transport.counts.raw, 0);
  assert.equal(transport.counts.refs, 0);

  t.mock.timers.tick(TIMEOUT_MS);
  await assertion;

  assert.equal(transport.calls.length, 3);

  // Resolve the ancestor tree listing late with valid data.
  gate.resolve({
    sha: fixture.skillsDirSha,
    truncated: false,
    tree: [
      {
        path: "sample-skill",
        mode: "040000",
        type: "tree",
        sha: fixture.skillTreeSha,
      },
    ],
  });
  await flushMicrotasks();
  assert.equal(transport.calls.length, 3);
  assert.equal(transport.counts.api, 2);
  assert.equal(transport.counts.raw, 0);
  assert.equal(transport.counts.refs, 0);
  await assertNoCacheEntries(cacheRoot);
});

test("delayed raw file expires as offline, releases reader without hanging, and stops follow-on calls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = buildTwoLevelFixture(12);
  const cacheRoot = await createTempCacheRoot(t);
  const entered = deferred();
  const gate = deferred();
  const state = { cancelled: false };
  let delayedBody;
  const transport = fixture.createTransport({
    onRaw: (path, body, _init, rawIndex) => {
      if (rawIndex !== 4) return rawResponse(body);
      delayedBody = body;
      entered.resolve();
      return stalledBodyResponse(gate, state);
    },
  });

  const reader = createGitHubSnapshotReader({
    fetch: transport.fetch,
    timeoutMs: TIMEOUT_MS,
  });
  const pending = cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  const assertion = assert.rejects(
    pending,
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );

  await entered.promise;
  await flushMicrotasks();
  assert.equal(transport.counts.git, 1);
  assert.equal(transport.counts.api, 3);
  assert.equal(transport.counts.raw, 4);
  assert.equal(transport.counts.refs, 0);

  t.mock.timers.tick(TIMEOUT_MS);
  await assertion;

  assert.equal(state.cancelled, true);
  assert.equal(transport.calls.length, 8);

  // Finish the delayed raw chunk late and verify no follow-on calls or cache writes.
  gate.resolve(delayedBody);
  await flushMicrotasks();
  assert.equal(transport.calls.length, 8);
  assert.equal(transport.counts.raw, 4);
  assert.equal(transport.counts.refs, 0);
  await assertNoCacheEntries(cacheRoot);
});

test("fresh attempt reads two-level twelve-file fixture within three API calls without listing refs and reopens offline", async (t) => {
  const fixture = buildTwoLevelFixture(12);
  const cacheRoot = await createTempCacheRoot(t);

  const fillTransport = fixture.createTransport();
  const filled = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({
      fetch: fillTransport.fetch,
      timeoutMs: TIMEOUT_MS,
    }),
  });
  assert.equal(fillTransport.counts.git, 1);
  assert.equal(fillTransport.counts.api, 3);
  assert.equal(fillTransport.counts.raw, 12);
  assert.equal(fillTransport.counts.refs, 0);
  assert.equal(fillTransport.counts.other, 0);

  for (const file of fixture.files) {
    const content = await readFile(join(filled.path, file.name));
    assert.deepEqual(content, file.body);
  }

  const offlineTransport = fixture.createTransport({ disabled: true });
  let snapshotCalls = 0;
  const offlineReader = createGitHubSnapshotReader({
    fetch: offlineTransport.fetch,
    timeoutMs: TIMEOUT_MS,
  });
  const reopened = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: (identity) => {
      snapshotCalls += 1;
      return offlineReader(identity);
    },
  });
  assert.equal(snapshotCalls, 0);
  assert.equal(offlineTransport.calls.length, 0);
  assert.equal(reopened.path, filled.path);
  for (const file of fixture.files) {
    const content = await readFile(join(reopened.path, file.name));
    assert.deepEqual(content, file.body);
  }
});

test("preserves ordinary failures, size limits, and exact object verification", async (t) => {
  const fixture = buildTwoLevelFixture(2);

  // Oversized streamed raw file still fails as too-large and cancels reader.
  const totalBytes = fixture.files.reduce((sum, f) => sum + f.body.length, 0);
  let rawCancelled = false;
  const oversizedTransport = fixture.createTransport({
    onRaw: (_path, body) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new Error("expected raw body");
      },
      body: {
        getReader() {
          return {
            async read() {
              return { done: false, value: Buffer.alloc(totalBytes + 1, 0x61) };
            },
            async cancel() {
              rawCancelled = true;
            },
          };
        },
      },
      arrayBuffer: async () => new ArrayBuffer(body.length),
    }),
  });
  await assert.rejects(
    createGitHubSnapshotReader({
      fetch: oversizedTransport.fetch,
      maxBytes: totalBytes,
    })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "too-large",
  );
  assert.equal(rawCancelled, true);

  // Invalid JSON before timeout still fails as bad-response.
  const badJsonTransport = fixture.createTransport({
    onTree: () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new SyntaxError("unexpected token");
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    }),
  });
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: badJsonTransport.fetch })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );

  // Mismatched blob SHA still fails as bad-response.
  const tamperedTransport = fixture.createTransport({
    onRaw: (_path, body) => {
      const tampered = Buffer.from(body);
      tampered[0] = tampered[0] === 0x58 ? 0x59 : 0x58;
      return rawResponse(tampered);
    },
  });
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: tamperedTransport.fetch })({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: fixture.commit,
    }),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );

  // readBoundedBody rejects immediately when signal is already aborted.
  let readCalled = false;
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    readBoundedBody(
      {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => null,
        arrayBuffer: async () => new ArrayBuffer(0),
        body: {
          getReader() {
            return {
              async read() {
                readCalled = true;
                return { done: true };
              },
              async cancel() {},
            };
          },
        },
      },
      1024,
      aborted.signal,
    ),
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );
  assert.equal(readCalled, false);

  // readBoundedBody preserves too-large and awaits cancellation when not aborted.
  let packCancelled = false;
  await assert.rejects(
    readBoundedBody(
      {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => null,
        arrayBuffer: async () => new ArrayBuffer(0),
        body: {
          getReader() {
            return {
              async read() {
                return { done: false, value: Buffer.alloc(16) };
              },
              async cancel() {
                packCancelled = true;
              },
            };
          },
        },
      },
      8,
    ),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "too-large",
  );
  assert.equal(packCancelled, true);
  assert.ok(t);
});
