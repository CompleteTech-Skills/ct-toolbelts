import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
} from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/dotted-sibling-skills";
const BELT_REPO = `github.com/${REPOSITORY}`;
const FOLDER_A = ".agent/skills/alpha.v1";
const FOLDER_B = ".agent/skills/alpha.v2";
const BYTES_A = Buffer.from("# Alpha v1 fixture skill\nalpha-v1-bytes\n");
const BYTES_B = Buffer.from("# Alpha v2 fixture skill\nalpha-v2-bytes\n");

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildSharedCommitSnapshots() {
  const trees = {};
  const makeTree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const blobA = gitObjectId("blob", BYTES_A);
  const blobB = gitObjectId("blob", BYTES_B);
  const treeA = makeTree([["100644", "SKILL.md", blobA]]);
  const treeB = makeTree([["100644", "SKILL.md", blobB]]);
  const skillsTree = makeTree([
    ["40000", "alpha.v1", treeA],
    ["40000", "alpha.v2", treeB],
  ]);
  const agentTree = makeTree([["40000", "skills", skillsTree]]);
  const rootTree = makeTree([["40000", ".agent", agentTree]]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic dotted siblings\n`,
  );
  const commit = gitObjectId("commit", commitBytes);
  const git = { commit: commitBytes.toString("base64"), trees };

  const makeSnapshot = (folder, bytes) => ({
    repository: REPOSITORY,
    folder,
    commit,
    complete: true,
    git: { commit: git.commit, trees: { ...git.trees } },
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: new Uint8Array(bytes),
      },
    ],
  });

  return {
    commit,
    byFolder: new Map([
      [FOLDER_A, makeSnapshot(FOLDER_A, BYTES_A)],
      [FOLDER_B, makeSnapshot(FOLDER_B, BYTES_B)],
    ]),
  };
}

function skillEntry(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: BELT_REPO,
    path,
    commit,
  };
}

function beltText({ name, version, items }) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      description: "Offline fixture belt with dotted sibling skill folders.",
      license: "CC-BY-4.0",
      tasks: ["trace dotted sibling paths"],
      category: "testing-and-quality",
      items,
    },
    null,
    2,
  );
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function readEntryBelt(entry) {
  const parsed = readBelt(entry.text, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.belt;
}

async function createSandbox(t, label) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `ct-skill-path-update-fork-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("dotted sibling skill folders survive update and save-as-new into exact reverse-order lookup", async (t) => {
  const root = await createSandbox(t, "roundtrip");
  const { commit, byFolder } = buildSharedCommitSnapshots();

  let tick = 0;
  const library = openBeltLibrary({
    root: join(root, "library"),
    read: readForLibrary,
    now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++)),
  });

  const initialSkill = skillEntry("alpha-v1", FOLDER_A, commit);
  const siblingSkill = skillEntry("alpha-v2", FOLDER_B, commit);
  const stored = await library.put(
    beltText({
      name: "dotted-siblings",
      version: "1.0.0",
      items: [initialSkill],
    }),
    "saved",
  );
  assert.equal(stored.status, "stored");

  const loadedEntry = await library.get(stored.entry.id);
  assert.ok(loadedEntry);
  const loadedBelt = readEntryBelt(loadedEntry);
  assert.deepEqual(
    loadedBelt.items.map((item) => item.path),
    [FOLDER_A],
  );

  const offer = offerDistinctBeltUpdate(loadedEntry, loadedBelt, [
    siblingSkill,
  ]);
  assert.ok(offer);
  assert.ok(offer.choices.includes("update"));
  assert.ok(offer.choices.includes("save-as-new"));
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(
    offer.items.map((item) => item.path),
    [FOLDER_A, FOLDER_B],
  );

  const forkPreview = beltUpdateDestination(
    offer,
    loadedBelt,
    "dotted-siblings-fork",
  );
  const updatePreview = beltUpdateDestination(offer, loadedBelt);
  assert.deepEqual(
    readBelt(forkPreview.text, "portable").belt.items.map((item) => item.path),
    [FOLDER_A, FOLDER_B],
  );
  assert.deepEqual(
    readBelt(updatePreview.text, "portable").belt.items.map(
      (item) => item.path,
    ),
    [FOLDER_A, FOLDER_B],
  );

  const savedResult = await answerBeltUpdate({
    offer,
    belt: loadedBelt,
    answer: { choice: "save-as-new", name: "dotted-siblings-fork" },
    library,
  });
  assert.equal(savedResult.status, "saved");

  const updatedResult = await answerBeltUpdate({
    offer,
    belt: loadedBelt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updatedResult.status, "updated");

  const cases = [
    {
      label: "save-as-new",
      entry: savedResult.entry,
      expectedName: "dotted-siblings-fork",
      expectedVersion: "1.0.0",
    },
    {
      label: "update",
      entry: updatedResult.entry,
      expectedName: "dotted-siblings",
      expectedVersion: "1.1.0",
    },
  ];

  for (const { label, entry, expectedName, expectedVersion } of cases) {
    await t.test(
      `${label} document keeps both paths and resolves in reverse order`,
      async () => {
        const parsedBelt = readEntryBelt(entry);
        assert.equal(parsedBelt.name, expectedName);
        assert.equal(parsedBelt.version, expectedVersion);
        assert.deepEqual(
          parsedBelt.items.map((item) => item.path),
          [FOLDER_A, FOLDER_B],
        );

        const reversed = [...parsedBelt.items].reverse();
        assert.deepEqual(
          reversed.map((item) => item.path),
          [FOLDER_B, FOLDER_A],
        );

        const reads = [];
        const cacheRoot = join(root, `cache-${label}`);
        const readSnapshot = async (identity) => {
          reads.push(identity.folder);
          const snapshot = byFolder.get(identity.folder);
          assert.ok(snapshot, `unexpected folder lookup: ${identity.folder}`);
          assert.equal(identity.commit, commit);
          return snapshot;
        };

        const results = [];
        for (const item of reversed) {
          const cached = await cacheSkillFolder({
            cacheRoot,
            repository: item.repo,
            folder: item.path,
            commit: item.commit,
            readSnapshot,
          });
          results.push(cached);
        }

        assert.deepEqual(reads, [FOLDER_B, FOLDER_A]);

        const [cachedB, cachedA] = results;
        assert.equal(cachedB.identity.repository, REPOSITORY);
        assert.equal(cachedB.identity.folder, FOLDER_B);
        assert.equal(cachedB.identity.commit, commit);
        assert.equal(
          await readFile(join(cachedB.path, "SKILL.md"), "utf8"),
          BYTES_B.toString("utf8"),
        );

        assert.equal(cachedA.identity.repository, REPOSITORY);
        assert.equal(cachedA.identity.folder, FOLDER_A);
        assert.equal(cachedA.identity.commit, commit);
        assert.equal(
          await readFile(join(cachedA.path, "SKILL.md"), "utf8"),
          BYTES_A.toString("utf8"),
        );

        assert.notEqual(cachedA.path, cachedB.path);
      },
    );
  }
});

test("noncanonical folder spellings are rejected before offline lookup", async (t) => {
  const root = await createSandbox(t, "noncanonical");
  const { commit } = buildSharedCommitSnapshots();

  // Confirm the current canonical root spelling "." stays accepted by readBelt.
  const rootBelt = readBelt(
    beltText({
      name: "root-spelling",
      version: "1.0.0",
      items: [skillEntry("root-skill", ".", commit)],
    }),
    "portable",
  );
  assert.equal(rootBelt.ok, true);
  assert.equal(rootBelt.belt.items[0].path, ".");

  const noncanonical = [
    "./",
    `./${FOLDER_A}`,
    ".agent/skills/./alpha.v1",
    ".agent/skills//alpha.v1",
    `${FOLDER_A}/`,
    ".agent/skills/../skills/alpha.v1",
  ];

  for (const folder of noncanonical) {
    await t.test(`rejects ${folder}`, async () => {
      const parsed = readBelt(
        beltText({
          name: "noncanonical-spelling",
          version: "1.0.0",
          items: [skillEntry("alpha-v1", folder, commit)],
        }),
        "portable",
      );
      assert.equal(parsed.ok, false, `expected readBelt to reject ${folder}`);

      let lookupCalls = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            cacheRoot: join(root, "cache-rejected"),
            repository: BELT_REPO,
            folder,
            commit,
            readSnapshot: async () => {
              lookupCalls += 1;
              throw new Error("readSnapshot must not be called");
            },
          }),
        /Invalid folder identity/,
      );
      assert.equal(lookupCalls, 0);
    });
  }
});
