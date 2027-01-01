import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repoA = "example-org/alpha-skills";
const repoB = "example-org/alpha_skills";
const rootFolder = ".";
const dottedFolder = "skills/guide.v2";
const noncanonicalSpellings = [
  "./",
  "./skills/guide.v2",
  "skills//guide.v2",
  "skills/./guide.v2",
  "skills/guide.v2/",
];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture(repository, tag, folderSpecs) {
  const trees = {};
  const root = { dirs: new Map(), files: new Map() };
  const allFiles = new Map();

  for (const spec of folderSpecs) {
    const skillBytes = Buffer.from(
      `---\nname: ${spec.name}\ndescription: Synthetic ${tag} fixture for ${repository} ${spec.folder}\n---\n`,
    );
    const markerBytes = Buffer.from(
      `tag=${tag}\nrepo=${repository}\nfolder=${spec.folder}\nname=${spec.name}\n`,
    );

    const prefix = spec.folder === "." ? "" : `${spec.folder}/`;
    const skillPath = `${prefix}SKILL.md`;
    const markerPath = `${prefix}references/marker.txt`;

    for (const [fullPath, bytes] of [
      [skillPath, skillBytes],
      [markerPath, markerBytes],
    ]) {
      allFiles.set(fullPath, bytes);
      const segments = fullPath.split("/");
      let node = root;
      for (const segment of segments.slice(0, -1)) {
        if (!node.dirs.has(segment)) {
          node.dirs.set(segment, { dirs: new Map(), files: new Map() });
        }
        node = node.dirs.get(segment);
      }
      node.files.set(segments.at(-1), bytes);
    }
  }

  function writeTree(node) {
    const entries = [];
    for (const [name, child] of node.dirs) {
      entries.push({ mode: "40000", name, id: writeTree(child) });
    }
    for (const [name, bytes] of node.files) {
      entries.push({ mode: "100644", name, id: objectId("blob", bytes) });
    }
    entries.sort((left, right) => {
      const a = left.mode === "40000" ? `${left.name}/` : left.name;
      const b = right.mode === "40000" ? `${right.name}/` : right.name;
      return Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    const body = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic ${repository} ${tag}\n`,
  );
  const commit = objectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const snapshots = new Map();
  for (const spec of folderSpecs) {
    const prefix = spec.folder === "." ? "" : `${spec.folder}/`;
    const entries = [...allFiles.entries()]
      .filter(
        ([fullPath]) => spec.folder === "." || fullPath.startsWith(prefix),
      )
      .map(([fullPath, bytes]) => ({
        path: spec.folder === "." ? fullPath : fullPath.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    snapshots.set(spec.folder, {
      repository: `github.com/${repository}`,
      folder: spec.folder,
      commit,
      complete: true,
      git,
      entries,
    });
  }

  return { repository, commit, snapshots };
}

function identityKey(repository, folder, commit) {
  return `${repository}\0${folder}\0${commit}`;
}

function makeBeltDocument(name, version, items) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      items: items.map((item) => ({
        kind: "skill",
        name: item.name,
        repo: `github.com/${item.repository}`,
        path: item.folder,
        commit: item.commit,
      })),
    },
    null,
    2,
  );
}

async function listRelativeFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected cache entry: ${entry.name}`);
    }
  }
  return files.sort();
}

async function verifyCachedEntries(cached, expectedSnapshot) {
  const expectedFiles = expectedSnapshot.entries.map((e) => e.path).sort();
  assert.deepEqual(await listRelativeFiles(cached.path), expectedFiles);
  assert.deepEqual(cached.files, expectedFiles);
  for (const entry of expectedSnapshot.entries) {
    const actual = await readFile(join(cached.path, ...entry.path.split("/")));
    assert.deepEqual(actual, entry.bytes);
  }
}

function parseStoredSkills(entry) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("Expected stored entry to parse");
  const skills = parsed.belt.items.filter((item) => item.kind === "skill");
  assert.equal(skills.length, parsed.belt.items.length);
  return { belt: parsed.belt, skills };
}

test("canonical folder spelling survives library replacement and offline cache lookup", async (t) => {
  const fixtureA1 = makeGitFixture(repoA, "rev1", [
    { name: "root-alpha", folder: rootFolder },
    { name: "nested-alpha", folder: dottedFolder },
  ]);
  const fixtureB1 = makeGitFixture(repoB, "rev1", [
    { name: "root-beta", folder: rootFolder },
    { name: "nested-beta", folder: dottedFolder },
  ]);
  const fixtureA2 = makeGitFixture(repoA, "rev2", [
    { name: "root-alpha-v2", folder: rootFolder },
    { name: "nested-alpha-v2", folder: dottedFolder },
  ]);
  const fixtureB2 = makeGitFixture(repoB, "rev2", [
    { name: "root-beta-v2", folder: rootFolder },
    { name: "nested-beta-v2", folder: dottedFolder },
  ]);

  const snapshotsByKey = new Map();
  for (const fixture of [fixtureA1, fixtureB1, fixtureA2, fixtureB2]) {
    for (const [folder, snapshot] of fixture.snapshots) {
      snapshotsByKey.set(
        identityKey(fixture.repository, folder, fixture.commit),
        snapshot,
      );
    }
  }

  // Revision 1: repoA supplies the root skill, repoB supplies the dotted nested skill.
  const rev1Items = [
    {
      name: "primary-root",
      repository: repoA,
      folder: rootFolder,
      commit: fixtureA1.commit,
    },
    {
      name: "primary-dotted",
      repository: repoB,
      folder: dottedFolder,
      commit: fixtureB1.commit,
    },
  ];
  // Revision 2: swap root and dotted nested skills between the similar repositories.
  const rev2Items = [
    {
      name: "swapped-dotted",
      repository: repoA,
      folder: dottedFolder,
      commit: fixtureA2.commit,
    },
    {
      name: "swapped-root",
      repository: repoB,
      folder: rootFolder,
      commit: fixtureB2.commit,
    },
  ];

  for (const origin of ["saved", "imported"]) {
    await t.test(`origin: ${origin}`, async (st) => {
      const temporary = await realpath(
        await mkdtemp(join(tmpdir(), `folder-path-lib-${origin}-`)),
      );
      st.after(() => rm(temporary, { recursive: true, force: true }));

      const libraryRoot = join(temporary, "library");
      const cacheRoot = join(temporary, "cache");
      const timestamps = [
        "2026-12-30T10:00:00.000Z",
        "2026-12-30T10:05:00.000Z",
        "2026-12-30T10:10:00.000Z",
      ];
      let clockIndex = 0;

      const openLibrary = () =>
        openBeltLibrary({
          root: libraryRoot,
          read: (text, entryOrigin) =>
            readBelt(text, entryOrigin === "saved" ? "local" : "portable"),
          now: () =>
            new Date(timestamps[Math.min(clockIndex, timestamps.length - 1)]),
        });

      const readCounts = new Map();
      const readSnapshot = async (identity) => {
        const key = identityKey(
          identity.repository,
          identity.folder,
          identity.commit,
        );
        readCounts.set(key, (readCounts.get(key) ?? 0) + 1);
        const snapshot = snapshotsByKey.get(key);
        assert.ok(snapshot, `Unexpected snapshot read for ${key}`);
        return snapshot;
      };

      const offlineReadSnapshot = async (identity) => {
        const key = identityKey(
          identity.repository,
          identity.folder,
          identity.commit,
        );
        readCounts.set(key, (readCounts.get(key) ?? 0) + 1);
        throw new Error(`Offline cache lookup must not read ${key}`);
      };

      const beltName = `swap-${origin}-belt`;
      const rev1Text = makeBeltDocument(beltName, "1.0.0", rev1Items);
      const rev2Text = makeBeltDocument(beltName, "2.0.0", rev2Items);

      // Write revision 1, then reopen library from disk.
      const lib1Writer = openLibrary();
      const stored1 = await lib1Writer.put(rev1Text, origin);
      assert.equal(stored1.status, "stored");
      if (stored1.status !== "stored") return;
      const entryId = stored1.entry.id;

      const lib1Reopened = openLibrary();
      const entry1 = await lib1Reopened.get(entryId);
      assert.ok(entry1);
      assert.equal(entry1.origin, origin);
      assert.equal(entry1.version, "1.0.0");
      assert.equal(entry1.text, rev1Text);

      const { skills: rev1Skills } = parseStoredSkills(entry1);
      const rev1Identities = rev1Skills.map((skill) => ({
        repository: skill.repo,
        folder: skill.path,
        commit: skill.commit,
      }));
      assert.deepEqual(rev1Identities, [
        {
          repository: `github.com/${repoA}`,
          folder: rootFolder,
          commit: fixtureA1.commit,
        },
        {
          repository: `github.com/${repoB}`,
          folder: dottedFolder,
          commit: fixtureB1.commit,
        },
      ]);

      // Cold cache fill for revision 1.
      for (const identity of rev1Identities) {
        const canonicalRepo = identity.repository.replace(/^github\.com\//, "");
        const key = identityKey(
          canonicalRepo,
          identity.folder,
          identity.commit,
        );
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot,
        });
        assert.deepEqual(cached.identity, {
          repository: canonicalRepo,
          folder: identity.folder,
          commit: identity.commit,
        });
        assert.equal(readCounts.get(key), 1);
        await verifyCachedEntries(cached, snapshotsByKey.get(key));
      }

      // Fresh offline cache lookup for revision 1.
      for (const identity of rev1Identities) {
        const canonicalRepo = identity.repository.replace(/^github\.com\//, "");
        const key = identityKey(
          canonicalRepo,
          identity.folder,
          identity.commit,
        );
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot: offlineReadSnapshot,
        });
        assert.deepEqual(cached.identity, {
          repository: canonicalRepo,
          folder: identity.folder,
          commit: identity.commit,
        });
        assert.equal(readCounts.get(key), 1);
        await verifyCachedEntries(cached, snapshotsByKey.get(key));
      }

      // Replace revision 1 with revision 2, then reopen library from disk.
      clockIndex += 1;
      const lib2Writer = openLibrary();
      const replaced = await lib2Writer.replaceIfUnchanged(
        entryId,
        entry1.text,
        rev2Text,
        origin,
      );
      assert.equal(replaced.status, "stored");
      if (replaced.status !== "stored") return;

      const lib2Reopened = openLibrary();
      const entry2 = await lib2Reopened.get(entryId);
      assert.ok(entry2);
      assert.equal(entry2.origin, origin);
      assert.equal(entry2.version, "2.0.0");
      assert.equal(entry2.text, rev2Text);

      const { skills: rev2Skills } = parseStoredSkills(entry2);
      const rev2Identities = rev2Skills.map((skill) => ({
        repository: skill.repo,
        folder: skill.path,
        commit: skill.commit,
      }));
      assert.deepEqual(rev2Identities, [
        {
          repository: `github.com/${repoA}`,
          folder: dottedFolder,
          commit: fixtureA2.commit,
        },
        {
          repository: `github.com/${repoB}`,
          folder: rootFolder,
          commit: fixtureB2.commit,
        },
      ]);

      // Cold cache fill for revision 2.
      for (const identity of rev2Identities) {
        const canonicalRepo = identity.repository.replace(/^github\.com\//, "");
        const key = identityKey(
          canonicalRepo,
          identity.folder,
          identity.commit,
        );
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot,
        });
        assert.deepEqual(cached.identity, {
          repository: canonicalRepo,
          folder: identity.folder,
          commit: identity.commit,
        });
        assert.equal(readCounts.get(key), 1);
        await verifyCachedEntries(cached, snapshotsByKey.get(key));
      }

      // Verify exact reader counts across all four distinct (repo, path, commit) identities.
      assert.equal(readCounts.size, 4);
      for (const count of readCounts.values()) {
        assert.equal(count, 1);
      }

      // Rejected replacements with noncanonical spellings must leave revision 2 untouched.
      clockIndex += 1;
      for (const badPath of noncanonicalSpellings) {
        const badText = makeBeltDocument(beltName, "3.0.0", [
          {
            name: "bad-path",
            repository: repoA,
            folder: badPath,
            commit: fixtureA2.commit,
          },
          rev2Items[1],
        ]);
        const libRejectWriter = openLibrary();
        const rejectedReplace = await libRejectWriter.replaceIfUnchanged(
          entryId,
          entry2.text,
          badText,
          origin,
        );
        assert.equal(
          rejectedReplace.status,
          "invalid",
          `expected replaceIfUnchanged to reject ${badPath}`,
        );
        if (rejectedReplace.status === "invalid") {
          assert.ok(
            rejectedReplace.problems.some(
              (problem) =>
                problem &&
                typeof problem === "object" &&
                typeof problem.field === "string" &&
                problem.field.endsWith(".path"),
            ),
          );
        }

        const rejectedPut = await libRejectWriter.put(badText, origin, {
          replace: true,
        });
        assert.equal(
          rejectedPut.status,
          "invalid",
          `expected put({ replace: true }) to reject ${badPath}`,
        );
      }

      // Reopen library after rejected replacements and verify revision 2 resolves unchanged offline.
      const libAfterReject = openLibrary();
      const stillEntry2 = await libAfterReject.get(entryId);
      assert.deepEqual(stillEntry2, entry2);
      const listing = await libAfterReject.list();
      assert.deepEqual(listing.unreadable, []);
      assert.equal(listing.entries.length, 1);
      assert.deepEqual(listing.entries[0], entry2);

      const { skills: finalSkills } = parseStoredSkills(stillEntry2);
      for (const skill of finalSkills) {
        const canonicalRepo = skill.repo.replace(/^github\.com\//, "");
        const key = identityKey(canonicalRepo, skill.path, skill.commit);
        const cached = await cacheSkillFolder({
          repository: skill.repo,
          folder: skill.path,
          commit: skill.commit,
          cacheRoot,
          readSnapshot: offlineReadSnapshot,
        });
        assert.deepEqual(cached.identity, {
          repository: canonicalRepo,
          folder: skill.path,
          commit: skill.commit,
        });
        assert.equal(readCounts.get(key), 1);
        await verifyCachedEntries(cached, snapshotsByKey.get(key));
      }

      // Previously cached revision 1 entries also still resolve offline without reads.
      for (const identity of rev1Identities) {
        const canonicalRepo = identity.repository.replace(/^github\.com\//, "");
        const key = identityKey(
          canonicalRepo,
          identity.folder,
          identity.commit,
        );
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot: offlineReadSnapshot,
        });
        assert.equal(readCounts.get(key), 1);
        await verifyCachedEntries(cached, snapshotsByKey.get(key));
      }

      assert.equal(readCounts.size, 4);
    });
  }
});
