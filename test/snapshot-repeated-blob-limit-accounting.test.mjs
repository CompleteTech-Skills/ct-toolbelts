import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  GitHubSnapshotError,
  createGitHubSnapshotReader,
} from "../packages/connectors/src/github-snapshot.ts";
import {
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";

const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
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

function makeTransport(commitBytes) {
  let size = commitBytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const header = [first];
  if (size) header[0] |= 0x80;
  while (size) {
    let byte = size & 0x7f;
    size >>>= 7;
    if (size) byte |= 0x80;
    header.push(byte);
  }
  const pack = Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    Buffer.from(header),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  const sidebandBody = Buffer.concat([Buffer.from([1]), pack]);
  const sideband = Buffer.concat([
    Buffer.from((sidebandBody.length + 4).toString(16).padStart(4, "0")),
    sidebandBody,
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband,
    Buffer.from("0000"),
  ]);
}

function rawResponse(bytes) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => assert.fail("unexpected JSON response"),
    arrayBuffer: async () => bytes,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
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

function gitTreeSort(entries) {
  return [...entries].sort((a, b) => {
    const left = `${a.path}${a.type === "tree" ? "/" : ""}`;
    const right = `${b.path}${b.type === "tree" ? "/" : ""}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function buildFixture(files, repository = "example-org/sample-skills") {
  const nodes = new Map([["", { dirs: new Map(), files: [] }]]);
  const rawByPath = new Map();
  for (const file of files) {
    const parts = file.path.split("/");
    let prefix = "";
    for (const part of parts.slice(0, -1)) {
      const parent = nodes.get(prefix);
      const childPath = prefix ? `${prefix}/${part}` : part;
      if (!nodes.has(childPath))
        nodes.set(childPath, { dirs: new Map(), files: [] });
      parent.dirs.set(part, childPath);
      prefix = childPath;
    }
    nodes.get(prefix).files.push({ ...file, name: parts.at(-1) });
    rawByPath.set(`skills/sample-skill/${file.path}`, file.bytes);
  }

  const trees = new Map();
  const recursive = [];
  function materialize(path) {
    const node = nodes.get(path);
    const entries = [];
    for (const [name, childPath] of node.dirs) {
      const sha = materialize(childPath);
      entries.push({ path: name, mode: "040000", type: "tree", sha });
      recursive.push({ path: childPath, mode: "040000", type: "tree", sha });
    }
    for (const file of node.files) {
      entries.push({
        path: file.name,
        mode: file.mode ?? "100644",
        type: "blob",
        sha: objectId("blob", file.bytes),
        size: file.bytes.length,
      });
      recursive.push({
        path: file.path,
        mode: file.mode ?? "100644",
        type: "blob",
        sha: objectId("blob", file.bytes),
        size: file.bytes.length,
      });
    }
    const ordered = gitTreeSort(entries);
    const sha = objectId("tree", treeBody(ordered));
    trees.set(sha, ordered);
    return sha;
  }

  const folderTree = materialize("");
  recursive.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let rootTree = folderTree;
  for (const name of ["sample-skill", "skills"]) {
    const entries = [
      { path: name, mode: "040000", type: "tree", sha: rootTree },
    ];
    rootTree = objectId("tree", treeBody(entries));
    trees.set(rootTree, entries);
  }
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\nrepeated blob fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  const requests = [];
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    requests.push({ parsed, init });
    if (parsed.pathname.endsWith("/git-upload-pack"))
      return rawResponse(makeTransport(commitBytes));
    if (parsed.pathname.endsWith("/info/refs"))
      assert.fail("reference enumeration is forbidden");
    const treeId = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/)?.[1];
    if (treeId) {
      const isRecursive = parsed.searchParams.get("recursive") === "1";
      const tree = isRecursive ? recursive : trees.get(treeId);
      assert.ok(tree);
      return jsonResponse({ sha: treeId, truncated: false, tree });
    }
    if (parsed.host === "raw.githubusercontent.com") {
      const path = parsed.pathname
        .split("/")
        .slice(4)
        .map(decodeURIComponent)
        .join("/");
      const bytes = rawByPath.get(path);
      assert.ok(bytes, `unexpected blob path ${path}`);
      return rawResponse(bytes);
    }
    assert.fail(`unexpected request ${parsed}`);
  };
  return {
    commit,
    repository,
    folder: "skills/sample-skill",
    files,
    requests,
    fetch,
    trees,
    treeIdentity: `${rootTree}:${folderTree}:${commit}`,
  };
}

function assertPinnedV2(requests, commit) {
  const uploads = requests.filter(({ parsed }) =>
    parsed.pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].init.method, "POST");
  assert.equal(uploads[0].init.headers["Git-Protocol"], "version=2");
  const want = readPackets(uploads[0].init.body).find(
    (item) =>
      item.kind === "data" &&
      Buffer.from(item.data).toString("ascii").startsWith("want "),
  );
  assert.equal(Buffer.from(want.data).toString("ascii"), `want ${commit}\n`);
  assert.equal(
    requests.some(({ parsed }) => parsed.pathname.endsWith("/info/refs")),
    false,
  );
}

function repeatedFiles() {
  const text = Buffer.from("same shared content\n");
  const script = Buffer.from("shared script bytes\n");
  return [
    { path: "SKILL.md", bytes: text },
    { path: "copy-a.md", bytes: text },
    { path: "copy-b.md", bytes: text, mode: "100755" },
    { path: "nested/copy-c.md", bytes: text },
    { path: "nested/deeper/copy-d.md", bytes: text, mode: "100755" },
    { path: "nested/run.sh", bytes: script, mode: "100755" },
    { path: "run-copy.sh", bytes: script },
    { path: "unique.txt", bytes: Buffer.from("unique payload\n") },
  ];
}

function logicalBytes(files) {
  return files.reduce((total, file) => total + file.bytes.length, 0);
}

function assertSnapshot(snapshot, files) {
  assert.equal(snapshot.complete, true);
  assert.deepEqual(
    snapshot.entries.map((entry) => entry.path).sort(),
    files.map((file) => file.path).sort(),
  );
  const byPath = new Map(snapshot.entries.map((entry) => [entry.path, entry]));
  for (const file of files) {
    const entry = byPath.get(file.path);
    assert.deepEqual(Buffer.from(entry.bytes), file.bytes);
    assert.equal(entry.executable, file.mode === "100755");
  }
  const shared = files
    .filter((file) => file.bytes.equals(files[0].bytes))
    .map((file) => byPath.get(file.path));
  assert.equal(new Set(shared.map((entry) => entry.bytes)).size, shared.length);
  shared[0].bytes[0] ^= 0xff;
  for (const entry of shared.slice(1))
    assert.equal(entry.bytes[0], files[0].bytes[0]);
}

test("repeated blobs save raw requests while exact logical folder limits still pass", async () => {
  const files = repeatedFiles();
  const fixture = buildFixture(files);
  const uniqueBlobs = new Set(files.map((file) => objectId("blob", file.bytes)))
    .size;
  const reader = createGitHubSnapshotReader({
    fetch: fixture.fetch,
    maxFiles: files.length,
    maxBytes: logicalBytes(files),
  });
  const snapshot = await reader({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
  });

  assertSnapshot(snapshot, files);
  assertPinnedV2(fixture.requests, fixture.commit);
  assert.equal(
    fixture.requests.filter(({ parsed }) =>
      parsed.pathname.includes("/git/trees/"),
    ).length,
    3,
  );
  assert.equal(
    fixture.requests.filter(
      ({ parsed }) => parsed.host === "raw.githubusercontent.com",
    ).length,
    uniqueBlobs,
  );
  assert.ok(uniqueBlobs < files.length);
});

test("each logical limit rejects independently and a smaller valid retry succeeds", async (t) => {
  for (const limit of ["files", "bytes"]) {
    await t.test(`${limit} limit`, async () => {
      const files = repeatedFiles();
      const failing = buildFixture(files);
      const smallerFiles = files.slice(0, -1);
      const smaller = buildFixture(smallerFiles);
      assert.notEqual(failing.commit, smaller.commit);
      const maxFiles = limit === "files" ? files.length - 1 : files.length;
      const maxBytes =
        limit === "bytes" ? logicalBytes(files) - 1 : logicalBytes(files);
      const fetch = async (url, init) => {
        const parsed = new URL(url);
        let fixture;
        if (parsed.pathname.endsWith("/git-upload-pack")) {
          fixture = Buffer.from(init.body ?? []).includes(
            Buffer.from(failing.commit),
          )
            ? failing
            : smaller;
        } else if (parsed.host === "raw.githubusercontent.com") {
          fixture = parsed.pathname.includes(`/${failing.commit}/`)
            ? failing
            : smaller;
        } else {
          const treeId = parsed.pathname.match(
            /\/git\/trees\/([a-f0-9]+)$/,
          )?.[1];
          fixture = failing.trees.has(treeId) ? failing : smaller;
        }
        return fixture.fetch(url, init);
      };
      const reader = createGitHubSnapshotReader({ fetch, maxFiles, maxBytes });

      await assert.rejects(
        reader({
          repository: failing.repository,
          folder: failing.folder,
          commit: failing.commit,
        }),
        (error) =>
          error instanceof GitHubSnapshotError && error.kind === "too-large",
      );
      assert.equal(
        failing.requests.filter(
          ({ parsed }) => parsed.host === "raw.githubusercontent.com",
        ).length,
        0,
      );
      assertPinnedV2(failing.requests, failing.commit);

      const retry = await reader({
        repository: smaller.repository,
        folder: smaller.folder,
        commit: smaller.commit,
      });
      assertSnapshot(retry, smallerFiles);
      assertPinnedV2(smaller.requests, smaller.commit);
      assert.equal(
        smaller.requests.filter(
          ({ parsed }) => parsed.host === "raw.githubusercontent.com",
        ).length,
        new Set(smallerFiles.map((file) => objectId("blob", file.bytes))).size,
      );
      assert.equal(failing.requests.length, 4);
      assert.equal(
        smaller.requests.length,
        4 +
          new Set(smallerFiles.map((file) => objectId("blob", file.bytes)))
            .size,
      );
    });
  }
});

test("reordering fixture input preserves Git identity and snapshot paths", async () => {
  const files = repeatedFiles();
  const original = buildFixture(files);
  const reordered = buildFixture([...files].reverse());
  assert.equal(reordered.treeIdentity, original.treeIdentity);
  assert.equal(reordered.commit, original.commit);

  const snapshot = await createGitHubSnapshotReader({ fetch: reordered.fetch })(
    {
      repository: reordered.repository,
      folder: reordered.folder,
      commit: reordered.commit,
    },
  );
  assertSnapshot(snapshot, files);
  assertPinnedV2(reordered.requests, reordered.commit);
});
