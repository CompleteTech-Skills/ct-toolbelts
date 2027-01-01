import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/dot-folders";
const cases = [
  { label: "repository root", path: ".", accepted: true },
  {
    label: "nested leading dots",
    path: ".github/skills/check",
    accepted: true,
  },
  { label: "ordinary internal dots", path: "skills/.tools", accepted: true },
  { label: "literal dot segment", path: "skills/./check", accepted: false },
  { label: "literal parent segment", path: "skills/../check", accepted: false },
  { label: "repeated separators", path: "skills//check", accepted: false },
  {
    label: "maximum length",
    path: `skills/${"a".repeat(233)}`,
    accepted: true,
  },
  {
    label: "over maximum length",
    path: `skills/${"a".repeat(234)}`,
    accepted: false,
  },
];

function listing(path) {
  return mergeListings([
    {
      source: "fixture",
      name: "check-skill",
      listingUrl: "https://fixture.invalid/check-skill",
      repo: REPO,
      path,
    },
  ])[0];
}

function gitObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function fixtureSnapshot(identity) {
  const entries = [
    {
      path: "SKILL.md",
      kind: "file",
      executable: false,
      bytes: Buffer.from("offline fixture\n"),
    },
  ];
  const blob = gitObject("blob", entries[0].bytes);
  const trees = {};
  const saveTree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  let tree = saveTree([["100644", "SKILL.md", blob]]);
  if (identity.folder !== ".") {
    for (const segment of identity.folder.split("/").reverse())
      tree = saveTree([["40000", segment, tree]]);
  }
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nfixture\n`,
  );
  return {
    ...identity,
    commit: gitObject("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

test("discovery path conversion matches readBelt and cached folder identity", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "discovered-dot-parity-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  for (const entry of cases) {
    await t.test(entry.label, async () => {
      const fixture = fixtureSnapshot({
        repository: REPO.slice("github.com/".length),
        folder: entry.path,
        commit: "",
      });
      const converted = mergeOriginToBeltDiscovery(
        listing(entry.path),
        fixture.commit,
      );
      const parsed = readBelt(
        JSON.stringify({
          format_version: 1,
          name: "discovered",
          version: "1.0.0",
          items: [
            converted.status === "converted"
              ? converted.item
              : {
                  kind: "skill",
                  name: "check-skill",
                  repo: REPO,
                  path: entry.path,
                  commit: fixture.commit,
                },
          ],
        }),
        "portable",
      );
      assert.equal(converted.status === "converted", entry.accepted);
      assert.equal(parsed.ok, entry.accepted, JSON.stringify(parsed));

      if (!entry.accepted) {
        assert.deepEqual(converted, {
          status: "unrepresentable-skill",
          field: "path",
        });
        return;
      }

      assert.equal(converted.item.path, entry.path);
      assert.equal(parsed.belt.items[0].path, entry.path);
      const identity = {
        repository: converted.item.repo.slice("github.com/".length),
        folder: converted.item.path,
        commit: converted.item.commit,
      };
      let snapshotReads = 0;
      const cached = await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: async (requested) => {
          snapshotReads += 1;
          assert.deepEqual(requested, identity);
          return { ...fixture, ...requested };
        },
      });
      assert.equal(cached.identity.folder, entry.path);
      assert.deepEqual(cached.files, ["SKILL.md"]);

      const reused = await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline cache reuse must not read a snapshot");
        },
      });
      assert.equal(snapshotReads, 1);
      assert.equal(reused.identity.folder, entry.path);
      assert.deepEqual(
        await readFile(join(reused.path, "SKILL.md"), "utf8"),
        "offline fixture\n",
      );
    });
  }
});
