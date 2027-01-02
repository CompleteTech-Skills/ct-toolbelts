import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { createGitHubSnapshotReader } from "../packages/connectors/src/github-snapshot.ts";
import {
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const OWNER = "example-org";
const REPO = "large-repo";
const FOLDER = "skills/large-skill";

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

function encodeTree(entries) {
  return Buffer.concat(
    entries.flatMap((entry) => [
      Buffer.from(
        `${entry.mode === "040000" ? "40000" : entry.mode} ${entry.path}\0`,
      ),
      Buffer.from(entry.sha, "hex"),
    ]),
  );
}

function makePack(commitBytes) {
  let size = commitBytes.length;
  const header = [0x10 | (size & 15)];
  size >>>= 4;
  if (size) header[0] |= 0x80;
  while (size) {
    let byte = size & 0x7f;
    size >>>= 7;
    if (size) byte |= 0x80;
    header.push(byte);
  }
  return Buffer.concat([
    Buffer.from("PACK"),
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]),
    Buffer.from(header),
    deflateSync(commitBytes),
    Buffer.alloc(20),
  ]);
}

function makeV2Transport(commit, commitBytes) {
  return Buffer.concat([
    packet("shallow-info\n"),
    packet(`shallow ${commit}\n`),
    Buffer.from("0001"),
    packet("packfile\n"),
    sideband(2, Buffer.from("Counting objects: 1\n")),
    sideband(1, makePack(commitBytes)),
    Buffer.from("0000"),
  ]);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function streamingResponse(chunks) {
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
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  };
}

function makeWideSiblings(prefix, count, seed) {
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const label = String(i).padStart(3, "0");
    if (i % 3 === 0) {
      const content = Buffer.from(`sibling ${prefix} ${label} ${seed}\n`);
      entries.push({
        path: `${prefix}-file-${label}.txt`,
        mode: "100644",
        type: "blob",
        sha: objectId("blob", content),
        size: content.length,
      });
    } else {
      const childBlob = Buffer.from(`unrelated ${prefix} ${label} ${seed}\n`);
      const childTreeBody = encodeTree([
        {
          path: "README.md",
          mode: "100644",
          sha: objectId("blob", childBlob),
        },
      ]);
      entries.push({
        path: `${prefix}-dir-${label}`,
        mode: "040000",
        type: "tree",
        sha: objectId("tree", childTreeBody),
      });
    }
  }
  return entries;
}

function makeLargeRepoFixture(label, { skillOverride } = {}) {
  const fileSpecs = [
    {
      path: "SKILL.md",
      executable: false,
      content:
        skillOverride ?? `# Large Skill (${label})\n\nSynthetic fixture.\n`,
    },
    {
      path: "README.md",
      executable: false,
      content: `Readme for ${label}\n`,
    },
    {
      path: "manifest.json",
      executable: false,
      content: JSON.stringify({ fixture: label, count: 12 }) + "\n",
    },
    {
      path: "config.yaml",
      executable: false,
      content: `name: large-skill\nlabel: ${label}\n`,
    },
    {
      path: "references/overview.md",
      executable: false,
      content: `Overview reference ${label}\n`,
    },
    {
      path: "references/limits.md",
      executable: false,
      content: `Limits reference ${label}\n`,
    },
    {
      path: "references/budget.md",
      executable: false,
      content: `Budget reference ${label}\n`,
    },
    {
      path: "references/format.md",
      executable: false,
      content: `Format reference ${label}\n`,
    },
    {
      path: "scripts/run.sh",
      executable: true,
      content: `#!/bin/sh\necho "${label}"\n`,
    },
    {
      path: "scripts/check.mjs",
      executable: false,
      content: `export const label = ${JSON.stringify(label)};\n`,
    },
    {
      path: "templates/note.txt",
      executable: false,
      content: `Note template ${label}\n`,
    },
    {
      path: "templates/summary.txt",
      executable: false,
      content: `Summary template ${label}\n`,
    },
  ];
  assert.equal(fileSpecs.length, 12);

  const files = new Map();
  const dirChildren = new Map([["", []]]);
  for (const spec of fileSpecs) {
    const bytes = Buffer.from(spec.content);
    const sha = objectId("blob", bytes);
    files.set(spec.path, { bytes, sha, executable: spec.executable });
    const slash = spec.path.lastIndexOf("/");
    const parent = slash < 0 ? "" : spec.path.slice(0, slash);
    const name = slash < 0 ? spec.path : spec.path.slice(slash + 1);
    if (!dirChildren.has(parent)) dirChildren.set(parent, []);
    dirChildren.get(parent).push({
      path: name,
      mode: spec.executable ? "100755" : "100644",
      type: "blob",
      sha,
      size: bytes.length,
    });
  }

  const subDirs = [...dirChildren.keys()].filter(Boolean).sort();
  const recursiveEntries = [];
  const subDirTrees = new Map();
  for (const dir of subDirs) {
    const children = dirChildren.get(dir);
    const sha = objectId("tree", encodeTree(children));
    subDirTrees.set(dir, sha);
    dirChildren.get("").push({
      path: dir,
      mode: "040000",
      type: "tree",
      sha,
    });
  }

  const skillEntries = dirChildren.get("");
  const skillTreeSha = objectId("tree", encodeTree(skillEntries));
  for (const entry of skillEntries) recursiveEntries.push(entry);
  for (const dir of subDirs) {
    for (const child of dirChildren.get(dir)) {
      recursiveEntries.push({ ...child, path: `${dir}/${child.path}` });
    }
  }

  const skillsAncestorEntries = [
    ...makeWideSiblings("other-skill", 60, `${label}-skills`),
    {
      path: "large-skill",
      mode: "040000",
      type: "tree",
      sha: skillTreeSha,
    },
  ];
  const skillsTreeSha = objectId("tree", encodeTree(skillsAncestorEntries));

  const rootEntries = [
    ...makeWideSiblings("root-item", 60, `${label}-root`),
    {
      path: "skills",
      mode: "040000",
      type: "tree",
      sha: skillsTreeSha,
    },
  ];
  const rootTreeSha = objectId("tree", encodeTree(rootEntries));

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTreeSha}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const transport = makeV2Transport(commit, commitBytes);

  const treeResponses = new Map([
    [rootTreeSha, { direct: rootEntries, recursive: rootEntries }],
    [
      skillsTreeSha,
      { direct: skillsAncestorEntries, recursive: skillsAncestorEntries },
    ],
    [skillTreeSha, { direct: skillEntries, recursive: recursiveEntries }],
  ]);

  return {
    label,
    commit,
    commitBytes,
    transport,
    rootTreeSha,
    skillsTreeSha,
    skillTreeSha,
    treeResponses,
    files,
  };
}

function createFixtureTransport(fixtures, { gates = new Map() } = {}) {
  const byCommit = new Map(fixtures.map((f) => [f.commit.toLowerCase(), f]));
  const trees = new Map();
  const rawFiles = new Map();
  for (const fixture of fixtures) {
    for (const [sha, value] of fixture.treeResponses) {
      trees.set(sha.toLowerCase(), value);
    }
    for (const [relPath, entry] of fixture.files) {
      rawFiles.set(
        `${fixture.commit.toLowerCase()}/${FOLDER}/${relPath}`,
        entry.bytes,
      );
    }
  }

  const counts = {
    infoRefs: 0,
    pack: 0,
    apiTree: 0,
    rawFile: 0,
    other: 0,
  };
  const requests = [];
  const wantedCommits = [];

  const fetch = async (url, init) => {
    const parsed = new URL(url);
    requests.push({ url, method: init.method, headers: { ...init.headers } });
    const pathnameLower = parsed.pathname.toLowerCase();

    if (pathnameLower.endsWith("/info/refs")) {
      counts.infoRefs += 1;
      return {
        ok: false,
        status: 500,
        headers: { get: () => null },
        json: async () => ({ error: "info/refs should not be requested" }),
      };
    }

    if (
      parsed.host === "github.com" &&
      pathnameLower === `/${OWNER}/${REPO}.git/git-upload-pack`
    ) {
      counts.pack += 1;
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Git-Protocol"], "version=2");
      const packets = readPackets(init.body);
      const wantPacket = packets.find(
        (item) =>
          item.kind === "data" &&
          Buffer.from(item.data).toString("ascii").startsWith("want "),
      );
      assert.ok(wantPacket, "expected want packet in v2 request");
      const commit = Buffer.from(wantPacket.data)
        .toString("ascii")
        .slice("want ".length)
        .trim()
        .toLowerCase();
      wantedCommits.push(commit);
      const fixture = byCommit.get(commit);
      if (!fixture) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      const gate = gates.get(commit);
      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
      }
      return streamingResponse([fixture.transport]);
    }

    const treeMatch = pathnameLower.match(
      new RegExp(`^/repos/${OWNER}/${REPO}/git/trees/([a-f0-9]+)$`),
    );
    if (parsed.host === "api.github.com" && treeMatch) {
      counts.apiTree += 1;
      assert.equal(init.method, "GET");
      const sha = treeMatch[1];
      const entry = trees.get(sha);
      if (!entry) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      const recursive = parsed.searchParams.get("recursive") === "1";
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          sha,
          truncated: false,
          tree: recursive ? entry.recursive : entry.direct,
        }),
      };
    }

    if (parsed.host === "raw.githubusercontent.com") {
      counts.rawFile += 1;
      assert.equal(init.method, "GET");
      const prefix = `/${OWNER}/${REPO}/`;
      if (pathnameLower.startsWith(prefix)) {
        const rest = parsed.pathname.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash > 0) {
          const commit = rest.slice(0, slash).toLowerCase();
          const encodedFile = rest.slice(slash + 1);
          const decodedFile = encodedFile
            .split("/")
            .map(decodeURIComponent)
            .join("/");
          const bytes = rawFiles.get(`${commit}/${decodedFile}`);
          if (bytes) return streamingResponse([bytes]);
        }
      }
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
      };
    }

    counts.other += 1;
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({}),
    };
  };

  return { fetch, counts, requests, wantedCommits };
}

async function makeTempRoot(t, prefix) {
  const raw = await mkdtemp(path.join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(async () => {
    await rm(resolved, { recursive: true, force: true });
  });
  return resolved;
}

async function assertAllFilesMatch(folderPath, fixture) {
  const expectedNames = [...fixture.files.keys()].sort();
  for (const relPath of expectedNames) {
    const filePath = path.join(folderPath, ...relPath.split("/"));
    const actual = await readFile(filePath);
    assert.deepEqual(
      actual,
      fixture.files.get(relPath).bytes,
      `mismatch for ${relPath}`,
    );
  }
}

test("simultaneous cold readers with equivalent spellings share one v2 transfer and stay within 3 API calls", async (t) => {
  const fixture = makeLargeRepoFixture("cold-budget-v1");
  const gate = { started: deferred(), release: deferred() };
  const transport = createFixtureTransport([fixture], {
    gates: new Map([[fixture.commit, gate]]),
  });

  const githubReader = createGitHubSnapshotReader({ fetch: transport.fetch });
  const coalescedReader = createCoalescedSnapshotReader(githubReader);

  const rootA = await makeTempRoot(t, "ctb-coalesced-a-");
  const rootB = await makeTempRoot(t, "ctb-coalesced-b-");
  const rootC = await makeTempRoot(t, "ctb-coalesced-c-");

  const callers = [
    {
      repository: "github.com/Example-Org/Large-Repo",
      folder: FOLDER,
      commit: fixture.commit,
      cacheRoot: rootA,
    },
    {
      repository: "example-org/large-repo",
      folder: FOLDER,
      commit: fixture.commit.toUpperCase(),
      cacheRoot: rootB,
    },
    {
      repository: "github.com/example-org/large-repo",
      folder: FOLDER,
      commit: fixture.commit,
      cacheRoot: rootC,
    },
  ];

  let joined = 0;
  const allJoined = deferred();
  const readSnapshot = (identity) => {
    joined += 1;
    if (joined === callers.length) allJoined.resolve();
    return coalescedReader(identity);
  };

  const pending = callers.map((caller) =>
    cacheSkillFolder({ ...caller, readSnapshot }),
  );

  await gate.started.promise;
  await allJoined.promise;
  // Let every caller register on the coalesced in-flight promise before release.
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(transport.counts.pack, 1);
  assert.equal(transport.counts.infoRefs, 0);
  assert.equal(transport.counts.apiTree, 0);
  assert.equal(transport.counts.rawFile, 0);

  gate.release.resolve();
  const [resultA, resultB, resultC] = await Promise.all(pending);

  assert.equal(transport.counts.infoRefs, 0);
  assert.equal(transport.counts.pack, 1);
  assert.equal(transport.counts.apiTree, 3);
  assert.ok(transport.counts.apiTree <= 3);
  assert.equal(transport.counts.rawFile, 12);
  assert.equal(transport.counts.other, 0);
  assert.deepEqual(transport.wantedCommits, [fixture.commit]);

  const expectedFiles = [...fixture.files.keys()].sort();
  for (const result of [resultA, resultB, resultC]) {
    assert.deepEqual(result.identity, {
      repository: `${OWNER}/${REPO}`,
      folder: FOLDER,
      commit: fixture.commit,
    });
    assert.deepEqual(result.files, expectedFiles);
    await assertAllFilesMatch(result.path, fixture);
  }
  assert.notEqual(resultA.path, resultB.path);
  assert.notEqual(resultB.path, resultC.path);

  const countsAfterCold = { ...transport.counts };

  // Warm reopen across equivalent spellings makes zero upstream calls.
  const warmA = await cacheSkillFolder({
    repository: "example-org/large-repo",
    folder: FOLDER,
    commit: fixture.commit.toUpperCase(),
    cacheRoot: rootA,
    readSnapshot,
  });
  const warmB = await cacheSkillFolder({
    repository: "github.com/Example-Org/Large-Repo",
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot: rootB,
    readSnapshot,
  });
  assert.deepEqual(transport.counts, countsAfterCold);
  assert.equal(warmA.path, resultA.path);
  assert.equal(warmB.path, resultB.path);
  await assertAllFilesMatch(warmA.path, fixture);
  await assertAllFilesMatch(warmB.path, fixture);

  // Mutating copy A does not affect copy B or its warm reopen.
  const mutatedFile = path.join(resultA.path, "SKILL.md");
  await writeFile(mutatedFile, "tampered copy A\n");
  assert.equal(await readFile(mutatedFile, "utf8"), "tampered copy A\n");
  await assertAllFilesMatch(resultB.path, fixture);

  const warmBAfterMutation = await cacheSkillFolder({
    repository: "example-org/large-repo",
    folder: FOLDER,
    commit: fixture.commit,
    cacheRoot: rootB,
    readSnapshot,
  });
  assert.deepEqual(transport.counts, countsAfterCold);
  await assertAllFilesMatch(warmBAfterMutation.path, fixture);
});

test("different commit cannot join an in-flight read and stays within its own 3 API call budget", async (t) => {
  const fixtureA = makeLargeRepoFixture("commit-a", {
    skillOverride: "# Skill Commit A\n\nOriginal pinned revision.\n",
  });
  const fixtureB = makeLargeRepoFixture("commit-b", {
    skillOverride: "# Skill Commit B\n\nDifferent pinned revision.\n",
  });
  assert.notEqual(fixtureA.commit, fixtureB.commit);

  const gateA = { started: deferred(), release: deferred() };
  const transport = createFixtureTransport([fixtureA, fixtureB], {
    gates: new Map([[fixtureA.commit, gateA]]),
  });

  const githubReader = createGitHubSnapshotReader({ fetch: transport.fetch });
  const coalescedReader = createCoalescedSnapshotReader(githubReader);

  const rootA1 = await makeTempRoot(t, "ctb-commit-a1-");
  const rootA2 = await makeTempRoot(t, "ctb-commit-a2-");
  const rootB = await makeTempRoot(t, "ctb-commit-b-");

  const pendingA1 = cacheSkillFolder({
    repository: "github.com/Example-Org/Large-Repo",
    folder: FOLDER,
    commit: fixtureA.commit,
    cacheRoot: rootA1,
    readSnapshot: coalescedReader,
  });
  await gateA.started.promise;

  // Equivalent spelling for commit A joins the held read.
  const pendingA2 = cacheSkillFolder({
    repository: "example-org/large-repo",
    folder: FOLDER,
    commit: fixtureA.commit.toUpperCase(),
    cacheRoot: rootA2,
    readSnapshot: coalescedReader,
  });

  // Different commit B must start its own transfer and complete while A is held.
  const resultB = await cacheSkillFolder({
    repository: "example-org/large-repo",
    folder: FOLDER,
    commit: fixtureB.commit,
    cacheRoot: rootB,
    readSnapshot: coalescedReader,
  });

  assert.equal(transport.counts.infoRefs, 0);
  assert.equal(transport.counts.pack, 2);
  assert.equal(transport.counts.apiTree, 3);
  assert.equal(transport.counts.rawFile, 12);
  assert.deepEqual(
    [...transport.wantedCommits].sort(),
    [fixtureA.commit, fixtureB.commit].sort(),
  );
  await assertAllFilesMatch(resultB.path, fixtureB);

  gateA.release.resolve();
  const [resultA1, resultA2] = await Promise.all([pendingA1, pendingA2]);

  assert.equal(transport.counts.infoRefs, 0);
  assert.equal(transport.counts.pack, 2);
  assert.equal(transport.counts.apiTree, 6);
  assert.equal(transport.counts.rawFile, 24);
  assert.equal(transport.counts.other, 0);

  await assertAllFilesMatch(resultA1.path, fixtureA);
  await assertAllFilesMatch(resultA2.path, fixtureA);
  await assertAllFilesMatch(resultB.path, fixtureB);

  const countsBeforeWarm = { ...transport.counts };
  await cacheSkillFolder({
    repository: "example-org/large-repo",
    folder: FOLDER,
    commit: fixtureA.commit,
    cacheRoot: rootA1,
    readSnapshot: coalescedReader,
  });
  await cacheSkillFolder({
    repository: "github.com/example-org/large-repo",
    folder: FOLDER,
    commit: fixtureB.commit,
    cacheRoot: rootB,
    readSnapshot: coalescedReader,
  });
  assert.deepEqual(transport.counts, countsBeforeWarm);
});
