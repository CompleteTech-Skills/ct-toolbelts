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

function fixture(label) {
  const bytes = Buffer.from(`${label}: intended file bytes\n`);
  const blob = objectId("blob", bytes);
  const treeBytes = Buffer.concat([
    Buffer.from(`100644 ${label}.txt\0`),
    Buffer.from(blob, "hex"),
  ]);
  const tree = objectId("tree", treeBytes);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBytes);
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
  const transport = Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(1, pack),
    Buffer.from("0000"),
  ]);
  return { label, bytes, blob, tree, treeBytes, commit, transport };
}

function responseFromStream(stream) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    arrayBuffer: async () => new ArrayBuffer(0),
    body: stream,
  };
}

function completeResponse(bytes, onComplete = () => {}) {
  return responseFromStream(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
        onComplete();
      },
    }),
  );
}

function treeResponse(sha, tree) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ sha, truncated: false, tree }),
  };
}

const identity = (commit) => ({
  repository: "owner/repo",
  folder: ".",
  commit,
});

function requestedCommit(body) {
  const want = readPackets(body).find(
    (item) =>
      item.kind === "data" &&
      Buffer.from(item.data).toString("ascii").startsWith("want "),
  );
  assert.ok(want, "upload-pack request includes a want line");
  return Buffer.from(want.data).toString("ascii").slice(5).trim();
}

test("concurrent v2 reads isolate an interrupted pack and recover the pinned commit", async () => {
  const interrupted = fixture("interrupted");
  const successful = fixture("successful");
  const fixtures = new Map([
    [interrupted.commit, interrupted],
    [successful.commit, successful],
  ]);
  let successfulPackFinished;
  const successfulFinished = new Promise((resolve) => {
    successfulPackFinished = resolve;
  });
  const exchanges = [];
  const treeCommits = [];
  let interruptedUploads = 0;

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    const exchange = { url, method: init.method, headers: init.headers };
    exchanges.push(exchange);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      const commit = requestedCommit(init.body);
      exchange.commit = commit;
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      const data = fixtures.get(commit);
      assert.ok(data, "request is pinned to a fixture commit");
      if (commit === interrupted.commit && interruptedUploads++ === 0) {
        let delivered = false;
        return responseFromStream(
          new ReadableStream({
            async pull(controller) {
              if (!delivered) {
                delivered = true;
                controller.enqueue(data.transport.subarray(0, 19));
                return;
              }
              await successfulFinished;
              controller.error(new Error("synthetic interrupted pack stream"));
            },
          }),
        );
      }
      return completeResponse(data.transport, () => {
        if (commit === successful.commit) successfulPackFinished();
      });
    }

    assert.equal(init.method, "GET");
    const data = [...fixtures.values()].find((item) =>
      parsed.pathname.endsWith(`/git/trees/${item.tree}`),
    );
    if (data) {
      treeCommits.push(data.commit);
      return treeResponse(data.tree, [
        {
          path: `${data.label}.txt`,
          mode: "100644",
          type: "blob",
          sha: data.blob,
          size: data.bytes.length,
        },
      ]);
    }
    for (const item of fixtures.values()) {
      if (
        parsed.host === "raw.githubusercontent.com" &&
        parsed.pathname.endsWith(`/${item.label}.txt`)
      )
        return completeResponse(item.bytes);
    }
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({}),
    };
  };

  const read = createGitHubSnapshotReader({ fetch });
  const failedRead = read(identity(interrupted.commit));
  const successfulRead = read(identity(successful.commit));
  const [failed, completed] = await Promise.allSettled([
    failedRead,
    successfulRead,
  ]);

  assert.equal(failed.status, "rejected");
  assert.equal(failed.reason.kind, "bad-response");
  assert.equal(completed.status, "fulfilled");
  assert.deepEqual(
    completed.value.entries.map(({ path, bytes }) => [path, bytes]),
    [["successful.txt", successful.bytes]],
  );
  assert.deepEqual(treeCommits, [successful.commit]);

  const retried = await read(identity(interrupted.commit));
  assert.deepEqual(
    retried.entries.map(({ path, bytes }) => [path, bytes]),
    [["interrupted.txt", interrupted.bytes]],
  );
  assert.deepEqual(treeCommits, [successful.commit, interrupted.commit]);

  const uploads = exchanges.filter(({ url }) =>
    new URL(url).pathname.endsWith("/git-upload-pack"),
  );
  assert.deepEqual(
    uploads.map(({ method, headers, commit }) => [
      method,
      headers["Git-Protocol"],
      commit,
    ]),
    [
      ["POST", "version=2", interrupted.commit],
      ["POST", "version=2", successful.commit],
      ["POST", "version=2", interrupted.commit],
    ],
  );
  assert.equal(
    exchanges.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
  );
});
