import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const ROOT_DOTTED_CANONICAL_REPO = "example-org/spelling-root-dotted-fixture";
const ROOT_DOTTED_BELT_REPO = `github.com/${ROOT_DOTTED_CANONICAL_REPO}`;
const SIBLING_CANONICAL_REPO = "example-org/spelling-case-sibling-fixture";
const SIBLING_BELT_REPO = `github.com/${SIBLING_CANONICAL_REPO}`;

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function compareGitTreeEntries(a, b) {
  const keyA = a[0] === "40000" ? `${a[1]}/` : a[1];
  const keyB = b[0] === "40000" ? `${b[1]}/` : b[1];
  return Buffer.compare(Buffer.from(keyA, "utf8"), Buffer.from(keyB, "utf8"));
}

function makeFileEntry(filePath, text) {
  const bytes = Buffer.from(text, "utf8");
  return {
    path: filePath,
    kind: "file",
    executable: false,
    bytes,
    blobId: gitObjectId("blob", bytes),
  };
}

function snapshotEntries(files) {
  return files.map(({ path: p, kind, executable, bytes }) => ({
    path: p,
    kind,
    executable,
    bytes: new Uint8Array(bytes),
  }));
}

function createTreeBuilder() {
  const trees = {};
  const makeTree = (entries) => {
    const sorted = [...entries].sort(compareGitTreeEntries);
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const pickTrees = (ids) =>
    Object.fromEntries(ids.map((id) => [id, trees[id]]));
  return { makeTree, pickTrees };
}

function makeCommit(rootTree, message) {
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    commit: gitObjectId("commit", commitBody),
    commitBase64: commitBody.toString("base64"),
  };
}

function buildRootAndDottedFixture() {
  const { makeTree, pickTrees } = createTreeBuilder();
  const rootMarker = "marker:root\n";
  const dottedMarker = "marker:dotted-child\n";

  const rootFiles = [
    makeFileEntry(
      "SKILL.md",
      `---\nname: root\ndescription: Fixture for .\n---\n${rootMarker}`,
    ),
    makeFileEntry("marker.txt", rootMarker),
  ];
  const dottedFiles = [
    makeFileEntry(
      "SKILL.md",
      `---\nname: dotted-alpha\ndescription: Fixture for .agent/skills/alpha\n---\n${dottedMarker}`,
    ),
    makeFileEntry("marker.txt", dottedMarker),
  ];

  const dottedAlphaTree = makeTree(
    dottedFiles.map((entry) => ["100644", entry.path, entry.blobId]),
  );
  const dottedSkillsTree = makeTree([["40000", "alpha", dottedAlphaTree]]);
  const dottedRootTree = makeTree([["40000", "skills", dottedSkillsTree]]);
  const rootTree = makeTree([
    ...rootFiles.map((entry) => ["100644", entry.path, entry.blobId]),
    ["40000", ".agent", dottedRootTree],
  ]);

  const { commit, commitBase64 } = makeCommit(
    rootTree,
    "synthetic root and dotted fixture",
  );

  const rootAllEntries = [
    ...rootFiles,
    ...dottedFiles.map((entry) => ({
      ...entry,
      path: `.agent/skills/alpha/${entry.path}`,
    })),
  ];
  const allTreeIds = [
    rootTree,
    dottedRootTree,
    dottedSkillsTree,
    dottedAlphaTree,
  ];

  const cases = [
    {
      folder: ".",
      marker: rootMarker,
      expectedFiles: rootAllEntries.map((entry) => entry.path).sort(),
      snapshot: {
        repository: ROOT_DOTTED_BELT_REPO,
        folder: ".",
        commit,
        complete: true,
        git: { commit: commitBase64, trees: pickTrees(allTreeIds) },
        entries: snapshotEntries(rootAllEntries),
      },
    },
    {
      folder: ".agent/skills/alpha",
      marker: dottedMarker,
      expectedFiles: ["SKILL.md", "marker.txt"],
      snapshot: {
        repository: ROOT_DOTTED_BELT_REPO,
        folder: ".agent/skills/alpha",
        commit,
        complete: true,
        git: { commit: commitBase64, trees: pickTrees(allTreeIds) },
        entries: snapshotEntries(dottedFiles),
      },
    },
  ];

  return {
    canonicalRepo: ROOT_DOTTED_CANONICAL_REPO,
    beltRepo: ROOT_DOTTED_BELT_REPO,
    commit,
    cases,
    snapshots: new Map(cases.map((entry) => [entry.folder, entry.snapshot])),
  };
}

function buildCaseSiblingFixture() {
  const { makeTree, pickTrees } = createTreeBuilder();
  const lowerMarker = "marker:lower-sibling\n";
  const upperMarker = "marker:upper-sibling\n";

  const lowerFiles = [
    makeFileEntry(
      "SKILL.md",
      `---\nname: lower-alpha\ndescription: Fixture for skills/alpha\n---\n${lowerMarker}`,
    ),
    makeFileEntry("marker.txt", lowerMarker),
  ];
  const upperFiles = [
    makeFileEntry(
      "SKILL.md",
      `---\nname: upper-alpha\ndescription: Fixture for skills/Alpha\n---\n${upperMarker}`,
    ),
    makeFileEntry("marker.txt", upperMarker),
  ];

  const lowerAlphaTree = makeTree(
    lowerFiles.map((entry) => ["100644", entry.path, entry.blobId]),
  );
  const upperAlphaTree = makeTree(
    upperFiles.map((entry) => ["100644", entry.path, entry.blobId]),
  );
  const skillsTree = makeTree([
    ["40000", "Alpha", upperAlphaTree],
    ["40000", "alpha", lowerAlphaTree],
  ]);
  const rootTree = makeTree([["40000", "skills", skillsTree]]);

  const { commit, commitBase64 } = makeCommit(
    rootTree,
    "synthetic case-only sibling fixture",
  );

  const cases = [
    {
      folder: "skills/alpha",
      marker: lowerMarker,
      expectedFiles: ["SKILL.md", "marker.txt"],
      snapshot: {
        repository: SIBLING_BELT_REPO,
        folder: "skills/alpha",
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, skillsTree, lowerAlphaTree]),
        },
        entries: snapshotEntries(lowerFiles),
      },
    },
    {
      folder: "skills/Alpha",
      marker: upperMarker,
      expectedFiles: ["SKILL.md", "marker.txt"],
      snapshot: {
        repository: SIBLING_BELT_REPO,
        folder: "skills/Alpha",
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, skillsTree, upperAlphaTree]),
        },
        entries: snapshotEntries(upperFiles),
      },
    },
  ];

  return {
    canonicalRepo: SIBLING_CANONICAL_REPO,
    beltRepo: SIBLING_BELT_REPO,
    commit,
    cases,
    snapshots: new Map(cases.map((entry) => [entry.folder, entry.snapshot])),
  };
}

function beltYaml({
  name,
  version = "1.0.0",
  skillName,
  repo,
  folder,
  commit,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic belt fixture for ${folder}.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect fixture folders",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${repo}`,
    `    path: ${JSON.stringify(folder)}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function buildRevision(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built));
  const parsedEntries = parsePublicBeltList(built.text);
  return { built, parsedEntries };
}

function requireEmbeddedBelt(built, file) {
  const entry = built.list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `Expected ${file} in public belt list`);
  return entry.belt;
}

async function runWithdrawalAndReturnSequence({
  cacheRoot,
  fixture,
  keepFile,
  selectedEntries,
}) {
  let previousText;
  for (let index = 0; index < fixture.cases.length; index += 1) {
    const { folder, marker, expectedFiles } = fixture.cases[index];
    if (index > 0) {
      const withdrawn = buildRevision([keepFile]);
      assert.deepEqual(
        withdrawn.parsedEntries.map((entry) => entry.name),
        ["keep"],
      );
      assert.equal(
        withdrawn.built.list.belts.some(
          (entry) => entry.file === "belts/focus.yaml",
        ),
        false,
      );
      if (previousText !== undefined) {
        assert.equal(isListCurrent(previousText, withdrawn.built.text), false);
      }
      previousText = withdrawn.built.text;
    }

    const focusYaml = beltYaml({
      name: "focus",
      skillName: "focus-skill",
      repo: fixture.beltRepo,
      folder,
      commit: fixture.commit,
    });
    const sourceRead = readBelt(focusYaml, "portable");
    assert.equal(sourceRead.ok, true, JSON.stringify(sourceRead));

    const returned = buildRevision([
      { name: "focus.yaml", text: focusYaml },
      keepFile,
    ]);
    assert.deepEqual(
      returned.parsedEntries.map((entry) => entry.name),
      ["focus", "keep"],
    );
    if (previousText !== undefined) {
      assert.equal(isListCurrent(previousText, returned.built.text), false);
    }
    previousText = returned.built.text;

    const embeddedBelt = requireEmbeddedBelt(
      returned.built,
      "belts/focus.yaml",
    );
    assert.deepEqual(embeddedBelt, sourceRead.belt);

    const [skillItem] = embeddedBelt.items;
    assert.equal(skillItem.kind, "skill");
    assert.equal(skillItem.repo, fixture.beltRepo);
    assert.equal(skillItem.path, folder);
    assert.equal(skillItem.commit, fixture.commit);

    const fetched = [];
    const cached = await cacheSkillFolder({
      cacheRoot,
      repository: skillItem.repo,
      folder: skillItem.path,
      commit: skillItem.commit,
      readSnapshot: async (identity) => {
        fetched.push(identity);
        const snapshot = fixture.snapshots.get(identity.folder);
        assert.ok(
          snapshot,
          `Unexpected snapshot request for ${identity.folder}`,
        );
        return snapshot;
      },
    });
    assert.deepEqual(fetched, [
      {
        repository: fixture.canonicalRepo,
        folder,
        commit: fixture.commit,
      },
    ]);
    assert.deepEqual(cached.identity, {
      repository: fixture.canonicalRepo,
      folder,
      commit: fixture.commit,
    });
    assert.deepEqual(cached.files, expectedFiles);

    const markerBytes = await readFile(path.join(cached.path, "marker.txt"));
    assert.deepEqual(markerBytes, Buffer.from(marker, "utf8"));
    const skillBytes = await readFile(path.join(cached.path, "SKILL.md"));
    assert.ok(skillBytes.includes(Buffer.from(marker, "utf8")));

    selectedEntries.push({
      beltRepo: fixture.beltRepo,
      commit: fixture.commit,
      folder,
      marker,
      cached,
    });
  }
}

test("public list removal and return at one commit preserves exact folder spelling", async (t) => {
  const rootDotted = buildRootAndDottedFixture();
  const caseSiblings = buildCaseSiblingFixture();
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "ct-folder-spelling-withdrawals-"),
  );
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const keepYaml = beltYaml({
    name: "keep",
    skillName: "keep-skill",
    repo: caseSiblings.beltRepo,
    folder: "skills/alpha",
    commit: caseSiblings.commit,
  });
  const keepFile = { name: "keep.yaml", text: keepYaml };

  const selectedEntries = [];

  await t.test(
    "revisions alternate removal and return across root, dotted, and case-only siblings",
    async () => {
      await runWithdrawalAndReturnSequence({
        cacheRoot,
        fixture: rootDotted,
        keepFile,
        selectedEntries,
      });
      await runWithdrawalAndReturnSequence({
        cacheRoot,
        fixture: caseSiblings,
        keepFile,
        selectedEntries,
      });

      assert.equal(selectedEntries.length, 4);
      const uniquePaths = new Set(
        selectedEntries.map((entry) => entry.cached.path),
      );
      assert.equal(uniquePaths.size, 4);
    },
  );

  await t.test(
    "cached folders reopen offline with their own marker bytes",
    async () => {
      const offlineReader = async () => {
        throw new Error("reader should not be called for cached folder");
      };
      for (const entry of selectedEntries) {
        const reopened = await cacheSkillFolder({
          cacheRoot,
          repository: entry.beltRepo,
          folder: entry.folder,
          commit: entry.commit,
          readSnapshot: offlineReader,
        });
        assert.deepEqual(reopened, entry.cached);
        const markerBytes = await readFile(
          path.join(reopened.path, "marker.txt"),
        );
        assert.deepEqual(markerBytes, Buffer.from(entry.marker, "utf8"));
      }
    },
  );

  await t.test(
    "missing folders cannot reuse an earlier cached entry",
    async () => {
      const beforeEntries = (await readdir(cacheRoot)).sort();
      const missingCases = [
        {
          repo: caseSiblings.beltRepo,
          commit: caseSiblings.commit,
          folder: "skills/ALPHA",
        },
        {
          repo: caseSiblings.beltRepo,
          commit: caseSiblings.commit,
          folder: "skills/missing",
        },
        {
          repo: rootDotted.beltRepo,
          commit: rootDotted.commit,
          folder: ".agent/skills/other",
        },
      ];
      for (const { repo, commit, folder } of missingCases) {
        let calls = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              cacheRoot,
              repository: repo,
              folder,
              commit,
              readSnapshot: async (identity) => {
                calls += 1;
                assert.equal(identity.folder, folder);
                throw new Error(`folder missing at commit: ${identity.folder}`);
              },
            }),
          /folder missing at commit/,
        );
        assert.equal(calls, 1);
      }
      const afterEntries = (await readdir(cacheRoot)).sort();
      assert.deepEqual(afterEntries, beforeEntries);
    },
  );

  await t.test(
    "noncanonical path variants are rejected before selection",
    async () => {
      const noncanonicalVariants = [
        "./",
        "./skills/alpha",
        "skills//alpha",
        "skills/./alpha",
        "skills/alpha/",
        "skills/../skills/alpha",
        "/skills/alpha",
        "skills\\alpha",
        "",
      ];

      const baselineYaml = beltYaml({
        name: "focus",
        skillName: "focus-skill",
        repo: caseSiblings.beltRepo,
        folder: "skills/alpha",
        commit: caseSiblings.commit,
      });
      const baseline = buildRevision([
        { name: "focus.yaml", text: baselineYaml },
      ]);
      const cacheBefore = (await readdir(cacheRoot)).sort();

      for (const badPath of noncanonicalVariants) {
        const badYaml = beltYaml({
          name: "focus",
          skillName: "focus-skill",
          repo: caseSiblings.beltRepo,
          folder: badPath,
          commit: caseSiblings.commit,
        });
        const sourceRead = readBelt(badYaml, "portable");
        assert.equal(
          sourceRead.ok,
          false,
          `readBelt should reject noncanonical path ${JSON.stringify(badPath)}`,
        );
        const listResult = buildBeltList([
          { name: "focus.yaml", text: badYaml },
        ]);
        assert.equal(
          listResult.ok,
          false,
          `buildBeltList should reject noncanonical path ${JSON.stringify(badPath)}`,
        );

        const tampered = structuredClone(baseline.built.list);
        tampered.belts[0].belt.items[0].path = badPath;
        assert.throws(
          () => parsePublicBeltList(JSON.stringify(tampered)),
          TypeError,
          `parsePublicBeltList should reject noncanonical path ${JSON.stringify(badPath)}`,
        );

        let readerCalls = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              cacheRoot,
              repository: caseSiblings.beltRepo,
              folder: badPath,
              commit: caseSiblings.commit,
              readSnapshot: async () => {
                readerCalls += 1;
                throw new Error("readSnapshot must not run for invalid folder");
              },
            }),
          /Invalid folder identity/,
        );
        assert.equal(
          readerCalls,
          0,
          `cacheSkillFolder should reject ${JSON.stringify(badPath)} before calling readSnapshot`,
        );
      }

      const cacheAfter = (await readdir(cacheRoot)).sort();
      assert.deepEqual(cacheAfter, cacheBefore);
    },
  );
});
