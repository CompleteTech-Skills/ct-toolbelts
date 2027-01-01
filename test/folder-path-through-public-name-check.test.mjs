import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";
import { extractSkillHeaderName } from "../packages/core/src/public-skill-header-facts.ts";
import { checkPublicBeltWithSkillNameEvidence } from "../packages/core/src/public-skill-name-evidence.ts";

const BELT_FILE = "path-spelling-belt.yaml";
const REPO = "github.com/example-org/path-spelling-skills";
const CANONICAL_REPO = canonicalRepository(REPO);

const ROOT_FOLDER = ".";
const DOTTED_FOLDER = "skills/.dot.folder";
const SIBLING_FOLDER = "skills/.dot.folder-sibling";

const INVALID_PATH_SPELLINGS = [
  "./",
  "skills//x",
  "skills/./x",
  "skills/x/",
  "./skills/x",
  "skills/../x",
  "/skills/x",
  "skills\\x",
  "",
];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function skillMarkdown(name, body = "Fixture skill.") {
  return Buffer.from(`---\nname: ${name}\n---\n\n${body}\n`, "utf8");
}

function buildRepoFixture(filesByPath) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = Buffer.from(leftName + (leftMode === "40000" ? "/" : ""));
        const right = Buffer.from(
          rightName + (rightMode === "40000" ? "/" : ""),
        );
        return Buffer.compare(left, right);
      },
    );
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [filePath, bytes] of Object.entries(filesByPath)) {
    const parts = filePath.split("/");
    let current = root;
    for (const part of parts.slice(0, -1)) {
      if (!current.has(part)) current.set(part, new Map());
      current = current.get(part);
    }
    current.set(parts.at(-1), bytes);
  }

  const writeTree = (map) => {
    const children = [...map].map(([name, value]) => {
      if (value instanceof Map) {
        return ["40000", name, writeTree(value)];
      }
      return ["100644", name, objectId("blob", value)];
    });
    return saveTree(children);
  };

  const rootTree = writeTree(root);
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\npath spelling fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  const git = { commit: commitBytes.toString("base64"), trees };

  function snapshotFor(folder) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const entries = Object.entries(filesByPath)
      .filter(([filePath]) => filePath.startsWith(prefix))
      .map(([filePath, bytes]) => ({
        path: filePath.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      }));
    return {
      repository: CANONICAL_REPO,
      folder,
      commit,
      complete: true,
      git,
      entries,
    };
  }

  return { commit, snapshotFor };
}

function portableBeltYaml(skills) {
  const items = skills.flatMap(({ name, path, commit, repo = REPO }) => [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${JSON.stringify(path)}`,
    `    commit: ${commit}`,
  ]);
  return [
    "format_version: 1",
    "name: path-spelling-belt",
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    ...items,
    "",
  ].join("\n");
}

test("follows canonical folder path spelling from portable belt to cache and public name evidence check", async (t) => {
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-folder-path-")),
  );
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const fixture = buildRepoFixture({
    "SKILL.md": skillMarkdown("root-skill", "Root fixture skill."),
    [`${DOTTED_FOLDER}/SKILL.md`]: skillMarkdown(
      "dotted-skill",
      "Nested dotted fixture skill.",
    ),
    [`${SIBLING_FOLDER}/SKILL.md`]: skillMarkdown(
      "sibling-skill",
      "Similarly named sibling fixture skill.",
    ),
  });

  const skills = [
    { name: "root-skill", path: ROOT_FOLDER, commit: fixture.commit },
    { name: "dotted-skill", path: DOTTED_FOLDER, commit: fixture.commit },
    { name: "sibling-skill", path: SIBLING_FOLDER, commit: fixture.commit },
  ];

  const matchingBeltText = portableBeltYaml(skills);
  const parsed = readBelt(matchingBeltText, "portable");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.deepEqual(
    parsed.belt.items.map((item) => item.path),
    [ROOT_FOLDER, DOTTED_FOLDER, SIBLING_FOLDER],
  );

  // Cache each selected folder from the parsed belt at the single pinned commit.
  const facts = [];
  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    if (item.kind !== "skill") continue;
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot: tempDir,
      readSnapshot: async (identity) => {
        assert.equal(identity.repository, CANONICAL_REPO);
        assert.equal(identity.folder, item.path);
        assert.equal(identity.commit, fixture.commit);
        return fixture.snapshotFor(identity.folder);
      },
    });

    assert.equal(cached.identity.folder, item.path);
    const bytes = await readFile(join(cached.path, "SKILL.md"));
    const extractedName = extractSkillHeaderName(bytes);
    assert.equal(extractedName, item.name);

    facts.push({
      repo: item.repo,
      commit: cached.identity.commit,
      path: cached.identity.folder,
      name: extractedName,
    });
  }

  const reversedFacts = [...facts].reverse();

  await t.test("exact matches pass with reversed fact order", () => {
    const result = checkPublicBeltWithSkillNameEvidence(
      BELT_FILE,
      matchingBeltText,
      reversedFacts,
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.checkedSkills, 3);
      assert.equal(result.matchedSkills, 3);
      assert.deepEqual(result.discrepancies, []);
      assert.deepEqual(result.problems, []);
    }
  });

  await t.test(
    "exchanging two names reports exact discrepancy indexes and expected paths",
    () => {
      const swappedBeltText = portableBeltYaml([
        { name: "root-skill", path: ROOT_FOLDER, commit: fixture.commit },
        { name: "sibling-skill", path: DOTTED_FOLDER, commit: fixture.commit },
        { name: "dotted-skill", path: SIBLING_FOLDER, commit: fixture.commit },
      ]);

      const result = checkPublicBeltWithSkillNameEvidence(
        BELT_FILE,
        swappedBeltText,
        reversedFacts,
      );
      assert.equal(result.ok, false);
      if (!result.ok && result.stage === "skill-names") {
        assert.equal(result.checkedSkills, 3);
        assert.equal(result.matchedSkills, 1);
        assert.equal(result.mismatchCount, 2);
        assert.equal(result.missingCount, 0);
        assert.equal(result.conflictCount, 0);
        assert.deepEqual(
          result.discrepancies.map((d) => ({
            kind: d.kind,
            itemIndex: d.itemIndex,
            field: d.field,
            path: d.path,
            expectedName: d.expectedName,
            observedName: d.observedName,
          })),
          [
            {
              kind: "mismatch",
              itemIndex: 1,
              field: "items[1].name",
              path: DOTTED_FOLDER,
              expectedName: "sibling-skill",
              observedName: "dotted-skill",
            },
            {
              kind: "mismatch",
              itemIndex: 2,
              field: "items[2].name",
              path: SIBLING_FOLDER,
              expectedName: "dotted-skill",
              observedName: "sibling-skill",
            },
          ],
        );
      } else {
        assert.fail("expected skill-names discrepancy result");
      }
    },
  );
});

test("rejects documented invalid path spellings before any storage attempt", async (t) => {
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-invalid-path-")),
  );
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const commit = "a".repeat(40);

  for (const invalidPath of INVALID_PATH_SPELLINGS) {
    const label = invalidPath === "" ? "<empty>" : invalidPath;
    await t.test(`invalid path spelling: ${label}`, async () => {
      const text = portableBeltYaml([
        { name: "bad-path-skill", path: invalidPath, commit },
      ]);

      const parsed = readBelt(text, "portable");
      assert.equal(parsed.ok, false);
      if (!parsed.ok) {
        assert.ok(
          parsed.problems.some((problem) => problem.field === "items[0].path"),
          `expected items[0].path problem for ${label}, got ${JSON.stringify(parsed.problems)}`,
        );
      }

      const evidenceResult = checkPublicBeltWithSkillNameEvidence(
        BELT_FILE,
        text,
        [],
      );
      assert.equal(evidenceResult.ok, false);
      if (!evidenceResult.ok) {
        assert.equal(evidenceResult.stage, "belt");
        assert.equal(evidenceResult.belt, null);
        assert.deepEqual(evidenceResult.discrepancies, []);
      }

      let snapshotCalls = 0;
      let writeCalls = 0;
      await assert.rejects(
        cacheSkillFolder({
          repository: REPO,
          folder: invalidPath,
          commit,
          cacheRoot: tempDir,
          readSnapshot: async () => {
            snapshotCalls += 1;
            throw new Error("readSnapshot must not be called");
          },
          writeFile: async () => {
            writeCalls += 1;
            throw new Error("writeFile must not be called");
          },
        }),
        /Invalid folder identity/,
      );

      assert.equal(snapshotCalls, 0);
      assert.equal(writeCalls, 0);
      assert.deepEqual(await readdir(tempDir), []);
    });
  }
});
