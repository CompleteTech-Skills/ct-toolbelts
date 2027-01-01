import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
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

function makeTransport(commitBytes, commit) {
  let size = commitBytes.length;
  const header = [0x10 | (size & 15)];
  size >>>= 4;
  if (size) header[0] |= 0x80;
  while (size) {
    let byte = size & 127;
    size >>>= 7;
    if (size) byte |= 128;
    header.push(byte);
  }
  const pack = Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    Buffer.from(header),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
  return Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${commit}\n`),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(1, pack),
    Buffer.from("0000"),
  ]);
}

function response(bytes) {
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
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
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

function makeFixture(targetName, wide = true) {
  const bytes = Buffer.from(`synthetic ${targetName} skill\n`);
  const blob = objectId("blob", bytes);
  const skillBody = treeBody([{ path: "SKILL.md", mode: "100644", sha: blob }]);
  const skillTree = objectId("tree", skillBody);
  const targetEntry = {
    path: targetName,
    mode: "040000",
    type: "tree",
    sha: skillTree,
  };
  const targetNames = wide
    ? [
        ...Array.from(
          { length: 24 },
          (_, index) => `item-${String(index).padStart(2, "0")}`,
        ),
        targetName,
      ].sort()
    : [targetName];
  const skillsEntries = targetNames.map((name) =>
    name === targetName
      ? targetEntry
      : {
          path: name,
          mode: "040000",
          type: "tree",
          sha: objectId("tree", Buffer.from(`unrelated ${name}`)),
        },
  );
  const skillsBody = treeBody(skillsEntries);
  const skillsTree = objectId("tree", skillsBody);
  const rootEntries = wide
    ? [
        ...Array.from({ length: 24 }, (_, index) => {
          const name = `repo-${String(index).padStart(2, "0")}`;
          return {
            path: name,
            mode: "040000",
            type: "tree",
            sha: objectId("tree", Buffer.from(`unrelated ${name}`)),
          };
        }),
        { path: "skills", mode: "040000", type: "tree", sha: skillsTree },
      ].sort((a, b) => a.path.localeCompare(b.path, "en"))
    : [{ path: "skills", mode: "040000", type: "tree", sha: skillsTree }];
  const rootBody = treeBody(rootEntries);
  const rootTree = objectId("tree", rootBody);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nwide tree fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  const listings = new Map([
    [rootTree, rootEntries],
    [skillsTree, skillsEntries],
    [
      skillTree,
      [
        {
          path: "SKILL.md",
          mode: "100644",
          type: "blob",
          sha: blob,
          size: bytes.length,
        },
      ],
    ],
  ]);
  return {
    commit,
    bytes,
    transport: makeTransport(commitBytes, commit),
    listings,
    rootTree,
    skillsTree,
    skillTree,
    targetName,
  };
}

function makeFetch(fixtures) {
  const requests = [];
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    requests.push({ parsed, init });
    const fixture = [...fixtures.values()].find((item) => {
      if (
        parsed.pathname.endsWith(
          `/${item.commit}/skills/${item.targetName}/SKILL.md`,
        )
      )
        return true;
      if (parsed.pathname.endsWith("/git-upload-pack"))
        return Buffer.from(init.body ?? []).includes(Buffer.from(item.commit));
      const treeId = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/)?.[1];
      return treeId !== undefined && item.listings.has(treeId);
    });
    assert.ok(fixture, `unexpected request ${parsed}`);
    if (parsed.pathname.endsWith("/git-upload-pack")) {
      assert.equal(init.method, "POST");
      return response(fixture.transport);
    }
    const match = parsed.pathname.match(/\/git\/trees\/([a-f0-9]+)$/);
    if (match) {
      const id = match[1];
      const entries = fixture.listings.get(id);
      assert.ok(entries, `reader requested unrelated tree ${id}`);
      const tree = parsed.searchParams.has("recursive")
        ? entries.flatMap((entry) =>
            entry.type === "tree"
              ? entry.sha === fixture.skillTree
                ? [
                    { ...entry, path: entry.path },
                    ...fixture.listings.get(entry.sha).map((child) => ({
                      ...child,
                      path: `${entry.path}/${child.path}`,
                    })),
                  ]
                : []
              : [entry],
          )
        : entries;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ sha: id, truncated: false, tree }),
      };
    }
    if (parsed.host === "raw.githubusercontent.com")
      return response(fixture.bytes);
    assert.fail(`unexpected request ${parsed}`);
  };
  return { fetch, requests };
}

function assertPinnedProtocolV2(requests, commit) {
  const uploads = requests.filter(({ parsed }) =>
    parsed.pathname.endsWith("/git-upload-pack"),
  );
  assert.equal(uploads.length, 1);
  const { init } = uploads[0];
  assert.equal(init.headers["Git-Protocol"], "version=2");
  const want = readPackets(init.body).find(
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

test("wide complete ancestors read only the chosen skill and retain verified offline cache data", async (t) => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "snapshot-wide-ancestor-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const fixtures = new Map([
    ["skills/aaa-target", makeFixture("aaa-target")],
    ["skills/zzz-target", makeFixture("zzz-target")],
    ["skills/only-skill", makeFixture("only-skill", false)],
  ]);
  const transport = makeFetch(fixtures);
  const reader = createGitHubSnapshotReader({ fetch: transport.fetch });

  for (const [folder, fixture] of fixtures) {
    const requestsBefore = transport.requests.length;
    const identity = {
      repository: "owner/repo",
      folder,
      commit: fixture.commit,
    };
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: reader,
    });
    assert.deepEqual(cached.files, ["SKILL.md"]);
    assert.equal(cached.identity.commit, fixture.commit);
    assert.equal(
      createHash("sha256")
        .update(await readFile(join(cached.path, "SKILL.md")))
        .digest("hex"),
      createHash("sha256").update(fixture.bytes).digest("hex"),
    );
    assertPinnedProtocolV2(
      transport.requests.slice(requestsBefore),
      fixture.commit,
    );

    const trees = transport.requests
      .slice(requestsBefore)
      .filter(({ parsed }) => /\/git\/trees\//.test(parsed.pathname));
    assert.deepEqual(
      trees.map(({ parsed }) => ({
        sha: parsed.pathname.split("/").at(-1),
        recursive: parsed.searchParams.has("recursive"),
      })),
      [
        { sha: fixture.rootTree, recursive: false },
        { sha: fixture.skillsTree, recursive: false },
        { sha: fixture.skillTree, recursive: true },
      ],
    );
    const raw = transport.requests
      .slice(requestsBefore)
      .filter(({ parsed }) => parsed.host === "raw.githubusercontent.com");
    assert.equal(raw.length, 1);
    assert.ok(
      raw[0].parsed.pathname.endsWith(
        `/${fixture.commit}/skills/${fixture.targetName}/SKILL.md`,
      ),
    );
  }

  const offlineCalls = transport.requests.length;
  const offline = createGitHubSnapshotReader({
    fetch: async () =>
      assert.fail("cached folder unexpectedly fetched while reopening offline"),
  });
  const small = fixtures.get("skills/only-skill");
  const reopened = await cacheSkillFolder({
    repository: "owner/repo",
    folder: "skills/only-skill",
    commit: small.commit,
    cacheRoot,
    readSnapshot: offline,
  });
  assert.deepEqual(reopened.files, ["SKILL.md"]);
  assert.equal(transport.requests.length, offlineCalls);
});
