import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import {
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";

const objectId = (type, bytes) =>
  createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

function sideband(channel, bytes) {
  const body = Buffer.concat([Buffer.from([channel]), bytes]);
  return Buffer.concat([
    Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"),
    body,
  ]);
}

function makeFixture() {
  const skillBytes = Buffer.from("synthetic skill\n");
  const guideBytes = Buffer.from("nested guide\n");
  const blob = objectId("blob", skillBytes);
  const guideBlob = objectId("blob", guideBytes);
  const nestedBody = Buffer.concat([
    Buffer.from("100644 guide.md\0"),
    Buffer.from(guideBlob, "hex"),
  ]);
  const nestedTree = objectId("tree", nestedBody);
  const folderBody = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
    Buffer.from("40000 references\0"),
    Buffer.from(nestedTree, "hex"),
  ]);
  const folderTree = objectId("tree", folderBody);
  const rootBody = Buffer.concat([
    Buffer.from("40000 skill\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nstream fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  let size = commitBytes.length;
  let first = 0x10 | (size & 15);
  size >>>= 4;
  const packHeader = [first];
  if (size) packHeader[0] |= 0x80;
  while (size) {
    let byte = size & 0x7f;
    size >>>= 7;
    if (size) byte |= 0x80;
    packHeader.push(byte);
  }
  const pack = Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    Buffer.from(packHeader),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  const transport = Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${commit}\n`),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(2, Buffer.from("Counting objects: 1\n")),
    sideband(1, pack),
    Buffer.from("0000"),
  ]);
  const treeListings = new Map([
    [
      rootTree,
      [{ path: "skill", mode: "040000", type: "tree", sha: folderTree }],
    ],
    [
      folderTree,
      [
        {
          path: "SKILL.md",
          mode: "100644",
          type: "blob",
          sha: blob,
          size: skillBytes.length,
        },
        { path: "references", mode: "040000", type: "tree", sha: nestedTree },
      ],
    ],
  ]);
  return {
    commit,
    commitBytes,
    skillBytes,
    guideBytes,
    transport,
    treeListings,
  };
}

function cutsForTransport(bytes) {
  const cuts = new Set([
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    bytes.length - 3,
    bytes.length - 2,
    bytes.length - 1,
  ]);
  const packets = readPackets(bytes);
  let offset = 0;
  for (const item of packets) {
    const packetLength = item.kind === "data" ? item.data.length + 4 : 4;
    cuts.add(offset + 1);
    cuts.add(offset + 3);
    cuts.add(offset + 4);
    if (item.kind === "data" && item.data.length > 1) cuts.add(offset + 5);
    offset += packetLength;
  }
  const packStart = bytes.indexOf(Buffer.from("PACK"));
  for (const inside of [1, 2, 3, 4, 5, 11, 12, 13, 14, 15, 16])
    cuts.add(packStart + inside);
  return [...cuts]
    .filter((cut) => cut > 0 && cut < bytes.length)
    .sort((a, b) => a - b);
}

function chunksAt(bytes, cuts) {
  const boundaries = [0, ...cuts, bytes.length];
  return boundaries
    .slice(1)
    .map((end, index) => bytes.subarray(boundaries[index], end));
}

function streamingResponse(chunks, { interrupt = false } = {}) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    arrayBuffer: async () => Buffer.concat(chunks),
    body: new ReadableStream({
      start(controller) {
        const emitted = interrupt
          ? chunks.slice(0, Math.min(5, chunks.length))
          : chunks;
        for (const chunk of emitted) controller.enqueue(chunk);
        if (interrupt)
          controller.error(new Error("synthetic interrupted stream"));
        else controller.close();
      },
    }),
  };
}

function makeFetch(fixture, mode) {
  const requests = [];
  let uploadCalls = 0;
  const fetch = async (url, init) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      uploadCalls += 1;
      assert.equal(init.method, "POST");
      if (mode === "interrupted-then-clean" && uploadCalls === 1)
        return streamingResponse(
          chunksAt(fixture.transport, cutsForTransport(fixture.transport)),
          { interrupt: true },
        );
      const chunks =
        mode === "contiguous"
          ? [fixture.transport]
          : chunksAt(fixture.transport, cutsForTransport(fixture.transport));
      return streamingResponse(chunks);
    }
    assert.equal(init.method, "GET");
    const treeMatch = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      const id = treeMatch[1];
      const entries = fixture.treeListings.get(id);
      if (!entries)
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      const listing = entries;
      const flattened =
        id === [...fixture.treeListings.keys()][1]
          ? [
              ...listing,
              {
                path: "references/guide.md",
                mode: "100644",
                type: "blob",
                sha: objectId("blob", fixture.guideBytes),
                size: fixture.guideBytes.length,
              },
            ]
          : listing;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          sha: id,
          truncated: false,
          tree: parsed.searchParams.has("recursive") ? flattened : listing,
        }),
      };
    }
    if (
      parsed.host === "raw.githubusercontent.com" &&
      parsed.pathname.endsWith("/SKILL.md")
    )
      return streamingResponse([fixture.skillBytes]);
    if (
      parsed.host === "raw.githubusercontent.com" &&
      parsed.pathname.endsWith("/references/guide.md")
    )
      return streamingResponse([fixture.guideBytes]);
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({}),
    };
  };
  return {
    fetch,
    requests,
    get uploadCalls() {
      return uploadCalls;
    },
  };
}

const identity = (commit) => ({
  repository: "owner/repo",
  folder: "skill",
  commit,
});

function assertPinnedV2(requests, commit) {
  const uploads = requests.filter(({ url }) =>
    new URL(url).pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length > 0, true);
  for (const { init } of uploads) {
    assert.equal(init.headers["Git-Protocol"], "version=2");
    const packets = readPackets(init.body);
    const requested = packets.find(
      (item) =>
        item.kind === "data" &&
        Buffer.from(item.data).toString("ascii").startsWith("want "),
    );
    assert.equal(
      Buffer.from(requested.data).toString("ascii"),
      `want ${commit}\n`,
    );
  }
  assert.equal(
    requests.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
  );
}

test("v2 snapshot reading is independent of streamed packet boundaries and retries cleanly", async () => {
  const data = makeFixture();
  const baselineTransport = makeFetch(data, "contiguous");
  const baseline = await createGitHubSnapshotReader({
    fetch: baselineTransport.fetch,
  })(identity(data.commit));
  assertPinnedV2(baselineTransport.requests, data.commit);

  const fragmentedTransport = makeFetch(data, "fragmented");
  const fragmented = await createGitHubSnapshotReader({
    fetch: fragmentedTransport.fetch,
  })(identity(data.commit));
  assert.deepEqual(fragmented, baseline);
  assert.deepEqual(
    fragmented.entries.map(({ path, bytes }) => [path, bytes]),
    [
      ["SKILL.md", data.skillBytes],
      ["references/guide.md", data.guideBytes],
    ],
  );
  assertPinnedV2(fragmentedTransport.requests, data.commit);

  const retryTransport = makeFetch(data, "interrupted-then-clean");
  const retryReader = createGitHubSnapshotReader({
    fetch: retryTransport.fetch,
  });
  await assert.rejects(
    retryReader(identity(data.commit)),
    (error) => error.kind === "bad-response",
  );
  const retried = await retryReader(identity(data.commit));
  assert.deepEqual(retried, baseline);
  assert.equal(retryTransport.uploadCalls, 2);
  assertPinnedV2(retryTransport.requests, data.commit);
});
