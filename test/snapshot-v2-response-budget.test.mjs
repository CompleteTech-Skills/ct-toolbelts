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

const TRANSPORT_LIMIT = 2 * 1024 * 1024;
const MAX_PROGRESS_PACKET = 65_500;
const MIN_PROGRESS_PACKET = 6;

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

function makeProgressPackets(totalBytes) {
  assert.equal(
    totalBytes >= MIN_PROGRESS_PACKET,
    true,
    `progress padding must be at least ${MIN_PROGRESS_PACKET} bytes`,
  );
  const chunks = [];
  let remaining = totalBytes;
  while (remaining > 0) {
    const packetLength =
      remaining <= MAX_PROGRESS_PACKET
        ? remaining
        : Math.min(MAX_PROGRESS_PACKET, remaining - MIN_PROGRESS_PACKET);
    const payloadLength = packetLength - 5;
    const payload = Buffer.alloc(payloadLength, 0x70);
    payload[payloadLength - 1] = 0x0a;
    chunks.push(sideband(2, payload));
    remaining -= packetLength;
  }
  return Buffer.concat(chunks, totalBytes);
}

function makeFixture() {
  const skillBytes = Buffer.from("synthetic budget skill\n");
  const blob = objectId("blob", skillBytes);
  const folderBody = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
  ]);
  const folderTree = objectId("tree", folderBody);
  const rootBody = Buffer.concat([
    Buffer.from("40000 skill\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nbudget fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  let size = commitBytes.length;
  const packHeader = [0x10 | (size & 15)];
  size >>>= 4;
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
  const prefix = Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${commit}\n`),
    Buffer.from("0001"),
    packet("packfile\n"),
  ]);
  const suffix = Buffer.concat([sideband(1, pack), Buffer.from("0000")]);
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
      ],
    ],
  ]);

  const buildTransport = (targetBytes) => {
    if (targetBytes === null) return Buffer.concat([prefix, suffix]);
    const padding = targetBytes - prefix.length - suffix.length;
    const built = Buffer.concat([prefix, makeProgressPackets(padding), suffix]);
    assert.equal(built.length, targetBytes);
    return built;
  };

  return {
    commit,
    commitBytes,
    skillBytes,
    suffix,
    treeListings,
    buildTransport,
  };
}

function fragmentedChunks(bytes, suffixLength) {
  const lastPacketStart = bytes.length - suffixLength;
  const cuts = new Set([
    1,
    4,
    17,
    Math.floor(bytes.length / 4),
    Math.floor(bytes.length / 2),
    Math.floor((bytes.length * 3) / 4),
    lastPacketStart - 1,
    lastPacketStart,
    lastPacketStart + 2,
    lastPacketStart + 5,
    bytes.length - 5,
    bytes.length - 4,
    bytes.length - 3,
    bytes.length - 2,
    bytes.length - 1,
  ]);
  const sorted = [...cuts]
    .filter((cut) => cut > 0 && cut < bytes.length)
    .sort((a, b) => a - b);
  const boundaries = [0, ...sorted, bytes.length];
  return boundaries
    .slice(1)
    .map((end, index) => bytes.subarray(boundaries[index], end));
}

function streamingResponse(chunks, onCancel) {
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
          if (index < chunks.length) {
            controller.enqueue(chunks[index++]);
          } else {
            controller.close();
          }
        },
        cancel() {
          onCancel?.();
        },
      },
      { highWaterMark: 0 },
    ),
  };
}

function makeFetch(fixture, uploadQueue) {
  const requests = [];
  let uploadIndex = 0;
  const fetch = async (url, init) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      const plan = uploadQueue[uploadIndex++];
      assert.ok(plan, `unexpected upload-pack call #${uploadIndex}`);
      const bytes = fixture.buildTransport(plan.targetBytes);
      const chunks =
        plan.mode === "single"
          ? [bytes]
          : fragmentedChunks(bytes, fixture.suffix.length);
      return streamingResponse(chunks, plan.onCancel);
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
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          sha: id,
          truncated: false,
          tree: entries,
        }),
      };
    }
    if (
      parsed.host === "raw.githubusercontent.com" &&
      parsed.pathname.endsWith("/SKILL.md")
    )
      return streamingResponse([fixture.skillBytes]);
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({}),
    };
  };
  return { fetch, requests };
}

const identity = (commit) => ({
  repository: "owner/repo",
  folder: "skill",
  commit,
});

function assertPinnedV2NoInfoRefs(requests, commit) {
  const uploads = requests.filter(({ url }) =>
    new URL(url).pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length > 0, true);
  for (const { init } of uploads) {
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Git-Protocol"], "version=2");
    const packets = readPackets(init.body);
    const want = packets.find(
      (item) =>
        item.kind === "data" &&
        Buffer.from(item.data).toString("ascii").startsWith("want "),
    );
    assert.equal(Buffer.from(want.data).toString("ascii"), `want ${commit}\n`);
  }
  assert.equal(
    requests.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
  );
}

test("v2 commit response enforces transport byte ceiling across single-chunk and fragmented streams", async (t) => {
  const fixture = makeFixture();
  const smallTransport = makeFetch(fixture, [
    { targetBytes: null, mode: "single" },
  ]);
  const baseline = await createGitHubSnapshotReader({
    fetch: smallTransport.fetch,
  })(identity(fixture.commit));
  assertPinnedV2NoInfoRefs(smallTransport.requests, fixture.commit);

  for (const mode of ["single", "fragmented"]) {
    await t.test(
      `accepts response one byte below limit (${mode})`,
      async () => {
        const transport = makeFetch(fixture, [
          { targetBytes: TRANSPORT_LIMIT - 1, mode },
        ]);
        const snapshot = await createGitHubSnapshotReader({
          fetch: transport.fetch,
        })(identity(fixture.commit));
        assert.deepEqual(snapshot, baseline);
        assertPinnedV2NoInfoRefs(transport.requests, fixture.commit);
      },
    );

    await t.test(`accepts response exactly at limit (${mode})`, async () => {
      const transport = makeFetch(fixture, [
        { targetBytes: TRANSPORT_LIMIT, mode },
      ]);
      const snapshot = await createGitHubSnapshotReader({
        fetch: transport.fetch,
      })(identity(fixture.commit));
      assert.deepEqual(snapshot, baseline);
      assertPinnedV2NoInfoRefs(transport.requests, fixture.commit);
    });

    await t.test(
      `rejects response one byte above limit and recovers (${mode})`,
      async () => {
        let canceled = false;
        const transport = makeFetch(fixture, [
          {
            targetBytes: TRANSPORT_LIMIT + 1,
            mode,
            onCancel: () => {
              canceled = true;
            },
          },
          { targetBytes: null, mode: "single" },
        ]);
        const reader = createGitHubSnapshotReader({ fetch: transport.fetch });
        await assert.rejects(
          reader(identity(fixture.commit)),
          (error) =>
            error instanceof GitHubSnapshotError &&
            error.kind === "too-large" &&
            error.message === "Git commit transport exceeds limit",
        );
        assert.equal(canceled, true);
        assert.equal(transport.requests.length, 1);
        assertPinnedV2NoInfoRefs(transport.requests, fixture.commit);

        const recovered = await reader(identity(fixture.commit));
        assert.deepEqual(recovered, baseline);
        assertPinnedV2NoInfoRefs(transport.requests, fixture.commit);
      },
    );
  }
});
