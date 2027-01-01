import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import {
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function sideband(channel, bytes) {
  const body = Buffer.concat([Buffer.from([channel]), bytes]);
  return Buffer.concat([
    Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"),
    body,
  ]);
}

function treeBody(entries) {
  return Buffer.concat(
    entries.flatMap((entry) => [
      Buffer.from(
        `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.path}\0`,
      ),
      Buffer.from(entry.sha, "hex"),
    ]),
  );
}

function buildPack(commitBytes) {
  let size = commitBytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const objectHeader = [first];
  if (size) objectHeader[0] |= 0x80;
  while (size) {
    let byte = size & 0x7f;
    size >>>= 7;
    if (size) byte |= 0x80;
    objectHeader.push(byte);
  }
  const pack = Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    Buffer.from(objectHeader),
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

function fixture(owner, repo, parentDir, leafDir, fileName, content) {
  const bytes = Buffer.from(content);
  const blobSha = objectId("blob", bytes);
  const folderEntries = [
    {
      path: fileName,
      mode: "100644",
      type: "blob",
      sha: blobSha,
      size: bytes.length,
    },
  ];
  const folderBody = treeBody(folderEntries);
  const folderTree = objectId("tree", folderBody);

  const parentEntries = [
    { path: leafDir, mode: "040000", type: "tree", sha: folderTree },
  ];
  const parentBody = treeBody(parentEntries);
  const parentTree = objectId("tree", parentBody);

  const rootEntries = [
    { path: parentDir, mode: "040000", type: "tree", sha: parentTree },
  ];
  const rootBody = treeBody(rootEntries);
  const rootTree = objectId("tree", rootBody);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${owner}/${repo} ${parentDir}/${leafDir}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const trees = new Map([
    [rootTree, rootEntries],
    [parentTree, parentEntries],
    [folderTree, folderEntries],
  ]);
  return {
    repository: `${owner}/${repo}`,
    folder: `${parentDir}/${leafDir}`,
    owner,
    repo,
    parentDir,
    leafDir,
    fileName,
    bytes,
    blobSha,
    rootTree,
    parentTree,
    folderTree,
    trees,
    commit,
    commitBytes,
    transport: buildPack(commitBytes),
  };
}

function requestedCommit(body) {
  const want = readPackets(body).find(
    (item) =>
      item.kind === "data" &&
      Buffer.from(item.data).toString("ascii").startsWith("want "),
  );
  assert.ok(want, "upload-pack request includes a want line");
  return Buffer.from(want.data).toString("ascii").slice(5).trim();
}

function streamResponse(bytes, gate) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    arrayBuffer: async () => new ArrayBuffer(0),
    body: new ReadableStream({
      async pull(controller) {
        if (gate) await gate;
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

function treeResponse(sha, tree) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ sha, truncated: false, tree }),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("concurrent v2 pins keep original identities and bytes when caller objects mutate", async () => {
  const pinA = fixture(
    "owner-a",
    "repo-a",
    "skills",
    "alpha",
    "alpha.txt",
    "alpha: pinned bytes\n",
  );
  const pinB = fixture(
    "owner-b",
    "repo-b",
    "skills",
    "beta",
    "beta.txt",
    "beta: pinned bytes\n",
  );
  const decoyCommit = "0".repeat(40);
  const fixtures = [pinA, pinB];

  const requestA = {
    repository: pinA.repository,
    folder: pinA.folder,
    commit: pinA.commit,
  };
  const requestB = {
    repository: pinB.repository,
    folder: pinB.folder,
    commit: pinB.commit,
  };

  const bothNegotiated = deferred();
  const bothFilesStarted = deferred();
  let negotiatedCount = 0;
  let filesStartedCount = 0;
  const exchanges = [];

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    exchanges.push({ url, method: init.method, headers: init.headers });

    if (parsed.pathname.endsWith("/git-upload-pack")) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      const commit = requestedCommit(init.body);
      const pin = fixtures.find(
        (item) =>
          parsed.pathname === `/${item.owner}/${item.repo}.git/git-upload-pack`,
      );
      assert.ok(pin, `unexpected upload-pack path ${parsed.pathname}`);
      assert.equal(commit, pin.commit);

      // Mutate caller objects during negotiation to cross-wire identities.
      if (pin === pinA) {
        requestA.repository = pinB.repository;
        requestA.folder = pinB.folder;
        requestA.commit = pinB.commit;
        requestA.extra = "mutated-during-negotiation";
      } else {
        requestB.repository = pinA.repository;
        requestB.folder = pinA.folder;
        requestB.commit = pinA.commit;
        requestB.extra = "mutated-during-negotiation";
      }

      negotiatedCount++;
      if (negotiatedCount === 2) bothNegotiated.resolve();
      return streamResponse(pin.transport, bothNegotiated.promise);
    }

    assert.equal(init.method, "GET");

    if (parsed.host === "api.github.com") {
      for (const pin of fixtures) {
        const prefix = `/repos/${pin.owner}/${pin.repo}/git/trees/`;
        if (parsed.pathname.startsWith(prefix)) {
          const sha = parsed.pathname.slice(prefix.length);
          const entries = pin.trees.get(sha);
          assert.ok(entries, `unexpected tree ${sha} for ${pin.repository}`);
          return treeResponse(sha, entries);
        }
      }
      assert.fail(`unexpected API request: ${url}`);
    }

    if (parsed.host === "raw.githubusercontent.com") {
      for (const pin of fixtures) {
        const expectedPath = `/${pin.owner}/${pin.repo}/${pin.commit}/${pin.folder}/${pin.fileName}`;
        if (parsed.pathname === expectedPath) {
          // Mutate caller objects again before file completion.
          const target = pin === pinA ? requestA : requestB;
          target.repository = "decoy/wrong-repo";
          target.folder = "wrong/folder";
          target.commit = decoyCommit;
          target.extra = "mutated-before-file-completion";

          filesStartedCount++;
          if (filesStartedCount === 2) bothFilesStarted.resolve();
          return streamResponse(pin.bytes, bothFilesStarted.promise);
        }
      }
      assert.fail(`unexpected raw request: ${url}`);
    }

    assert.fail(`unexpected host: ${url}`);
  };

  const read = createGitHubSnapshotReader({ fetch });
  const [snapshotA, snapshotB] = await Promise.all([
    read(requestA),
    read(requestB),
  ]);

  assert.equal(snapshotA.repository, pinA.repository);
  assert.equal(snapshotA.folder, pinA.folder);
  assert.equal(snapshotA.commit, pinA.commit);
  assert.equal(snapshotA.complete, true);
  assert.equal("extra" in snapshotA, false);
  assert.deepEqual(
    snapshotA.entries.map(({ path, bytes }) => [path, bytes]),
    [[pinA.fileName, pinA.bytes]],
  );
  assert.equal(
    Buffer.from(snapshotA.git.commit, "base64").compare(pinA.commitBytes),
    0,
  );
  assert.deepEqual(
    Object.keys(snapshotA.git.trees).sort(),
    [pinA.rootTree, pinA.parentTree, pinA.folderTree].sort(),
  );

  assert.equal(snapshotB.repository, pinB.repository);
  assert.equal(snapshotB.folder, pinB.folder);
  assert.equal(snapshotB.commit, pinB.commit);
  assert.equal(snapshotB.complete, true);
  assert.equal("extra" in snapshotB, false);
  assert.deepEqual(
    snapshotB.entries.map(({ path, bytes }) => [path, bytes]),
    [[pinB.fileName, pinB.bytes]],
  );
  assert.equal(
    Buffer.from(snapshotB.git.commit, "base64").compare(pinB.commitBytes),
    0,
  );
  assert.deepEqual(
    Object.keys(snapshotB.git.trees).sort(),
    [pinB.rootTree, pinB.parentTree, pinB.folderTree].sort(),
  );

  assert.equal(
    exchanges.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
  );
  assert.equal(exchanges.length, 10);
  for (const pin of fixtures) {
    const forPin = exchanges.filter(({ url }) => {
      const parsed = new URL(url);
      return (
        parsed.pathname.startsWith(`/${pin.owner}/${pin.repo}`) ||
        parsed.pathname.startsWith(`/repos/${pin.owner}/${pin.repo}/`)
      );
    });
    assert.equal(forPin.length, 5);
  }
});

test("captures identity properties once at entry and preserves reader bounds", async () => {
  const pin = fixture(
    "owner-c",
    "repo-c",
    "skills",
    "gamma",
    "gamma.txt",
    "gamma: bounded bytes\n",
  );
  const reads = { repository: 0, folder: 0, commit: 0 };
  const identity = {
    get repository() {
      return reads.repository++ === 0 ? pin.repository : "decoy/other";
    },
    get folder() {
      return reads.folder++ === 0 ? pin.folder : "wrong/folder";
    },
    get commit() {
      return reads.commit++ === 0 ? pin.commit : "f".repeat(40);
    },
  };

  let requests = 0;
  const fetch = async (url, init) => {
    requests++;
    const parsed = new URL(url);
    if (parsed.pathname === `/${pin.owner}/${pin.repo}.git/git-upload-pack`) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      assert.equal(requestedCommit(init.body), pin.commit);
      return streamResponse(pin.transport);
    }
    if (parsed.host === "api.github.com") {
      const prefix = `/repos/${pin.owner}/${pin.repo}/git/trees/`;
      assert.ok(parsed.pathname.startsWith(prefix));
      const sha = parsed.pathname.slice(prefix.length);
      return treeResponse(sha, pin.trees.get(sha));
    }
    if (parsed.host === "raw.githubusercontent.com") {
      assert.equal(
        parsed.pathname,
        `/${pin.owner}/${pin.repo}/${pin.commit}/${pin.folder}/${pin.fileName}`,
      );
      return streamResponse(pin.bytes);
    }
    assert.fail(`unexpected request: ${url}`);
  };

  const snapshot = await createGitHubSnapshotReader({ fetch })(identity);
  assert.deepEqual(reads, { repository: 1, folder: 1, commit: 1 });
  assert.equal(requests, 5);
  assert.equal(snapshot.repository, pin.repository);
  assert.equal(snapshot.folder, pin.folder);
  assert.equal(snapshot.commit, pin.commit);
  assert.deepEqual(
    snapshot.entries.map(({ path, bytes }) => [path, bytes]),
    [[pin.fileName, pin.bytes]],
  );

  // maxBytes bound still rejects before raw file download.
  let boundedRequests = 0;
  const boundedFetch = async (url, init) => {
    boundedRequests++;
    return fetch(url, init);
  };
  await assert.rejects(
    createGitHubSnapshotReader({ fetch: boundedFetch, maxBytes: 4 })({
      repository: pin.repository,
      folder: pin.folder,
      commit: pin.commit,
    }),
    (error) => error.kind === "too-large",
  );
  assert.equal(boundedRequests, 4);
});
