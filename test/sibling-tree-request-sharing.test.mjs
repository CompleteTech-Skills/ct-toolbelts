import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  GitHubSnapshotError,
  createGitHubSnapshotReader,
} from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function buildRepoFixture({
  alphaBytes = Buffer.from("# Alpha\nSynthetic sibling alpha.\n"),
  betaBytes = Buffer.from("# Beta\nSynthetic sibling beta.\n"),
} = {}) {
  const alphaBlobSha = sha1Object("blob", alphaBytes);
  const betaBlobSha = sha1Object("blob", betaBytes);

  const alphaEntries = [
    {
      path: "SKILL.md",
      mode: "100644",
      type: "blob",
      sha: alphaBlobSha,
      size: alphaBytes.length,
    },
  ];
  const betaEntries = [
    {
      path: "SKILL.md",
      mode: "100644",
      type: "blob",
      sha: betaBlobSha,
      size: betaBytes.length,
    },
  ];
  const alphaTreeSha = sha1Object("tree", serializeTree(alphaEntries));
  const betaTreeSha = sha1Object("tree", serializeTree(betaEntries));

  const skillsEntries = [
    { path: "alpha", mode: "040000", type: "tree", sha: alphaTreeSha },
    { path: "beta", mode: "040000", type: "tree", sha: betaTreeSha },
  ];
  const skillsTreeSha = sha1Object("tree", serializeTree(skillsEntries));

  const rootEntries = [
    { path: "skills", mode: "040000", type: "tree", sha: skillsTreeSha },
  ];
  const rootTreeSha = sha1Object("tree", serializeTree(rootEntries));

  const commitBytes = Buffer.from(
    `tree ${rootTreeSha}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nsynthetic sibling fixture\n`,
  );
  const commit = sha1Object("commit", commitBytes);

  const treesBySha = new Map([
    [rootTreeSha, rootEntries],
    [skillsTreeSha, skillsEntries],
    [alphaTreeSha, alphaEntries],
    [betaTreeSha, betaEntries],
  ]);

  const rawBlobs = new Map([
    ["skills/alpha/SKILL.md", alphaBytes],
    ["skills/beta/SKILL.md", betaBytes],
  ]);

  return {
    commit,
    commitBytes,
    rootTreeSha,
    skillsTreeSha,
    alphaTreeSha,
    betaTreeSha,
    alphaBytes,
    betaBytes,
    treesBySha,
    rawBlobs,
  };
}

function createFetchLedger(fixture, onTreeRequest) {
  const counts = new Map();
  const calls = [];

  const bump = (key) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    assert.equal(init.headers.authorization, undefined);

    if (parsed.host === "github.com") {
      calls.push({ kind: "git", url, method: init.method });
      bump("git");
      if (parsed.pathname.endsWith("/git-upload-pack")) {
        return rawResponse(wirePack(fixture.commitBytes));
      }
      return rawResponse(Buffer.alloc(0), 404);
    }

    if (parsed.host === "api.github.com") {
      const recursive = parsed.searchParams.get("recursive") === "1";
      const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
      assert.ok(match, `unexpected api path: ${parsed.pathname}`);
      const sha = match[1];
      const key = `${parsed.pathname.toLowerCase()}?recursive=${recursive ? "1" : "0"}`;
      calls.push({
        kind: "tree",
        url,
        sha,
        recursive,
        key,
        signal: init.signal,
      });
      bump(key);

      if (onTreeRequest) {
        const custom = await onTreeRequest({
          url,
          parsed,
          sha,
          recursive,
          key,
          signal: init.signal,
          defaultResponse: () => {
            const entries = fixture.treesBySha.get(sha);
            if (!entries) return rawResponse(Buffer.alloc(0), 404);
            return jsonResponse({ sha, truncated: false, tree: entries });
          },
        });
        if (custom !== undefined) return custom;
      }

      const entries = fixture.treesBySha.get(sha);
      if (!entries) return rawResponse(Buffer.alloc(0), 404);
      return jsonResponse({ sha, truncated: false, tree: entries });
    }

    if (parsed.host === "raw.githubusercontent.com") {
      const rel = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      calls.push({ kind: "raw", url, path: rel });
      bump(`raw:${rel}`);
      const bytes = fixture.rawBlobs.get(rel);
      if (bytes === undefined) return rawResponse(Buffer.alloc(0), 404);
      return rawResponse(bytes);
    }

    return rawResponse(Buffer.alloc(0), 404);
  };

  return { fetch, counts, calls };
}

test("shares pending nonrecursive parent tree reads for concurrent siblings and keeps recursive listings distinct", async () => {
  const fixture = buildRepoFixture();
  const rootGate = createDeferred();
  const rootStarted = createDeferred();
  const skillsGate = createDeferred();
  const bothAtSkills = createDeferred();
  let rootHits = 0;

  const ledger = createFetchLedger(fixture, async ({ sha, recursive }) => {
    if (sha === fixture.rootTreeSha && !recursive) {
      rootHits += 1;
      rootStarted.resolve();
      await rootGate.promise;
    }
    if (sha === fixture.skillsTreeSha && !recursive) {
      await skillsGate.promise;
    }
  });

  const reader = createGitHubSnapshotReader({ fetch: ledger.fetch });

  const alphaPromise = reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  await rootStarted.promise;

  const betaPromise = reader({
    repository: "github.com/Example-Org/Sample-Skills",
    folder: "skills/beta",
    commit: fixture.commit.toUpperCase(),
  });

  // Give the second reader call time to join the paused root tree read.
  await new Promise((resolve) => setTimeout(resolve, 25));
  if (rootHits !== 1) {
    rootGate.resolve();
    skillsGate.resolve();
    await Promise.allSettled([alphaPromise, betaPromise]);
    assert.equal(rootHits, 1);
  }

  rootGate.resolve();
  // Let both callers advance to the shared "skills" parent tree.
  await new Promise((resolve) => setTimeout(resolve, 25));
  bothAtSkills.resolve();
  await bothAtSkills.promise;

  skillsGate.resolve();
  const [alpha, beta] = await Promise.all([alphaPromise, betaPromise]);

  const countTree = (sha, recursive) =>
    ledger.counts.get(
      `/repos/example-org/sample-skills/git/trees/${sha}?recursive=${recursive ? "1" : "0"}`,
    ) ?? 0;

  // Shared nonrecursive ancestors fetched once each.
  assert.equal(countTree(fixture.rootTreeSha, false), 1);
  assert.equal(countTree(fixture.skillsTreeSha, false), 1);

  // Leaf recursive listings remain distinct per folder.
  assert.equal(countTree(fixture.alphaTreeSha, true), 1);
  assert.equal(countTree(fixture.betaTreeSha, true), 1);

  // Results are independent and verified.
  assert.equal(alpha.folder, "skills/alpha");
  assert.equal(beta.folder, "skills/beta");
  assert.deepEqual(Buffer.from(alpha.entries[0].bytes), fixture.alphaBytes);
  assert.deepEqual(Buffer.from(beta.entries[0].bytes), fixture.betaBytes);
  assert.notEqual(alpha.git.trees, beta.git.trees);
  assert.ok(fixture.rootTreeSha in alpha.git.trees);
  assert.ok(fixture.rootTreeSha in beta.git.trees);
  assert.ok(fixture.skillsTreeSha in alpha.git.trees);
  assert.ok(fixture.skillsTreeSha in beta.git.trees);

  // Settled work is cleared: a subsequent read issues a fresh parent request.
  const alphaAgain = await reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  assert.equal(alphaAgain.complete, true);
  assert.equal(countTree(fixture.rootTreeSha, false), 2);
  assert.equal(countTree(fixture.skillsTreeSha, false), 2);
});

test("keeps recursive listings distinct from nonrecursive reads of the same tree object", async () => {
  const fixture = buildRepoFixture();
  const rootGate = createDeferred();
  const rootStarted = createDeferred();

  const ledger = createFetchLedger(fixture, async ({ sha, recursive }) => {
    if (sha === fixture.rootTreeSha && !recursive) {
      rootStarted.resolve();
      await rootGate.promise;
    }
  });

  const reader = createGitHubSnapshotReader({ fetch: ledger.fetch });

  // Reading skills/alpha fetches rootTreeSha nonrecursively.
  const childRead = reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  await rootStarted.promise;

  // Reading "." fetches rootTreeSha recursively — must not share the nonrecursive entry.
  const rootRead = reader({
    repository: "example-org/sample-skills",
    folder: ".",
    commit: fixture.commit,
  });
  rootRead.catch(() => {});

  await new Promise((resolve) => setTimeout(resolve, 25));
  rootGate.resolve();

  // Root recursive listing contains subtree entries without size? That's fine if it fails validation,
  // what we care about is that both nonrecursive and recursive requests were issued distinctly.
  await childRead;
  await rootRead.catch(() => {});

  const nonRecursiveCount =
    ledger.counts.get(
      `/repos/example-org/sample-skills/git/trees/${fixture.rootTreeSha}?recursive=0`,
    ) ?? 0;
  const recursiveCount =
    ledger.counts.get(
      `/repos/example-org/sample-skills/git/trees/${fixture.rootTreeSha}?recursive=1`,
    ) ?? 0;
  assert.equal(nonRecursiveCount, 1);
  assert.equal(recursiveCount, 1);
});

test("late waiter survives when the first caller hits its own deadline", async () => {
  const fixture = buildRepoFixture();
  const rootGate = createDeferred();
  const rootStarted = createDeferred();
  let rootSignal;

  const ledger = createFetchLedger(
    fixture,
    async ({ sha, recursive, signal }) => {
      if (sha === fixture.rootTreeSha && !recursive) {
        rootSignal = signal;
        rootStarted.resolve();
        await rootGate.promise;
      }
    },
  );

  const reader = createGitHubSnapshotReader({
    fetch: ledger.fetch,
    timeoutMs: 120,
  });

  const first = reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  await rootStarted.promise;

  // Join as a late waiter so first expires before second.
  await new Promise((resolve) => setTimeout(resolve, 75));
  const late = reader({
    repository: "example-org/sample-skills",
    folder: "skills/beta",
    commit: fixture.commit,
  });

  // Wait for first caller to hit its 120ms deadline.
  await assert.rejects(
    first,
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );
  // Shared request must still be alive for the late waiter.
  if (rootSignal.aborted) {
    rootGate.resolve();
    await Promise.allSettled([late]);
    assert.equal(rootSignal.aborted, false);
  }

  // Release the parent tree before the late waiter's deadline expires.
  rootGate.resolve();
  const beta = await late;
  assert.equal(beta.folder, "skills/beta");
  assert.deepEqual(Buffer.from(beta.entries[0].bytes), fixture.betaBytes);

  const rootCount =
    ledger.counts.get(
      `/repos/example-org/sample-skills/git/trees/${fixture.rootTreeSha}?recursive=0`,
    ) ?? 0;
  assert.equal(rootCount, 1);
});

test("clears failed shared parent request and allows a clean retry", async () => {
  const fixture = buildRepoFixture();
  const rootGate = createDeferred();
  const rootStarted = createDeferred();
  let attempt = 0;

  const ledger = createFetchLedger(fixture, async ({ sha, recursive }) => {
    if (sha === fixture.rootTreeSha && !recursive) {
      attempt += 1;
      if (attempt === 1) {
        rootStarted.resolve();
        await rootGate.promise;
        return rawResponse(Buffer.alloc(0), 502);
      }
    }
  });

  const reader = createGitHubSnapshotReader({ fetch: ledger.fetch });

  const first = reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  await rootStarted.promise;

  const second = reader({
    repository: "example-org/sample-skills",
    folder: "skills/beta",
    commit: fixture.commit,
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  rootGate.resolve();
  await assert.rejects(
    first,
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );
  await assert.rejects(
    second,
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );
  assert.equal(attempt, 1);

  // Retry starts a fresh parent request and succeeds.
  const retried = await reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  assert.equal(retried.complete, true);
  assert.equal(attempt, 2);
});

test("separate readers and different repositories do not share pending tree requests", async () => {
  const fixture = buildRepoFixture();
  const rootGate = createDeferred();
  let rootCalls = 0;

  const ledger = createFetchLedger(fixture, async ({ sha, recursive }) => {
    if (sha === fixture.rootTreeSha && !recursive) {
      rootCalls += 1;
      await rootGate.promise;
    }
  });

  // Two separate reader instances for the same repo/commit/tree.
  const readerA = createGitHubSnapshotReader({ fetch: ledger.fetch });
  const readerB = createGitHubSnapshotReader({ fetch: ledger.fetch });

  const pA = readerA({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });
  const pB = readerB({
    repository: "example-org/sample-skills",
    folder: "skills/beta",
    commit: fixture.commit,
  });

  // Same reader, different repository with identical commit/tree SHA.
  const pOtherRepo = readerA({
    repository: "other-org/sample-skills",
    folder: "skills/alpha",
    commit: fixture.commit,
  });

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(rootCalls, 3);

  rootGate.resolve();
  await Promise.all([pA, pB, pOtherRepo]);
});

test("aborts the underlying fetch when the sole caller times out", async () => {
  const fixture = buildRepoFixture();
  let aborted = false;

  const ledger = createFetchLedger(
    fixture,
    async ({ sha, recursive, signal }) => {
      if (sha === fixture.rootTreeSha && !recursive) {
        await new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        });
      }
    },
  );

  const reader = createGitHubSnapshotReader({
    fetch: ledger.fetch,
    timeoutMs: 40,
  });

  await assert.rejects(
    reader({
      repository: "example-org/sample-skills",
      folder: "skills/alpha",
      commit: fixture.commit,
    }),
    (error) => error instanceof GitHubSnapshotError && error.kind === "offline",
  );
  assert.equal(aborted, true);
});
