import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import { packet } from "../packages/connectors/src/git-protocol.ts";

function sideband(channel, payload) {
  const body = Buffer.concat([Buffer.from([channel]), payload]);
  const length = (body.length + 4).toString(16).padStart(4, "0");
  return Buffer.concat([Buffer.from(length, "ascii"), body]);
}

function wirePack(bytes) {
  let size = bytes.length;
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
    deflateSync(bytes),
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

function twelveFileFixture() {
  const object = (type, body) =>
    createHash("sha1")
      .update(`${type} ${body.length}\0`)
      .update(body)
      .digest("hex");
  const files = Array.from({ length: 12 }, (_, index) => {
    const name =
      index === 0 ? "SKILL.md" : `file-${String(index).padStart(2, "0")}.md`;
    const body = Buffer.from(`synthetic skill file ${index}\n`);
    return { name, body, sha: object("blob", body) };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const rawBlobs = new Map(
    files.map((file) => [`skills/sample-skill/${file.name}`, file.body]),
  );
  const treeBody = (entries) =>
    Buffer.concat(
      entries.flatMap((entry) => [
        Buffer.from(
          `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.path}\0`,
        ),
        Buffer.from(entry.sha, "hex"),
      ]),
    );
  const skillEntries = files.map((file) => ({
    path: file.name,
    mode: "100644",
    type: "blob",
    sha: file.sha,
    size: file.body.length,
  }));
  const skillSha = object("tree", treeBody(skillEntries));
  const skillsEntries = [
    { path: "sample-skill", mode: "040000", type: "tree", sha: skillSha },
  ];
  const skillsSha = object("tree", treeBody(skillsEntries));
  const rootEntries = [
    { path: "skills", mode: "040000", type: "tree", sha: skillsSha },
  ];
  const rootSha = object("tree", treeBody(rootEntries));
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootSha}\nauthor ${author}\ncommitter ${author}\n\nsynthetic twelve-file fixture\n`,
  );
  const commit = object("commit", commitBytes);
  const trees = new Map([
    [rootSha, rootEntries],
    [skillsSha, skillsEntries],
    [skillSha, skillEntries],
  ]);

  const makePhaseTracker = () => {
    const counts = { api: 0, git: 0, raw: 0, other: 0 };
    const urls = [];
    const fetch = async (url, init) => {
      urls.push(url);
      const parsed = new URL(url);
      assert.equal(init.headers.authorization, undefined);
      assert.ok(!parsed.pathname.endsWith("/info/refs"));
      const makeRaw = (data, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => null },
        json: async () => {
          throw new Error("not json");
        },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(data);
            controller.close();
          },
        }),
        arrayBuffer: async () =>
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      });
      if (parsed.host === "github.com") {
        counts.git += 1;
        assert.equal(init.method, "POST");
        assert.equal(init.headers["Git-Protocol"], "version=2");
        assert.ok(parsed.pathname.endsWith("/git-upload-pack"));
        return makeRaw(wirePack(commitBytes));
      }
      if (parsed.host === "api.github.com") {
        counts.api += 1;
        assert.equal(init.method, "GET");
        const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
        assert.ok(match);
        const list = trees.get(match[1]);
        if (!list) return makeRaw(Buffer.alloc(0), 404);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ sha: match[1], truncated: false, tree: list }),
          arrayBuffer: async () => {
            throw new Error("not raw");
          },
        };
      }
      if (parsed.host === "raw.githubusercontent.com") {
        counts.raw += 1;
        assert.equal(init.method, "GET");
        const rel = parsed.pathname.split("/").slice(4).join("/");
        const body = rawBlobs.get(rel);
        if (!body) return makeRaw(Buffer.alloc(0), 404);
        return makeRaw(body);
      }
      counts.other += 1;
      throw new Error(`unexpected host: ${parsed.host}`);
    };
    return { counts, urls, fetch };
  };

  return {
    identity: {
      repository: "example-org/example-skills",
      folder: "skills/sample-skill",
      commit,
    },
    files,
    makePhaseTracker,
  };
}

async function readCachedFiles(folderPath, files) {
  const result = new Map();
  for (const relative of files) {
    const target = join(folderPath, ...relative.split("/"));
    result.set(relative, await readFile(target));
  }
  return result;
}

test("12-file skill meets API budget on cold load and warm cache reuse, and works disconnected", async (t) => {
  const fixture = twelveFileFixture();
  const tempDir = await mkdtemp(join(tmpdir(), "warm-snapshot-budget-"));
  const cacheRoot = await realpath(tempDir);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const cold = fixture.makePhaseTracker();
  const coldResult = await cacheSkillFolder({
    ...fixture.identity,
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({ fetch: cold.fetch }),
  });

  assert.equal(coldResult.files.length, 12);
  assert.deepEqual(
    coldResult.files,
    fixture.files.map((file) => file.name),
  );
  assert.ok(
    cold.counts.api <= 3,
    `expected cold API count <= 3, got ${cold.counts.api}`,
  );
  assert.equal(cold.counts.git, 1);
  assert.equal(cold.counts.raw, 12);
  assert.equal(cold.counts.other, 0);

  const coldBytes = await readCachedFiles(coldResult.path, coldResult.files);
  for (const file of fixture.files) {
    assert.deepEqual(coldBytes.get(file.name), file.body);
  }

  // Second load through a newly constructed snapshot reader over the same cache root.
  const warm = fixture.makePhaseTracker();
  const warmResult = await cacheSkillFolder({
    ...fixture.identity,
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({ fetch: warm.fetch }),
  });

  assert.deepEqual(warmResult, coldResult);
  assert.ok(
    warm.counts.api <= 2,
    `expected repeated API count <= 2, got ${warm.counts.api}`,
  );
  assert.equal(warm.counts.api, 0);
  assert.equal(warm.counts.git, 0);
  assert.equal(warm.counts.raw, 0);
  assert.equal(warm.counts.other, 0);

  const warmBytes = await readCachedFiles(warmResult.path, warmResult.files);
  for (const file of coldResult.files) {
    assert.deepEqual(warmBytes.get(file), coldBytes.get(file));
  }

  // Third load with the fixture source completely disconnected.
  let disconnectedCalls = 0;
  const offlineResult = await cacheSkillFolder({
    ...fixture.identity,
    cacheRoot,
    readSnapshot: createGitHubSnapshotReader({
      fetch: async () => {
        disconnectedCalls += 1;
        throw new Error("fixture source disconnected");
      },
    }),
  });

  assert.equal(disconnectedCalls, 0);
  assert.deepEqual(offlineResult, coldResult);
  const offlineBytes = await readCachedFiles(
    offlineResult.path,
    offlineResult.files,
  );
  for (const file of coldResult.files) {
    assert.deepEqual(offlineBytes.get(file), coldBytes.get(file));
  }
});
