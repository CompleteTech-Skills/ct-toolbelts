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

const MAX_PACKET_LENGTH = 0xffff;
const PACK_HEADER_LENGTH = 12;
const PACK_TRAILER_LENGTH = 20;
const TRANSPORT_LIMIT = 2 * 1024 * 1024;
const COMMIT_LIMIT = 1024 * 1024;

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function sideband(channel, bytes) {
  const body = Buffer.concat([Buffer.from([channel]), bytes]);
  const length = body.length + 4;
  assert.equal(length <= MAX_PACKET_LENGTH, true);
  return Buffer.concat([
    Buffer.from(length.toString(16).padStart(4, "0"), "ascii"),
    body,
  ]);
}

function encodeCommitObjectHeader(byteLength) {
  let remaining = byteLength;
  let first = 0x10 | (remaining & 0x0f);
  remaining >>>= 4;
  if (remaining > 0) first |= 0x80;
  const header = [first];
  while (remaining > 0) {
    let next = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining > 0) next |= 0x80;
    header.push(next);
  }
  return Buffer.from(header);
}

function buildHighEntropyMessage(targetLength) {
  const chunks = [];
  let length = 0;
  let counter = 0;
  while (length < targetLength) {
    const digest = createHash("sha256")
      .update(`synthetic-commit-block:${counter++}`)
      .digest();
    const chars = [];
    for (const byte of digest) {
      // Printable ASCII without spaces/control chars, punctuated with newlines.
      chars.push(0x21 + (byte % 94));
    }
    const line = Buffer.from(`${String.fromCharCode(...chars)}\n`, "ascii");
    chunks.push(line);
    length += line.length;
  }
  return Buffer.concat(chunks).subarray(0, targetLength);
}

function makeFolderFixture() {
  const skillBytes = Buffer.from(
    "# Synthetic skill\n\nMultipart pack check.\n",
  );
  const guideBytes = Buffer.from("Nested reference guide content.\n");
  const scriptBytes = Buffer.from("#!/bin/sh\necho ok\n");
  const skillBlob = objectId("blob", skillBytes);
  const guideBlob = objectId("blob", guideBytes);
  const scriptBlob = objectId("blob", scriptBytes);

  const nestedBody = Buffer.concat([
    Buffer.from("100644 guide.md\0"),
    Buffer.from(guideBlob, "hex"),
  ]);
  const nestedTree = objectId("tree", nestedBody);
  const folderBody = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(skillBlob, "hex"),
    Buffer.from("40000 references\0"),
    Buffer.from(nestedTree, "hex"),
    Buffer.from("100755 run.sh\0"),
    Buffer.from(scriptBlob, "hex"),
  ]);
  const folderTree = objectId("tree", folderBody);
  const rootBody = Buffer.concat([
    Buffer.from("40000 skill\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);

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
          sha: skillBlob,
          size: skillBytes.length,
        },
        { path: "references", mode: "040000", type: "tree", sha: nestedTree },
        {
          path: "run.sh",
          mode: "100755",
          type: "blob",
          sha: scriptBlob,
          size: scriptBytes.length,
        },
      ],
    ],
  ]);
  const recursiveListing = [
    ...treeListings.get(folderTree),
    {
      path: "references/guide.md",
      mode: "100644",
      type: "blob",
      sha: guideBlob,
      size: guideBytes.length,
    },
  ];
  const rawBlobs = new Map([
    ["SKILL.md", skillBytes],
    ["references/guide.md", guideBytes],
    ["run.sh", scriptBytes],
  ]);

  return {
    rootTree,
    folderTree,
    treeListings,
    recursiveListing,
    rawBlobs,
    skillBytes,
    guideBytes,
    scriptBytes,
  };
}

function makeCommitFixture(folder, message) {
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const prefix = Buffer.from(
    `tree ${folder.rootTree}\nauthor ${author}\ncommitter ${author}\n\n`,
    "utf8",
  );
  const commitBytes = Buffer.concat([
    prefix,
    Buffer.isBuffer(message) ? message : Buffer.from(message, "utf8"),
  ]);
  assert.equal(commitBytes.length < COMMIT_LIMIT, true);
  const commit = objectId("commit", commitBytes);
  const packHeader = Buffer.concat([
    Buffer.from("PACK", "ascii"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
  ]);
  assert.equal(packHeader.length, PACK_HEADER_LENGTH);
  const objectHeader = encodeCommitObjectHeader(commitBytes.length);
  const compressed = deflateSync(commitBytes);
  const packBody = Buffer.concat([packHeader, objectHeader, compressed]);
  const trailer = createHash("sha1").update(packBody).digest();
  assert.equal(trailer.length, PACK_TRAILER_LENGTH);
  const pack = Buffer.concat([packBody, trailer]);
  return {
    commit,
    commitBytes,
    packHeader,
    objectHeader,
    compressed,
    trailer,
    pack,
  };
}

function buildSinglePacketTransport(fixture) {
  assert.equal(fixture.pack.length + 5 <= MAX_PACKET_LENGTH, true);
  return Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${fixture.commit}\n`),
    Buffer.from("0001", "ascii"),
    packet("packfile\n"),
    sideband(1, fixture.pack),
    Buffer.from("0000", "ascii"),
  ]);
}

function splitBuffer(bytes, sizes) {
  const parts = [];
  let offset = 0;
  for (const size of sizes) {
    if (offset >= bytes.length) break;
    const end = Math.min(offset + size, bytes.length);
    parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  while (offset < bytes.length) {
    const end = Math.min(offset + 28_000, bytes.length);
    parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  return parts;
}

function buildMultipartTransport(
  fixture,
  { dropFinalDataPacket = false } = {},
) {
  // Split the 12-byte PACK header, varint object header, compressed bytes, and
  // 20-byte trailer across separate channel-1 packets.
  const dataParts = [
    fixture.packHeader.subarray(0, 5),
    Buffer.concat([
      fixture.packHeader.subarray(5),
      fixture.objectHeader.subarray(0, 1),
    ]),
    fixture.objectHeader.subarray(1),
    ...splitBuffer(fixture.compressed, [17, 29_000, 31_000, 27_000, 33_000]),
    fixture.trailer.subarray(0, 8),
    fixture.trailer.subarray(8),
  ].filter((part) => part.length > 0);

  assert.equal(Buffer.concat(dataParts).equals(fixture.pack), true);
  assert.equal(dataParts.length >= 9, true);

  // When simulating a missing final data portion, drop the final compressed
  // data packet along with the split trailer packets so the compressed stream
  // ends early while the closing 0000 flush remains intact.
  const usedDataParts = dropFinalDataPacket
    ? dataParts.slice(0, -3)
    : dataParts;
  const packfilePackets = [];
  usedDataParts.forEach((part, index) => {
    if (index % 2 === 0) {
      packfilePackets.push(
        sideband(2, Buffer.from(`Progress step ${index + 1}\n`, "ascii")),
      );
    }
    packfilePackets.push(sideband(1, part));
  });
  packfilePackets.push(
    sideband(2, Buffer.from("Total 1 (delta 0)\n", "ascii")),
  );

  const transport = Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${fixture.commit}\n`),
    Buffer.from("0001", "ascii"),
    packet("packfile\n"),
    ...packfilePackets,
    Buffer.from("0000", "ascii"),
  ]);
  assert.equal(transport.length < TRANSPORT_LIMIT, true);
  return { transport, dataPartCount: dataParts.length };
}

function independentStreamChunks(bytes) {
  // Cut at boundaries derived independently of pkt-line lengths so stream
  // chunks both split individual packets and span across adjacent packets.
  const pattern = [3, 7, 13, 61, 257, 1_009, 4_099, 16_381, 32_771, 2_053, 19];
  const chunks = [];
  let offset = 0;
  let step = 0;
  while (offset < bytes.length) {
    const size = pattern[step % pattern.length];
    const end = Math.min(offset + size, bytes.length);
    chunks.push(bytes.subarray(offset, end));
    offset = end;
    step += 1;
  }
  return chunks;
}

function streamingResponse(chunks) {
  let index = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    arrayBuffer: async () => Buffer.concat(chunks),
    body: new ReadableStream(
      {
        pull(controller) {
          if (index < chunks.length) controller.enqueue(chunks[index++]);
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    ),
  };
}

function makeFetch(folder, uploadPlan) {
  const requests = [];
  let uploadCalls = 0;
  let treeCalls = 0;
  let blobCalls = 0;
  const fetch = async (url, init) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      const chunks = uploadPlan[uploadCalls++];
      assert.ok(chunks, `unexpected upload-pack call #${uploadCalls}`);
      assert.equal(init.method, "POST");
      return streamingResponse(chunks);
    }
    assert.equal(init.method, "GET");
    const treeMatch = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      treeCalls += 1;
      const id = treeMatch[1];
      const listing = folder.treeListings.get(id);
      if (!listing) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      const isRecursive = parsed.searchParams.has("recursive");
      const tree =
        isRecursive && id === folder.folderTree
          ? folder.recursiveListing
          : listing;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ sha: id, truncated: false, tree }),
      };
    }
    if (parsed.host === "raw.githubusercontent.com") {
      for (const [relativePath, bytes] of folder.rawBlobs) {
        if (parsed.pathname.endsWith(`/skill/${relativePath}`)) {
          blobCalls += 1;
          return streamingResponse([bytes]);
        }
      }
    }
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
    get treeCalls() {
      return treeCalls;
    },
    get blobCalls() {
      return blobCalls;
    },
  };
}

const identity = (commit) => ({
  repository: "owner/repo",
  folder: "skill",
  commit,
});

function assertV2FetchOnly(requests, commit) {
  const uploads = requests.filter(({ url }) =>
    new URL(url).pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length > 0, true);
  for (const { init } of uploads) {
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Git-Protocol"], "version=2");
    const lines = readPackets(init.body)
      .filter((item) => item.kind === "data")
      .map((item) => Buffer.from(item.data).toString("ascii"));
    assert.equal(lines.includes("command=fetch\n"), true);
    assert.equal(lines.includes(`want ${commit}\n`), true);
    assert.equal(lines.includes("deepen 1\n"), true);
    assert.equal(lines.includes("filter tree:0\n"), true);
    assert.equal(
      lines.some((line) => line.startsWith("command=ls-refs")),
      false,
    );
  }
  assert.equal(
    requests.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
  );
}

test("v2 snapshot reader handles a large multipart commit pack and retries after a missing final data packet", async () => {
  const folder = makeFolderFixture();
  const smallCommit = makeCommitFixture(folder, "small commit fixture\n");
  const largeMessage = buildHighEntropyMessage(180_000);
  const largeCommit = makeCommitFixture(folder, largeMessage);

  // Confirm the compressed pack genuinely exceeds a single pkt-line packet.
  assert.equal(largeCommit.pack.length > MAX_PACKET_LENGTH, true);

  const smallTransport = buildSinglePacketTransport(smallCommit);
  const { transport: largeTransport, dataPartCount } =
    buildMultipartTransport(largeCommit);
  assert.equal(dataPartCount >= 9, true);

  // Confirm protocol packet framing has multiple channel-1 and channel-2 packets.
  const packets = readPackets(largeTransport);
  const channelOneCount = packets.filter(
    (item) => item.kind === "data" && item.data[0] === 1,
  ).length;
  const channelTwoCount = packets.filter(
    (item) => item.kind === "data" && item.data[0] === 2,
  ).length;
  assert.equal(channelOneCount, dataPartCount);
  assert.equal(channelTwoCount >= 5, true);

  const smallNetwork = makeFetch(folder, [[smallTransport]]);
  const smallSnapshot = await createGitHubSnapshotReader({
    fetch: smallNetwork.fetch,
  })(identity(smallCommit.commit));
  assertV2FetchOnly(smallNetwork.requests, smallCommit.commit);

  const contiguousNetwork = makeFetch(folder, [[largeTransport]]);
  const contiguousSnapshot = await createGitHubSnapshotReader({
    fetch: contiguousNetwork.fetch,
  })(identity(largeCommit.commit));
  assertV2FetchOnly(contiguousNetwork.requests, largeCommit.commit);

  const streamChunks = independentStreamChunks(largeTransport);
  assert.equal(streamChunks.length > packets.length, true);
  const fragmentedNetwork = makeFetch(folder, [streamChunks]);
  const fragmentedSnapshot = await createGitHubSnapshotReader({
    fetch: fragmentedNetwork.fetch,
  })(identity(largeCommit.commit));
  assertV2FetchOnly(fragmentedNetwork.requests, largeCommit.commit);

  assert.deepEqual(fragmentedSnapshot, contiguousSnapshot);
  assert.deepEqual(
    Buffer.from(fragmentedSnapshot.git.commit, "base64"),
    largeCommit.commitBytes,
  );
  assert.equal(fragmentedSnapshot.complete, true);
  assert.equal(fragmentedSnapshot.repository, smallSnapshot.repository);
  assert.equal(fragmentedSnapshot.folder, smallSnapshot.folder);
  assert.deepEqual(fragmentedSnapshot.git.trees, smallSnapshot.git.trees);
  assert.deepEqual(fragmentedSnapshot.entries, smallSnapshot.entries);
  assert.deepEqual(
    fragmentedSnapshot.entries.map(({ path, executable, bytes }) => [
      path,
      executable,
      bytes,
    ]),
    [
      ["SKILL.md", false, folder.skillBytes],
      ["run.sh", true, folder.scriptBytes],
      ["references/guide.md", false, folder.guideBytes],
    ],
  );

  // Missing final channel-1 data packet (with closing 0000 flush intact) fails
  // cleanly with no tree/blob requests, then a clean retry succeeds with the same reader.
  const { transport: missingFinalTransport } = buildMultipartTransport(
    largeCommit,
    { dropFinalDataPacket: true },
  );
  const retryNetwork = makeFetch(folder, [
    independentStreamChunks(missingFinalTransport),
    streamChunks,
  ]);
  const retryReader = createGitHubSnapshotReader({ fetch: retryNetwork.fetch });
  await assert.rejects(
    retryReader(identity(largeCommit.commit)),
    (error) =>
      error instanceof GitHubSnapshotError && error.kind === "bad-response",
  );
  assert.equal(retryNetwork.uploadCalls, 1);
  assert.equal(retryNetwork.treeCalls, 0);
  assert.equal(retryNetwork.blobCalls, 0);

  const retriedSnapshot = await retryReader(identity(largeCommit.commit));
  assert.deepEqual(retriedSnapshot, contiguousSnapshot);
  assert.equal(retryNetwork.uploadCalls, 2);
  assertV2FetchOnly(retryNetwork.requests, largeCommit.commit);
});
