import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/dotted-handoff-fixture";

function buildSnapshot(folder, skillBytes) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const makeTree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const blob = objectId("blob", skillBytes);
  let tree = makeTree([["100644", "SKILL.md", blob]]);
  const parts = folder === "." ? [] : folder.split("/");
  for (let index = parts.length - 1; index >= 0; index -= 1)
    tree = makeTree([["40000", parts[index], tree]]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic handoff\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: new Uint8Array(skillBytes),
      },
    ],
  };
}

test("belt identities keep root and dotted folders distinct through cache handoff", async (t) => {
  const snapshots = new Map([
    [".", buildSnapshot(".", Buffer.from("# Root fixture skill\n"))],
    [
      ".agent/skills/alpha",
      buildSnapshot(
        ".agent/skills/alpha",
        Buffer.from("# Dotted folder fixture skill\n"),
      ),
    ],
  ]);
  const text = `format_version: 1
name: dotted-folder-handoff
version: 1.0.0
items:
  - kind: skill
    name: root-skill
    repo: github.com/${repository}
    path: .
    commit: ${snapshots.get(".").commit}
  - kind: skill
    name: folder-skill
    repo: github.com/${repository}
    path: .agent/skills/alpha
    commit: ${snapshots.get(".agent/skills/alpha").commit}
`;
  const parsed = readBelt(text, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const identities = parsed.belt.items.map(({ repo, path, commit }) => ({
    repository: repo,
    folder: path,
    commit,
  }));
  assert.deepEqual(
    identities.map(({ folder }) => folder),
    [".", ".agent/skills/alpha"],
  );
  assert.notEqual(identities[0].folder, identities[1].folder);
  const cachedIdentities = identities.map((identity) => ({
    ...identity,
    repository,
  }));

  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-root-dotted-handoff-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const reads = [];
  const readSnapshot = createCoalescedSnapshotReader(async (identity) => {
    reads.push(identity.folder);
    const snapshot = snapshots.get(identity.folder);
    assert.ok(snapshot, `unexpected folder ${identity.folder}`);
    assert.equal(identity.commit, snapshot.commit);
    return snapshot;
  });
  const cache = (identity, reader = readSnapshot) =>
    cacheSkillFolder({ cacheRoot, ...identity, readSnapshot: reader });

  const [rootA, dottedA] = await Promise.all([
    cache(identities[0]),
    cache(identities[1]),
  ]);
  assert.deepEqual(reads.sort(), [".", ".agent/skills/alpha"]);
  assert.deepEqual(rootA.identity, cachedIdentities[0]);
  assert.deepEqual(dottedA.identity, cachedIdentities[1]);
  assert.notEqual(rootA.path, dottedA.path);
  assert.deepEqual(rootA.files, ["SKILL.md"]);
  assert.deepEqual(dottedA.files, ["SKILL.md"]);
  assert.deepEqual(
    new Uint8Array(await readFile(join(rootA.path, "SKILL.md"))),
    snapshots.get(".").entries[0].bytes,
  );
  assert.deepEqual(
    new Uint8Array(await readFile(join(dottedA.path, "SKILL.md"))),
    snapshots.get(".agent/skills/alpha").entries[0].bytes,
  );
  const offline = async () => {
    throw new Error("cached folder unexpectedly requested a snapshot");
  };
  const rootSequential = await cache(identities[0], offline);
  const dottedSequential = await cache(identities[1], offline);
  assert.deepEqual(rootSequential, rootA);
  assert.deepEqual(dottedSequential, dottedA);
  assert.deepEqual(
    await readFile(join(rootSequential.path, "SKILL.md")),
    await readFile(join(rootA.path, "SKILL.md")),
  );
  assert.deepEqual(
    await readFile(join(dottedSequential.path, "SKILL.md")),
    await readFile(join(dottedA.path, "SKILL.md")),
  );
});
