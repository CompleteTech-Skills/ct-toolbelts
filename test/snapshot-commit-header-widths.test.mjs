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

const COMMIT_LIMIT = 1024 * 1024;
const TRANSPORT_LIMIT = 2 * 1024 * 1024;
const AUTHOR = "Fixture <fixture@example.invalid> 1700000000 +0000";
const SKILL_PATH = "SKILL.md";
const SKILL_BYTES = Buffer.from(
  "# Synthetic skill\nConstant contents across commit header widths.\n",
);
const FOLDER = "skill";
const REPOSITORY = "owner/repo";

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

function encodePackObjectHeader(type, size) {
  assert.equal(Number.isSafeInteger(size) && size >= 0, true);
  let remaining = size;
  const header = [((type & 7) << 4) | (remaining & 15)];
  remaining = Math.floor(remaining / 16);
  if (remaining > 0) header[0] |= 0x80;
  while (remaining > 0) {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    header.push(byte);
  }
  return Buffer.from(header);
}

function buildSharedTrees() {
  const blob = objectId("blob", SKILL_BYTES);
  const folderBody = Buffer.concat([
    Buffer.from(`100644 ${SKILL_PATH}\0`),
    Buffer.from(blob, "hex"),
  ]);
  const folderTree = objectId("tree", folderBody);
  const rootBody = Buffer.concat([
    Buffer.from(`40000 ${FOLDER}\0`),
    Buffer.from(folderTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  const treeListings = new Map([
    [
      rootTree,
      [{ path: FOLDER, mode: "040000", type: "tree", sha: folderTree }],
    ],
    [
      folderTree,
      [
        {
          path: SKILL_PATH,
          mode: "100644",
          type: "blob",
          sha: blob,
          size: SKILL_BYTES.length,
        },
      ],
    ],
  ]);
  const expectedTrees = {
    [rootTree]: rootBody.toString("base64"),
    [folderTree]: folderBody.toString("base64"),
  };
  return { rootTree, folderTree, treeListings, expectedTrees };
}

function buildCommitMessageForSize(prefix, targetBytes, label) {
  const messageBase = `${label}\n`;
  const baseBytes = Buffer.byteLength(`${prefix}${messageBase}`, "utf8");
  assert.equal(
    targetBytes >= baseBytes + 1,
    true,
    `targetBytes ${targetBytes} is too small for prefix`,
  );
  const padBytes = targetBytes - baseBytes - 1;
  return `${messageBase}${"x".repeat(padBytes)}\n`;
}

function buildCommitFixture(shared, label, message, declaredSize = null) {
  const prefix = `tree ${shared.rootTree}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\n`;
  const commitText = `${prefix}${message}`;
  const commitBytes = Buffer.from(commitText, "utf8");
  const commit = objectId("commit", commitBytes);
  const headerSize = declaredSize ?? commitBytes.length;
  const packHeader = encodePackObjectHeader(1, headerSize);
  const pack = Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    packHeader,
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
  return {
    label,
    commit,
    commitText,
    commitBytes,
    headerSize,
    packHeader,
    transport,
  };
}

function makeStreamingResponse(bytes) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error("unexpected JSON response");
    },
    arrayBuffer: async () => bytes,
    body: new ReadableStream({
      start(controller) {
        const midpoint = Math.floor(bytes.length / 2);
        if (midpoint > 0) controller.enqueue(bytes.subarray(0, midpoint));
        controller.enqueue(bytes.subarray(midpoint));
        controller.close();
      },
    }),
  };
}

function makeTransportHarness(shared, fixturesByCommit) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      const packets = readPackets(init.body);
      const wantPacket = packets.find(
        (item) =>
          item.kind === "data" &&
          Buffer.from(item.data).toString("ascii").startsWith("want "),
      );
      assert.ok(wantPacket, "missing want packet");
      const wantCommit = Buffer.from(wantPacket.data)
        .toString("ascii")
        .slice("want ".length)
        .trim();
      const fixture = fixturesByCommit.get(wantCommit);
      if (!fixture)
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      return makeStreamingResponse(fixture.transport);
    }
    assert.equal(init.method, "GET");
    const treeMatch = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (treeMatch) {
      const id = treeMatch[1];
      const entries = shared.treeListings.get(id);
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
      parsed.pathname.endsWith(`/${FOLDER}/${SKILL_PATH}`)
    ) {
      return makeStreamingResponse(SKILL_BYTES);
    }
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({}),
    };
  };
  return { fetch, requests };
}

function assertSingleV2Fetch(requests, commit) {
  assert.equal(
    requests.some(({ url }) => new URL(url).pathname.endsWith("/info/refs")),
    false,
    "unexpected /info/refs advertisement request",
  );
  const uploads = requests.filter(({ url }) =>
    new URL(url).pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length, 1, "expected exactly one v2 fetch");
  const { init } = uploads[0];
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

function assertExpectedSnapshot(snapshot, fixture, shared) {
  assert.equal(snapshot.repository, REPOSITORY);
  assert.equal(snapshot.folder, FOLDER);
  assert.equal(snapshot.commit, fixture.commit);
  assert.equal(snapshot.complete, true);
  assert.deepEqual(
    Buffer.from(snapshot.git.commit, "base64"),
    fixture.commitBytes,
  );
  assert.deepEqual(snapshot.git.trees, shared.expectedTrees);
  assert.deepEqual(snapshot.entries, [
    {
      path: SKILL_PATH,
      kind: "file",
      bytes: SKILL_BYTES,
      executable: false,
    },
  ]);
}

test("v2 reader handles commit pack size encoding transition at 2048 bytes and multibyte messages", async (t) => {
  const shared = buildSharedTrees();
  const prefix = `tree ${shared.rootTree}\nauthor ${AUTHOR}\ncommitter ${AUTHOR}\n\n`;

  const below = buildCommitFixture(
    shared,
    "below-2048",
    buildCommitMessageForSize(prefix, 2047, "below-2048"),
  );
  const exact = buildCommitFixture(
    shared,
    "at-2048",
    buildCommitMessageForSize(prefix, 2048, "at-2048"),
  );
  const above = buildCommitFixture(
    shared,
    "above-2048",
    buildCommitMessageForSize(prefix, 2049, "above-2048"),
  );

  // Multibyte UTF-8 text: 2-byte (é), 3-byte (漢), and 4-byte (𝄞) characters.
  const multibyteSample = "café 漢字 𝄞 résumé 日本語\n";
  const multibyteMessage = `multibyte-wide\n${multibyteSample.repeat(400)}`;
  const multibyte = buildCommitFixture(
    shared,
    "multibyte-in-budget",
    multibyteMessage,
  );

  const fixtures = [below, exact, above, multibyte];

  // Confirm exact boundary sizes, pack header widths, distinct pins, and budgets.
  assert.equal(below.commitBytes.length, 2047);
  assert.equal(below.packHeader.length, 2);
  assert.equal(exact.commitBytes.length, 2048);
  assert.equal(exact.packHeader.length, 3);
  assert.equal(above.commitBytes.length, 2049);
  assert.equal(above.packHeader.length, 3);

  assert.equal(multibyte.commitBytes.length > 2048, true);
  assert.equal(
    multibyte.commitBytes.length > multibyte.commitText.length,
    true,
  );
  assert.equal(multibyte.packHeader.length, 3);

  const uniqueCommits = new Set(fixtures.map((item) => item.commit));
  assert.equal(uniqueCommits.size, fixtures.length);

  for (const fixture of fixtures) {
    assert.equal(fixture.commitBytes.length <= COMMIT_LIMIT, true);
    assert.equal(fixture.transport.length <= TRANSPORT_LIMIT, true);
  }

  const fixturesByCommit = new Map(
    fixtures.map((fixture) => [fixture.commit, fixture]),
  );

  for (const fixture of fixtures) {
    await t.test(
      `reads ${fixture.label} (${fixture.commitBytes.length} bytes, ${fixture.packHeader.length}-byte header)`,
      async () => {
        const harness = makeTransportHarness(shared, fixturesByCommit);
        const reader = createGitHubSnapshotReader({ fetch: harness.fetch });
        const snapshot = await reader({
          repository: REPOSITORY,
          folder: FOLDER,
          commit: fixture.commit,
        });
        assertExpectedSnapshot(snapshot, fixture, shared);
        assertSingleV2Fetch(harness.requests, fixture.commit);
      },
    );
  }

  await t.test(
    "repeated reads across changing header widths return each pin with one v2 fetch",
    async () => {
      const harness = makeTransportHarness(shared, fixturesByCommit);
      const reader = createGitHubSnapshotReader({ fetch: harness.fetch });
      const sequence = [below, exact, multibyte, above, below];
      let cursor = 0;
      for (const fixture of sequence) {
        const snapshot = await reader({
          repository: REPOSITORY,
          folder: FOLDER,
          commit: fixture.commit,
        });
        const stepRequests = harness.requests.slice(cursor);
        cursor = harness.requests.length;
        assertExpectedSnapshot(snapshot, fixture, shared);
        assertSingleV2Fetch(stepRequests, fixture.commit);
      }
    },
  );

  await t.test(
    "rejects mismatched pack header width at the 2048-byte transition with no follow-up reads",
    async () => {
      const mismatched = buildCommitFixture(
        shared,
        "mismatch-2047-as-2048",
        buildCommitMessageForSize(prefix, 2047, "mismatch"),
        2048,
      );
      assert.equal(mismatched.commitBytes.length, 2047);
      assert.equal(mismatched.packHeader.length, 3);
      const mismatchMap = new Map([[mismatched.commit, mismatched]]);
      const harness = makeTransportHarness(shared, mismatchMap);
      const reader = createGitHubSnapshotReader({ fetch: harness.fetch });
      await assert.rejects(
        reader({
          repository: REPOSITORY,
          folder: FOLDER,
          commit: mismatched.commit,
        }),
        (error) =>
          error instanceof GitHubSnapshotError &&
          error.kind === "bad-response" &&
          error.message === "Git commit size does not match pack",
      );
      assert.equal(harness.requests.length, 1);
      assertSingleV2Fetch(harness.requests, mismatched.commit);
    },
  );
});
