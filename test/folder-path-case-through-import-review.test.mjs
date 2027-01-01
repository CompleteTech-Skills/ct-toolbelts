import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const repository = "example-org/case-review-skills";
const fixedNow = () => new Date("2026-12-30T12:00:00.000Z");

const revisions = [
  {
    beltName: "case-review-earlier",
    version: "1.0.0",
    skillName: "kit-one",
    folder: "skills.v1/Kit-One/examples.v2/Kit-One",
    body: Buffer.from("Earlier revision exact bytes\n"),
    message: "earlier revision fixture\n",
  },
  {
    beltName: "case-review-later",
    version: "2.0.0",
    skillName: "kit-one",
    folder: "skills.v1/kit-one/examples.v2/Kit-One",
    body: Buffer.from("Later revision exact bytes\n"),
    message: "later revision fixture\n",
  },
];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeCommitFixture(folder, body, message) {
  const trees = {};
  const root = new Map();
  let current = root;
  for (const segment of folder.split("/")) {
    const next = new Map();
    current.set(segment, next);
    current = next;
  }
  current.set("SKILL.md", body);

  function writeTree(directory) {
    const entries = [...directory.entries()]
      .map(([name, value]) => {
        const isDirectory = value instanceof Map;
        return {
          mode: isDirectory ? "40000" : "100644",
          name,
          id: isDirectory ? writeTree(value) : objectId("blob", value),
        };
      })
      .sort((left, right) => {
        const a = left.mode === "40000" ? `${left.name}/` : left.name;
        const b = right.mode === "40000" ? `${right.name}/` : right.name;
        return Buffer.compare(Buffer.from(a), Buffer.from(b));
      });
    const encoded = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", encoded);
    trees[id] = encoded.toString("base64");
    return id;
  }

  const treeId = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}`,
  );
  const commit = objectId("commit", commitBody);
  return {
    commit,
    snapshot(identity) {
      return {
        ...identity,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [
          {
            path: "SKILL.md",
            kind: "file",
            executable: false,
            bytes: body,
          },
        ],
      };
    },
  };
}

function makeBeltText({ beltName, version, skillName, folder, commit }) {
  return [
    "format_version: 1",
    `name: ${beltName}`,
    `version: ${version}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: github.com/${repository}`,
    `    path: ${folder}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function readLibraryBelt(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

async function runPreview(text) {
  return previewImport(
    { kind: "file", path: "memory://belt.yaml" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(text);
        })(),
      }),
      fetch: async () => {
        throw new Error("unexpected network fetch");
      },
    },
  );
}

test("imported folder path case is preserved across preview, library storage, and warm offline lookup", async (t) => {
  const earlier = revisions[0];
  const later = revisions[1];

  // Ensure the two paths differ only in parent casing while sharing the dotted
  // directories and identical final segment so basename comparison would mislead.
  assert.notEqual(earlier.folder, later.folder);
  assert.equal(earlier.folder.toLowerCase(), later.folder.toLowerCase());
  assert.equal(posix.basename(earlier.folder), posix.basename(later.folder));

  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-case-import-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const libraryRoot = join(tempRoot, "library");
  const cacheRoot = join(tempRoot, "cache");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readLibraryBelt,
    now: fixedNow,
  });

  const readerCalls = [];
  const storedSummaries = [];

  for (const revision of revisions) {
    const fixture = makeCommitFixture(
      revision.folder,
      revision.body,
      revision.message,
    );
    const yaml = makeBeltText({ ...revision, commit: fixture.commit });

    const preview = await runPreview(yaml);
    assert.equal(preview.status, "preview");
    if (preview.status !== "preview") return;

    assert.equal(preview.text, yaml);
    assert.equal(preview.belt.items.length, 1);
    assert.equal(preview.belt.items[0].kind, "skill");
    assert.equal(preview.belt.items[0].path, revision.folder);
    assert.equal(preview.belt.items[0].commit, fixture.commit);
    assert.deepEqual(preview.rows, [
      {
        kind: "skill",
        name: revision.skillName,
        provider: "example-org",
        repo: `github.com/${repository}`,
        path: revision.folder,
        commit: fixture.commit,
      },
    ]);

    const stored = await storeReviewedImport({
      preview,
      choice: "save",
      library,
    });
    assert.equal(stored.status, "stored");
    if (stored.status !== "stored") return;

    const reopenedLibrary = openBeltLibrary({
      root: libraryRoot,
      read: readLibraryBelt,
      now: fixedNow,
    });
    const reopenedEntry = await reopenedLibrary.get(stored.entry.id);
    assert.ok(reopenedEntry);
    assert.equal(reopenedEntry.text, yaml);

    const reparsed = readBelt(reopenedEntry.text, "portable");
    assert.equal(reparsed.ok, true);
    if (!reparsed.ok) return;
    const skillItem = reparsed.belt.items[0];
    assert.equal(skillItem.kind, "skill");
    assert.equal(skillItem.path, revision.folder);
    assert.equal(skillItem.commit, fixture.commit);

    const cached = await cacheSkillFolder({
      repository: skillItem.repo,
      folder: skillItem.path,
      commit: skillItem.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        readerCalls.push({ ...identity });
        assert.deepEqual(identity, {
          repository,
          folder: revision.folder,
          commit: fixture.commit,
        });
        return fixture.snapshot(identity);
      },
    });
    assert.deepEqual(cached.identity, {
      repository,
      folder: revision.folder,
      commit: fixture.commit,
    });
    assert.deepEqual(
      await readFile(join(cached.path, "SKILL.md")),
      revision.body,
    );

    storedSummaries.push({
      id: stored.entry.id,
      folder: revision.folder,
      commit: fixture.commit,
      body: revision.body,
      cachePath: cached.path,
    });
  }

  assert.equal(storedSummaries.length, 2);
  assert.notEqual(storedSummaries[0].commit, storedSummaries[1].commit);
  assert.notEqual(storedSummaries[0].cachePath, storedSummaries[1].cachePath);
  assert.deepEqual(
    readerCalls,
    storedSummaries.map(({ folder, commit }) => ({
      repository,
      folder,
      commit,
    })),
  );

  // Reopen the library once more and verify both stored entries coexist with
  // their exact paths before confirming warm offline reads stay isolated.
  const finalLibrary = openBeltLibrary({
    root: libraryRoot,
    read: readLibraryBelt,
    now: fixedNow,
  });
  const listed = await finalLibrary.list();
  assert.equal(listed.entries.length, 2);
  assert.deepEqual(listed.unreadable, []);

  for (const summary of storedSummaries) {
    const entry = await finalLibrary.get(summary.id);
    assert.ok(entry);
    const parsed = readBelt(entry.text, "portable");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const item = parsed.belt.items[0];
    assert.equal(item.kind, "skill");
    assert.equal(item.path, summary.folder);
    assert.equal(item.commit, summary.commit);

    const warm = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async () => {
        assert.fail("warm offline lookup must not invoke the snapshot reader");
      },
    });
    assert.deepEqual(warm.identity, {
      repository,
      folder: summary.folder,
      commit: summary.commit,
    });
    assert.equal(warm.path, summary.cachePath);
    assert.deepEqual(await readFile(join(warm.path, "SKILL.md")), summary.body);
  }
  assert.equal(readerCalls.length, 2);
});

test("malformed separator variants stop at preview without library or cache access", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-case-control-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root: join(tempRoot, "library"),
    read: readLibraryBelt,
    now: fixedNow,
  });
  const cacheRoot = join(tempRoot, "cache");
  let libraryWrites = 0;
  let cacheReads = 0;
  const guardedLibrary = {
    async put(text, origin) {
      libraryWrites += 1;
      return library.put(text, origin);
    },
  };

  for (const badPath of [
    "./skills.v1/Kit-One/examples.v2/Kit-One",
    "skills.v1//Kit-One/examples.v2/Kit-One",
    "skills.v1/./Kit-One/examples.v2/Kit-One",
    "skills.v1/Kit-One/examples.v2/Kit-One/",
  ]) {
    const yaml = makeBeltText({
      beltName: "case-review-bad",
      version: "1.0.0",
      skillName: "kit-one",
      folder: badPath,
      commit: "a".repeat(40),
    });
    const preview = await runPreview(yaml);
    assert.equal(preview.status, "invalid", `expected ${badPath} to fail`);
    if (preview.status !== "invalid") {
      await cacheSkillFolder({
        repository,
        folder: badPath,
        commit: "a".repeat(40),
        cacheRoot,
        readSnapshot: async () => {
          cacheReads += 1;
          throw new Error("cache reader must not run for malformed paths");
        },
      });
      continue;
    }
    assert.ok(
      preview.problems.some((problem) => problem.field.endsWith(".path")),
      `expected path problem for ${badPath}`,
    );

    const storeResult = await storeReviewedImport({
      preview,
      choice: "save",
      library: guardedLibrary,
    });
    assert.equal(storeResult.status, "invalid-preview");
  }

  assert.equal(libraryWrites, 0);
  assert.equal(cacheReads, 0);
  assert.deepEqual((await library.list()).entries, []);
});
