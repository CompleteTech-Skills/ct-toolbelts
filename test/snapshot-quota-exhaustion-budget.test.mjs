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
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function tree(entries) {
  const bytes = Buffer.concat(
    entries.flatMap(({ mode, path, sha }) => [
      Buffer.from(`${mode === "040000" ? "40000" : mode} ${path}\0`),
      Buffer.from(sha, "hex"),
    ]),
  );
  return { sha: objectId("tree", bytes), tree: entries, truncated: false };
}

function commitPack(bytes) {
  const header = Buffer.alloc(12);
  header.write("PACK");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(1, 8);
  const objectHeader = [0x10 | (bytes.length & 15)];
  for (let size = bytes.length >>> 4; size; size >>>= 7) {
    objectHeader[objectHeader.length - 1] |= 0x80;
    objectHeader.push(size & 127);
  }
  const pack = Buffer.concat([
    header,
    Buffer.from(objectHeader),
    deflateSync(bytes),
  ]);
  const sideband = Buffer.concat([
    Buffer.from([1]),
    pack,
    createHash("sha1").update(pack).digest(),
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    Buffer.from("0001"),
    packet("packfile\n"),
    Buffer.from((sideband.length + 4).toString(16).padStart(4, "0")),
    sideband,
    Buffer.from("0000"),
  ]);
}

const repository = "example-org/sample-skills";
const folder = "skills/sample-skill";
const files = new Map([["SKILL.md", Buffer.from("# Sample skill\n")]]);
for (let i = 1; i < 12; i++) {
  const label = String(i).padStart(2, "0");
  files.set(`note-${label}.md`, Buffer.from(`Synthetic note ${label}\n`));
}

const skill = tree(
  [...files].map(([path, bytes]) => ({
    path,
    type: "blob",
    mode: "100644",
    sha: objectId("blob", bytes),
    size: bytes.length,
  })),
);
const parent = tree([
  { path: "sample-skill", type: "tree", mode: "040000", sha: skill.sha },
]);
const root = tree([
  { path: "skills", type: "tree", mode: "040000", sha: parent.sha },
]);
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
const commitBytes = Buffer.from(
  `tree ${root.sha}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
);
const commit = objectId("commit", commitBytes);
const pin = { repository, folder, commit };
const pack = commitPack(commitBytes);
const uploadPack = `https://github.com/${repository}.git/git-upload-pack`;
const treeBase = `https://api.github.com/repos/${repository}/git/trees`;
const trees = new Map([
  [`${treeBase}/${root.sha}`, root],
  [`${treeBase}/${parent.sha}`, parent],
  [`${treeBase}/${skill.sha}?recursive=1`, skill],
]);
const treeUrls = [...trees.keys()];
const rawBase = `https://raw.githubusercontent.com/${repository}/${commit}/${folder}`;
const blobs = new Map(
  [...files].map(([path, bytes]) => [`${rawBase}/${path}`, bytes]),
);

function recordingReader(refusal) {
  const calls = [];
  const readSnapshot = createGitHubSnapshotReader({
    async fetch(url, { method, headers, body }) {
      calls.push({
        url,
        method,
        headers: new Headers(headers),
        body: body && Buffer.from(body),
      });
      if (url === uploadPack) return new Response(pack);
      if (url === refusal?.url) {
        return new Response(null, {
          status: refusal.status,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": refusal.reset,
          },
        });
      }
      if (trees.has(url)) return Response.json(trees.get(url));
      if (blobs.has(url)) return new Response(blobs.get(url));
      return new Response(null, { status: 404 });
    },
  });
  return { readSnapshot, calls };
}

function assertRequests(calls, expected) {
  const urls = calls.map(({ url }) => url);
  const hosts = urls.map((url) => new URL(url).hostname);
  const count = (host) => hosts.filter((name) => name === host).length;
  assert.deepEqual(
    {
      git: count("github.com"),
      api: count("api.github.com"),
      raw: count("raw.githubusercontent.com"),
    },
    expected,
  );
  // Only the pinned fetch and the tree walk may precede the raw reads.
  const prefix = [uploadPack, ...treeUrls.slice(0, expected.api)];
  assert.deepEqual(urls.slice(0, prefix.length), prefix);
  assert.deepEqual(
    urls.slice(prefix.length).sort(),
    expected.raw === 0 ? [] : [...blobs.keys()].sort(),
  );

  const [git] = calls;
  assert.ok(calls.every(({ headers }) => !headers.has("authorization")));
  assert.ok(calls.slice(1).every(({ method }) => method === "GET"));
  assert.equal(git.method, "POST");
  assert.equal(git.headers.get("Git-Protocol"), "version=2");
  assert.deepEqual(
    readPackets(git.body).map((p) =>
      p.kind === "data"
        ? Buffer.from(p.data).toString("utf8").trimEnd()
        : p.kind,
    ),
    [
      "command=fetch",
      "object-format=sha1",
      "delimiter",
      "no-progress",
      `want ${commit}`,
      "deepen 1",
      "filter tree:0",
      "done",
      "flush",
    ],
  );
}

async function assertStored(cached) {
  assert.deepEqual(cached.identity, pin);
  assert.deepEqual(cached.files, [...files.keys()]);
  assert.deepEqual((await readdir(cached.path)).sort(), [...files.keys()]);
  for (const [path, bytes] of files) {
    assert.deepEqual(await readFile(join(cached.path, path)), bytes, path);
  }
}

const limits = [
  { status: 403, reset: "1700000000", resetTime: "2023-11-14T22:13:20.000Z" },
  { status: 429, reset: "1800000000", resetTime: "2027-01-15T08:00:00.000Z" },
  { status: 403, reset: "1700000000s", resetTime: undefined },
  { status: 429, reset: "99999999999999", resetTime: undefined },
];

for (const [index, stage] of ["root", "parent", "recursive skill"].entries()) {
  for (const { status, reset, resetTime } of limits) {
    test(`${stage} tree returns ${status} with reset ${reset}, then the same pin recovers within budget`, async (t) => {
      const cacheRoot = await realpath(
        await mkdtemp(join(tmpdir(), "ct-quota-")),
      );
      t.after(() => rm(cacheRoot, { recursive: true, force: true }));
      const load = (readSnapshot) =>
        cacheSkillFolder({ ...pin, cacheRoot, readSnapshot });
      const refused = recordingReader({
        url: treeUrls[index],
        status,
        reset,
      });
      await assert.rejects(load(refused.readSnapshot), (error) => {
        assert.ok(error instanceof GitHubSnapshotError);
        assert.equal(error.kind, "rate-limited");
        assert.equal(error.resetTime, resetTime);
        return true;
      });
      assertRequests(refused.calls, { git: 1, api: index + 1, raw: 0 });
      assert.deepEqual(await readdir(cacheRoot), []);

      const offline = t.mock.fn(async () => {
        throw new Error("snapshot reader disabled");
      });
      await assert.rejects(load(offline), /snapshot reader disabled/);
      assert.equal(offline.mock.callCount(), 1);
      offline.mock.resetCalls();

      const retry = recordingReader();
      const filled = await load(retry.readSnapshot);
      assertRequests(retry.calls, { git: 1, api: 3, raw: 12 });
      await assertStored(filled);

      const reopened = await load(offline);
      assert.equal(offline.mock.callCount(), 0);
      assert.equal(reopened.path, filled.path);
      await assertStored(reopened);
    });
  }
}
