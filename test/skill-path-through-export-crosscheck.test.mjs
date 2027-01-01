import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/shared-skills";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateBelt = ajv.compile(schema);

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function buildBelt(name, skills) {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items: skills.map((skill, index) => ({
      kind: "skill",
      name: skill.name ?? `skill-${index}`,
      repo: skill.repo ?? REPO,
      path: skill.path,
      commit: skill.commit,
    })),
  };
}

function splitFolder(folder) {
  return folder === "." ? [] : folder.split("/");
}

function collectFiles(node, prefix = "") {
  const out = [];
  for (const [name, bytes] of node.files) {
    out.push({ path: prefix + name, bytes });
  }
  for (const [name, child] of node.dirs) {
    out.push(...collectFiles(child, `${prefix}${name}/`));
  }
  out.sort((a, b) => compareText(a.path, b.path));
  return out;
}

function buildCommit(repository, folderFiles, { message, timestamp }) {
  const trees = {};
  const root = { dirs: new Map(), files: new Map() };

  for (const [folder, files] of Object.entries(folderFiles)) {
    let targetDir = root;
    for (const part of splitFolder(folder)) {
      if (!targetDir.dirs.has(part)) {
        targetDir.dirs.set(part, { dirs: new Map(), files: new Map() });
      }
      targetDir = targetDir.dirs.get(part);
    }
    for (const [relPath, content] of Object.entries(files)) {
      let fileDir = targetDir;
      const parts = relPath.split("/");
      for (const part of parts.slice(0, -1)) {
        if (!fileDir.dirs.has(part)) {
          fileDir.dirs.set(part, { dirs: new Map(), files: new Map() });
        }
        fileDir = fileDir.dirs.get(part);
      }
      fileDir.files.set(
        parts.at(-1),
        Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"),
      );
    }
  }

  function writeTree(node) {
    const entries = [];
    for (const [name, child] of node.dirs) {
      entries.push(["40000", name, writeTree(child)]);
    }
    for (const [name, bytes] of node.files) {
      entries.push(["100644", name, hashObject("blob", bytes)]);
    }
    entries.sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`, "utf8"),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashObject("commit", commitBody);

  const snapshots = new Map();
  for (const folder of Object.keys(folderFiles)) {
    let node = root;
    for (const part of splitFolder(folder)) {
      node = node.dirs.get(part);
    }
    const entries = collectFiles(node).map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(bytes),
    }));
    snapshots.set(folder, {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries,
    });
  }

  return { commit, snapshots };
}

async function createCacheRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeReader(snapshots) {
  const calls = [];
  const readSnapshot = async (identity) => {
    calls.push({
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
    });
    const snapshot = snapshots.get(identity.folder);
    if (!snapshot) {
      throw new Error(`No synthetic snapshot for folder ${identity.folder}`);
    }
    return snapshot;
  };
  return { calls, readSnapshot };
}

async function resolveSkill(skill, cacheRoot, readSnapshot) {
  return cacheSkillFolder({
    repository: skill.repo,
    folder: skill.path,
    commit: skill.commit,
    cacheRoot,
    readSnapshot,
  });
}

test("root, dotted, and nested paths match across reordering and resolve consistently in cache", async (t) => {
  const paths = [
    ".",
    ".hidden",
    "skills/.v1.0",
    "skills/nested",
    "skills/nested/sub",
  ];
  const folderFiles = Object.fromEntries(
    paths.map((path) => [path, { "SKILL.md": `# Skill at ${path}\n` }]),
  );
  const { commit, snapshots } = buildCommit(REPO, folderFiles, {
    message: "root, dotted, and nested fixture",
    timestamp: 1700000001,
  });

  const selectedSkills = paths.map((path, index) => ({
    name: `s-${index}`,
    repo: REPO,
    path,
    commit,
  }));
  const reorderedSkills = [...selectedSkills].reverse();
  const selected = buildBelt("selected-belt", selectedSkills);
  const reordered = buildBelt("reordered-belt", reorderedSkills);

  assert.equal(
    validateBelt(selected),
    true,
    JSON.stringify(validateBelt.errors),
  );
  assert.equal(
    validateBelt(reordered),
    true,
    JSON.stringify(validateBelt.errors),
  );

  assert.deepEqual(crosscheckExportPins(selected, reordered), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
  });

  const cacheRoot = await createCacheRoot(t, "crosscheck-root-dot-nested-");
  const { calls, readSnapshot } = makeReader(snapshots);

  const selectedCached = new Map();
  for (const item of selected.items) {
    const cached = await resolveSkill(item, cacheRoot, readSnapshot);
    assert.equal(cached.identity.folder, item.path);
    const body = await readFile(join(cached.path, "SKILL.md"), "utf8");
    assert.equal(body, `# Skill at ${item.path}\n`);
    selectedCached.set(item.path, cached);
  }
  assert.equal(calls.length, paths.length);
  assert.equal(
    new Set([...selectedCached.values()].map((c) => c.path)).size,
    paths.length,
  );

  // Reordered belt resolves strictly from cache with identical cache paths.
  for (const item of reordered.items) {
    const cached = await resolveSkill(item, cacheRoot, readSnapshot);
    assert.equal(cached.path, selectedCached.get(item.path).path);
    assert.deepEqual(cached.files, selectedCached.get(item.path).files);
  }
  assert.equal(calls.length, paths.length);
});

test("case-distinct paths stay distinct in export crosscheck and folder cache", async (t) => {
  const paths = ["skills/Alpha", "skills/alpha", "skills/.Dot", "skills/.dot"];
  const folderFiles = Object.fromEntries(
    paths.map((path) => [path, { "SKILL.md": `# Case fixture: ${path}\n` }]),
  );
  const { commit, snapshots } = buildCommit(REPO, folderFiles, {
    message: "case-distinct fixture",
    timestamp: 1700000002,
  });

  const selected = buildBelt(
    "case-selected",
    paths.map((path, index) => ({
      name: `case-${index}`,
      repo: REPO,
      path,
      commit,
    })),
  );
  const reordered = buildBelt("case-reordered", [
    selected.items[3],
    selected.items[1],
    selected.items[2],
    selected.items[0],
  ]);

  assert.equal(
    validateBelt(selected),
    true,
    JSON.stringify(validateBelt.errors),
  );
  assert.equal(
    validateBelt(reordered),
    true,
    JSON.stringify(validateBelt.errors),
  );
  assert.equal(crosscheckExportPins(selected, reordered).matches, true);

  const cacheRoot = await createCacheRoot(t, "crosscheck-case-distinct-");
  const { calls, readSnapshot } = makeReader(snapshots);

  const firstPass = new Map();
  for (const item of selected.items) {
    const cached = await resolveSkill(item, cacheRoot, readSnapshot);
    assert.equal(cached.identity.folder, item.path);
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      `# Case fixture: ${item.path}\n`,
    );
    firstPass.set(item.path, cached);
  }
  assert.equal(calls.length, paths.length);
  assert.equal(
    new Set([...firstPass.values()].map((entry) => entry.path)).size,
    paths.length,
  );
  assert.notEqual(
    firstPass.get("skills/Alpha").path,
    firstPass.get("skills/alpha").path,
  );
  assert.notEqual(
    firstPass.get("skills/.Dot").path,
    firstPass.get("skills/.dot").path,
  );

  for (const item of reordered.items) {
    const cached = await resolveSkill(item, cacheRoot, readSnapshot);
    assert.equal(cached.path, firstPass.get(item.path).path);
  }
  assert.equal(calls.length, paths.length);
});

test("moving a pin between similarly spelled paths agrees between crosscheck and cache", async (t) => {
  const scenarios = [
    {
      name: "dotted path moved under skills/",
      fixed: "skills/fixed",
      removed: ".hidden",
      added: "skills/.hidden",
    },
    {
      name: "case-distinct sibling path move",
      fixed: "skills/fixed",
      removed: "skills/Alpha",
      added: "skills/alpha",
    },
    {
      name: "nested descendant path move",
      fixed: "skills/fixed",
      removed: "skills/nested",
      added: "skills/nested/leaf",
    },
    {
      name: "root skill moved into dot folder",
      fixed: "skills/fixed",
      removed: ".",
      added: ".root-skill",
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async (sub) => {
      const allPaths = [scenario.fixed, scenario.removed, scenario.added];
      const folderFiles = Object.fromEntries(
        allPaths.map((path) => [
          path,
          { "SKILL.md": `# ${scenario.name}: ${path}\n` },
        ]),
      );
      const { commit, snapshots } = buildCommit(REPO, folderFiles, {
        message: scenario.name,
        timestamp: 1700000003,
      });

      const selected = buildBelt("selected-move", [
        { name: "fixed", repo: REPO, path: scenario.fixed, commit },
        { name: "moved", repo: REPO, path: scenario.removed, commit },
      ]);
      const proposed = buildBelt("proposed-move", [
        { name: "moved", repo: REPO, path: scenario.added, commit },
        { name: "fixed", repo: REPO, path: scenario.fixed, commit },
      ]);

      assert.equal(
        validateBelt(selected),
        true,
        JSON.stringify(validateBelt.errors),
      );
      assert.equal(
        validateBelt(proposed),
        true,
        JSON.stringify(validateBelt.errors),
      );

      const forward = crosscheckExportPins(selected, proposed);
      assert.equal(forward.matches, false);
      assert.deepEqual(forward.missingSkills, [
        { repo: REPO, path: scenario.removed },
      ]);
      assert.deepEqual(forward.addedSkills, [
        { repo: REPO, path: scenario.added },
      ]);
      assert.deepEqual(forward.changedCommits, []);

      const reverse = crosscheckExportPins(proposed, selected);
      assert.equal(reverse.matches, false);
      assert.deepEqual(reverse.missingSkills, [
        { repo: REPO, path: scenario.added },
      ]);
      assert.deepEqual(reverse.addedSkills, [
        { repo: REPO, path: scenario.removed },
      ]);
      assert.deepEqual(reverse.changedCommits, []);

      const cacheRoot = await createCacheRoot(sub, "crosscheck-move-");
      const { calls, readSnapshot } = makeReader(snapshots);

      const fixedBefore = await resolveSkill(
        selected.items[0],
        cacheRoot,
        readSnapshot,
      );
      const removedCached = await resolveSkill(
        selected.items[1],
        cacheRoot,
        readSnapshot,
      );
      const addedCached = await resolveSkill(
        proposed.items[0],
        cacheRoot,
        readSnapshot,
      );
      const fixedAfter = await resolveSkill(
        proposed.items[1],
        cacheRoot,
        readSnapshot,
      );

      assert.equal(fixedAfter.path, fixedBefore.path);
      assert.notEqual(addedCached.path, removedCached.path);
      assert.equal(removedCached.identity.folder, scenario.removed);
      assert.equal(addedCached.identity.folder, scenario.added);
      assert.equal(
        await readFile(join(removedCached.path, "SKILL.md"), "utf8"),
        `# ${scenario.name}: ${scenario.removed}\n`,
      );
      assert.equal(
        await readFile(join(addedCached.path, "SKILL.md"), "utf8"),
        `# ${scenario.name}: ${scenario.added}\n`,
      );
      assert.deepEqual(
        calls.map((c) => c.folder),
        [scenario.fixed, scenario.removed, scenario.added],
      );
    });
  }
});

test("rejected path spellings fail schema validation and cannot become alternate cache hits", async (t) => {
  const canonicalPaths = [".", ".hidden", "skills/alpha", "skills/a/b"];
  const folderFiles = Object.fromEntries(
    canonicalPaths.map((path) => [
      path,
      { "SKILL.md": `# Canonical: ${path}\n` },
    ]),
  );
  const { commit, snapshots } = buildCommit(REPO, folderFiles, {
    message: "canonical cache seed",
    timestamp: 1700000004,
  });

  const cacheRoot = await createCacheRoot(t, "crosscheck-rejected-paths-");
  const { calls, readSnapshot } = makeReader(snapshots);

  for (const path of canonicalPaths) {
    const belt = buildBelt("canonical", [{ repo: REPO, path, commit }]);
    assert.equal(validateBelt(belt), true, `expected valid path: ${path}`);
    await resolveSkill(belt.items[0], cacheRoot, readSnapshot);
  }
  const primedCalls = calls.length;
  const primedEntries = (await readdir(cacheRoot)).sort();

  const rejectedSpellings = [
    { canonical: ".", rejected: "./" },
    { canonical: ".", rejected: "" },
    { canonical: ".", rejected: ".." },
    { canonical: ".hidden", rejected: "./.hidden" },
    { canonical: ".hidden", rejected: ".hidden/" },
    { canonical: "skills/alpha", rejected: "./skills/alpha" },
    { canonical: "skills/alpha", rejected: "skills/alpha/" },
    { canonical: "skills/alpha", rejected: "skills//alpha" },
    { canonical: "skills/alpha", rejected: "skills/./alpha" },
    { canonical: "skills/alpha", rejected: "skills/../skills/alpha" },
    { canonical: "skills/alpha", rejected: "/skills/alpha" },
    { canonical: "skills/alpha", rejected: "skills\\alpha" },
    { canonical: "skills/a/b", rejected: "skills/a//b" },
    { canonical: "skills/a/b", rejected: "skills/a/b/" },
    { canonical: "skills/a/b", rejected: "../skills/a/b" },
  ];

  for (const { canonical, rejected } of rejectedSpellings) {
    const canonicalBelt = buildBelt("canonical", [
      { repo: REPO, path: canonical, commit },
    ]);
    const rejectedBelt = buildBelt("rejected", [
      { repo: REPO, path: rejected, commit },
    ]);

    assert.equal(
      validateBelt(rejectedBelt),
      false,
      `schema must reject ${JSON.stringify(rejected)}`,
    );

    if (rejected.length === 0) {
      assert.throws(
        () => crosscheckExportPins(canonicalBelt, rejectedBelt),
        TypeError,
      );
    } else {
      const diff = crosscheckExportPins(canonicalBelt, rejectedBelt);
      assert.equal(diff.matches, false);
      assert.deepEqual(diff.missingSkills, [{ repo: REPO, path: canonical }]);
      assert.deepEqual(diff.addedSkills, [{ repo: REPO, path: rejected }]);
    }

    await assert.rejects(
      () =>
        cacheSkillFolder({
          repository: REPO,
          folder: rejected,
          commit,
          cacheRoot,
          readSnapshot,
        }),
      /Invalid folder identity/,
    );
  }

  assert.equal(calls.length, primedCalls);
  assert.deepEqual((await readdir(cacheRoot)).sort(), primedEntries);
});
