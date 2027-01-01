import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const targetFolder = "skills/canonical-case-composition";
const neighborFolder = "skills/canonical-case-neighbor";

const skillBytes = Buffer.from(
  "---\nname: canonical-case-composition\ndescription: Synthetic portable path fixture\n---\n# Canonical Case Composition\n",
  "utf8",
);

const neighborSkillBytes = Buffer.from(
  "---\nname: canonical-case-neighbor\ndescription: Valid neighboring pin fixture\n---\n# Neighbor Pin\n",
  "utf8",
);

async function sandbox(t) {
  const dir = await mkdtemp(
    join(tmpdir(), "folder-canonical-case-composition-"),
  );
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build a synthetic Git commit and its raw tree objects in memory.
 * All conflicting Unicode spellings live only inside the synthetic Git trees
 * and snapshot metadata, so tests never materialize colliding siblings on the
 * host filesystem before the cache validates them.
 */
function buildSnapshot({
  algorithm,
  folder = targetFolder,
  message,
  parent,
  timestamp,
  files,
  emptyDirs = [],
  entryOrder = "forward",
}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
      .update(body)
      .digest("hex");

  const treeSortKey = (mode, name) => (mode === "40000" ? `${name}/` : name);
  const makeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) =>
      Buffer.compare(
        Buffer.from(treeSortKey(modeA, nameA), "utf8"),
        Buffer.from(treeSortKey(modeB, nameB), "utf8"),
      ),
    );
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`, "utf8"),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootNode = new Map();
  const ensureDir = (dirPath) => {
    let current = rootNode;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    return current;
  };

  for (const dirPath of emptyDirs) {
    ensureDir(dirPath);
  }
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    const parentNode =
      segments.length > 1
        ? ensureDir(segments.slice(0, -1).join("/"))
        : rootNode;
    parentNode.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const writeTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = writeTree(rootNode);
  for (const segment of folder.split("/").reverse()) {
    rootTree = makeTree([["40000", segment, rootTree]]);
  }

  const parentLine = parent ? `parent ${parent}\n` : "";
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );

  const rawEntries = files.map(({ path, bytes }) => ({
    path,
    kind: "file",
    executable: false,
    bytes: new Uint8Array(bytes),
  }));
  const entries =
    entryOrder === "reverse" ? [...rawEntries].reverse() : rawEntries;

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function collectDirs(files, emptyDirs = []) {
  const dirs = new Set();
  const addAncestors = (path, includeLeaf) => {
    const parts = path.split("/");
    const limit = includeLeaf ? parts.length : parts.length - 1;
    for (let i = 1; i <= limit; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  };
  for (const { path } of files) addAncestors(path, false);
  for (const dir of emptyDirs) addAncestors(dir, true);
  return [...dirs].sort(comparePaths);
}

function expectedBytesMap(snapshot) {
  const sorted = [...snapshot.entries].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  return Object.fromEntries(
    sorted.map(({ path, bytes }) => [path, Buffer.from(bytes)]),
  );
}

async function readInventoryAndBytes(root) {
  const dirs = [];
  const files = {};

  async function walk(prefix) {
    const dirPath = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${prefix ? `${prefix}/` : ""}${entry.name}`,
      );
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else {
        assert.equal(entry.isFile(), true, `unexpected entry type: ${rel}`);
        files[rel] = await readFile(join(root, ...rel.split("/")));
      }
    }
  }

  await walk("");
  dirs.sort(comparePaths);
  return { dirs, files };
}

async function assertSnapshotOnDisk(cached, expectedDirs, snapshot, label) {
  const expectedFiles = expectedBytesMap(snapshot);
  assert.deepEqual(cached.files, Object.keys(expectedFiles), label);
  const actual = await readInventoryAndBytes(cached.path);
  assert.deepEqual(actual.dirs, [...expectedDirs].sort(comparePaths), label);
  assert.deepEqual(
    Object.keys(actual.files).sort(comparePaths),
    Object.keys(expectedFiles),
    label,
  );
  assert.deepEqual(actual.files, expectedFiles, label);
}

async function readCacheRootEntries(cacheRoot) {
  return (await readdir(cacheRoot)).sort(comparePaths);
}

const collidingScenarios = [
  {
    label: "sibling-dirs-canonical-upper-vs-reversed-lower",
    pair: ["notes-E\u0323\u0301", "notes-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "notes-E\u0323\u0301/upper-only.md",
        bytes: Buffer.from("uppercase canonical mark order child\n", "utf8"),
      },
      {
        path: "notes-e\u0301\u0323/lower-only.md",
        bytes: Buffer.from("lowercase reversed mark order child\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "sibling-dirs-reversed-upper-vs-canonical-lower",
    pair: ["notes-E\u0301\u0323", "notes-e\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "notes-E\u0301\u0323/upper-reversed.md",
        bytes: Buffer.from("uppercase reversed mark order child\n", "utf8"),
      },
      {
        path: "notes-e\u0323\u0301/lower-canonical.md",
        bytes: Buffer.from("lowercase canonical mark order child\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "sibling-dirs-precomposed-upper-vs-decomposed-reversed-lower",
    pair: ["plan-\u1EC6", "plan-e\u0302\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "plan-\u1EC6/composed-sub/alpha.md",
        bytes: Buffer.from("precomposed uppercase descendant\n", "utf8"),
      },
      {
        path: "plan-e\u0302\u0323/decomposed-sub/beta.md",
        bytes: Buffer.from(
          "decomposed reversed lowercase descendant\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "sibling-dirs-angstrom-singleton-vs-latin-reversed",
    pair: ["scale-\u212B\u0323", "scale-a\u030A\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "scale-\u212B\u0323/angstrom.md",
        bytes: Buffer.from("angstrom sign plus dot below\n", "utf8"),
      },
      {
        path: "scale-a\u030A\u0323/latin.md",
        bytes: Buffer.from("lowercase a plus reversed ring and dot\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "sibling-dirs-populated-vs-empty-mark-order-and-case",
    pair: ["notes-E\u0323\u0301", "notes-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "notes-E\u0323\u0301/only-populated.md",
        bytes: Buffer.from("populated sibling against empty variant\n", "utf8"),
      },
    ],
    emptyDirs: ["notes-e\u0301\u0323"],
  },
  {
    label: "multichar-fold-sharp-s-vs-ascii-ss-and-mark-order",
    pair: ["stra\u00dfe\u0301\u0323", "STRASSE\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "stra\u00dfe\u0301\u0323/sharp-s-only.md",
        bytes: Buffer.from("lowercase sharp s with reversed marks\n", "utf8"),
      },
      {
        path: "STRASSE\u0323\u0301/ascii-ss-only.md",
        bytes: Buffer.from("uppercase SS with canonical marks\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "multichar-fold-capital-sharp-s-vs-lowercase-ss-and-mark-order",
    pair: ["stra\u1E9Ee\u0301\u0323", "strasse\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "stra\u1E9Ee\u0301\u0323/capital-sharp-s.md",
        bytes: Buffer.from("capital sharp s with reversed marks\n", "utf8"),
      },
      {
        path: "strasse\u0323\u0301/lowercase-ss.md",
        bytes: Buffer.from("lowercase ss with canonical marks\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "multichar-fold-marks-directly-on-sharp-s-variants",
    pair: ["ma\u00df\u0301\u0323", "MA\u1E9E\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "ma\u00df\u0301\u0323/lower-sharp.md",
        bytes: Buffer.from(
          "combining marks directly on lower sharp s\n",
          "utf8",
        ),
      },
      {
        path: "MA\u1E9E\u0323\u0301/upper-sharp.md",
        bytes: Buffer.from(
          "combining marks directly on upper sharp s\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "multichar-fold-fi-ligature-and-mark-order",
    pair: ["\uFB01le-e\u0301\u0323", "FILE-E\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "\uFB01le-e\u0301\u0323/ligature-fi.md",
        bytes: Buffer.from(
          "fi ligature with reversed combining marks\n",
          "utf8",
        ),
      },
      {
        path: "FILE-E\u0323\u0301/expanded-fi.md",
        bytes: Buffer.from("uppercase FILE with canonical marks\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "multichar-fold-ffi-ligature-and-precomposed-upper",
    pair: ["\uFB03ce-o\u0302\u0323", "FFICE-\u1ED8"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "\uFB03ce-o\u0302\u0323/ligature-ffi.md",
        bytes: Buffer.from(
          "ffi ligature with reversed combining marks\n",
          "utf8",
        ),
      },
      {
        path: "FFICE-\u1ED8/expanded-ffi.md",
        bytes: Buffer.from(
          "uppercase FFICE with precomposed circumflex dot\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "multichar-fold-greek-iota-subscript-and-mark-order",
    pair: ["ode-\u1F84\u0323", "ODE-\u0391\u0313\u0301\u0323\u0399"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "ode-\u1F84\u0323/subscript.md",
        bytes: Buffer.from(
          "precomposed Greek alpha with iota subscript and dot below\n",
          "utf8",
        ),
      },
      {
        path: "ODE-\u0391\u0313\u0301\u0323\u0399/adscript.md",
        bytes: Buffer.from(
          "uppercase Greek Alpha with reversed marks and capital Iota\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "file-vs-populated-dir-file-upper-dir-lower",
    pair: ["refs/item-E\u0323\u0301", "refs/item-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/item-E\u0323\u0301",
        bytes: Buffer.from("file with uppercase canonical marks\n", "utf8"),
      },
      {
        path: "refs/item-e\u0301\u0323/leaf.md",
        bytes: Buffer.from(
          "nested file under lowercase reversed directory\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "file-vs-populated-dir-dir-upper-file-lower",
    pair: ["refs/item-E\u0323\u0301", "refs/item-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/item-E\u0323\u0301/leaf.md",
        bytes: Buffer.from(
          "nested file under uppercase canonical directory\n",
          "utf8",
        ),
      },
      {
        path: "refs/item-e\u0301\u0323",
        bytes: Buffer.from("file with lowercase reversed marks\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "file-vs-empty-dir-file-upper-dir-lower",
    pair: ["refs/item-E\u0323\u0301", "refs/item-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/item-E\u0323\u0301",
        bytes: Buffer.from("file against empty lowercase directory\n", "utf8"),
      },
    ],
    emptyDirs: ["refs/item-e\u0301\u0323"],
  },
  {
    label: "file-vs-empty-dir-dir-upper-file-lower",
    pair: ["refs/item-E\u0323\u0301", "refs/item-e\u0301\u0323"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/item-e\u0301\u0323",
        bytes: Buffer.from("file against empty uppercase directory\n", "utf8"),
      },
    ],
    emptyDirs: ["refs/item-E\u0323\u0301"],
  },
  {
    label: "file-vs-dir-multichar-fold-sharp-s-vs-ss",
    pair: ["refs/stra\u00dfe\u0301\u0323", "refs/STRASSE\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/stra\u00dfe\u0301\u0323",
        bytes: Buffer.from(
          "sharp-s file colliding with uppercase SS directory\n",
          "utf8",
        ),
      },
      {
        path: "refs/STRASSE\u0323\u0301/leaf.md",
        bytes: Buffer.from("descendant under uppercase SS directory\n", "utf8"),
      },
    ],
    emptyDirs: [],
  },
  {
    label: "file-vs-dir-multichar-fold-dir-sharp-s-vs-file-ss",
    pair: ["refs/stra\u00dfe\u0301\u0323", "refs/STRASSE\u0323\u0301"],
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      {
        path: "refs/stra\u00dfe\u0301\u0323/leaf.md",
        bytes: Buffer.from("descendant under sharp-s directory\n", "utf8"),
      },
      {
        path: "refs/STRASSE\u0323\u0301",
        bytes: Buffer.from(
          "uppercase SS file colliding with sharp-s directory\n",
          "utf8",
        ),
      },
    ],
    emptyDirs: [],
  },
];

const passingControlFiles = [
  { path: "SKILL.md", bytes: skillBytes },
  {
    path: "notes-e\u0323\u0301/acute-only.md",
    bytes: Buffer.from("dot below plus acute accent control\n", "utf8"),
  },
  {
    path: "notes-E\u0323\u0300/grave-only.md",
    bytes: Buffer.from(
      "uppercase dot below plus distinct grave accent control\n",
      "utf8",
    ),
  },
  {
    path: "stra\u00dfe\u0323\u0301/acute-street.md",
    bytes: Buffer.from("sharp s with dot below and acute accent\n", "utf8"),
  },
  {
    path: "STRASSE\u0323\u0300/grave-street.md",
    bytes: Buffer.from(
      "uppercase SS with dot below and distinct grave accent\n",
      "utf8",
    ),
  },
  {
    path: "refs/item-e\u0323\u0301",
    bytes: Buffer.from("file with dot below and acute accent\n", "utf8"),
  },
  {
    path: "refs/item-E\u0323\u0300/grave-leaf.md",
    bytes: Buffer.from(
      "directory with dot below and distinct grave accent\n",
      "utf8",
    ),
  },
];

test("fixture pairs require both canonical decomposition and case folding to collide", () => {
  for (const scenario of collidingScenarios) {
    const [first, second] = scenario.pair;
    assert.notEqual(first, second, `${scenario.label}: distinct raw spellings`);
    assert.notEqual(
      first.normalize("NFD"),
      second.normalize("NFD"),
      `${scenario.label}: NFD alone must not match`,
    );
    assert.notEqual(
      first.normalize("NFC"),
      second.normalize("NFC"),
      `${scenario.label}: NFC alone must not match`,
    );
    assert.notEqual(
      first.toLowerCase(),
      second.toLowerCase(),
      `${scenario.label}: lowercasing alone must not match`,
    );
    assert.notEqual(
      first.toUpperCase(),
      second.toUpperCase(),
      `${scenario.label}: uppercasing alone must not match`,
    );
  }

  for (const { path } of passingControlFiles) {
    assert.equal(
      path.normalize("NFD"),
      path,
      `passing control path must already be canonical NFD: ${path}`,
    );
  }
});

test("rejects canonical-decomposition and case-folding conflicts before publication and preserves neighboring pins", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (algTest) => {
      const base = await sandbox(algTest);
      const warmCacheRoot = join(base, "warm-cache");

      const validPriorFiles = [
        { path: "SKILL.md", bytes: skillBytes },
        {
          path: "notes-e\u0323\u0301/prior-guide.md",
          bytes: Buffer.from(`valid prior pin bytes (${algorithm})\n`, "utf8"),
        },
      ];
      const validPrior = buildSnapshot({
        algorithm,
        folder: targetFolder,
        message: `v1: valid prior pin (${algorithm})`,
        timestamp: 1700000401,
        files: validPriorFiles,
      });

      const neighborFiles = [
        { path: "SKILL.md", bytes: neighborSkillBytes },
        {
          path: "references/preserved.md",
          bytes: Buffer.from(
            `valid neighboring folder bytes — café — (${algorithm})\n`,
            "utf8",
          ),
        },
      ];
      const neighborPin = buildSnapshot({
        algorithm,
        folder: neighborFolder,
        message: `neighbor: valid sibling pin (${algorithm})`,
        timestamp: 1700000402,
        files: neighborFiles,
      });

      const cachedPrior = await cacheSkillFolder({
        repository,
        folder: targetFolder,
        commit: validPrior.commit,
        cacheRoot: warmCacheRoot,
        readSnapshot: async () => validPrior,
      });
      await assertSnapshotOnDisk(
        cachedPrior,
        collectDirs(validPriorFiles),
        validPrior,
        "valid prior pin online fill",
      );

      const cachedNeighbor = await cacheSkillFolder({
        repository,
        folder: neighborFolder,
        commit: neighborPin.commit,
        cacheRoot: warmCacheRoot,
        readSnapshot: async () => neighborPin,
      });
      await assertSnapshotOnDisk(
        cachedNeighbor,
        collectDirs(neighborFiles),
        neighborPin,
        "valid neighboring folder pin online fill",
      );
      assert.notEqual(cachedPrior.path, cachedNeighbor.path);

      const entriesBeforeConflicts = await readCacheRootEntries(warmCacheRoot);
      assert.ok(entriesBeforeConflicts.length > 0);

      let index = 0;
      for (const scenario of collidingScenarios) {
        for (const entryOrder of ["forward", "reverse"]) {
          index++;
          const name = `${scenario.label}/${entryOrder}`;
          await algTest.test(name, async (st) => {
            const coldBase = await sandbox(st);
            const coldCacheRoot = join(coldBase, "cold-cache");

            const colliding = buildSnapshot({
              algorithm,
              folder: targetFolder,
              message: `v2: colliding (${scenario.label}, ${entryOrder})`,
              parent: validPrior.commit,
              timestamp: 1700000402 + index,
              files: scenario.files,
              emptyDirs: scenario.emptyDirs,
              entryOrder,
            });

            assert.equal(
              new Set([validPrior.commit, neighborPin.commit, colliding.commit])
                .size,
              3,
              "all synthetic commits must have distinct object ids",
            );

            // 1. Cold cache: reject before creating the cache root or staging any bytes.
            let coldReads = 0;
            let coldWrites = 0;
            await assert.rejects(
              cacheSkillFolder({
                repository,
                folder: targetFolder,
                commit: colliding.commit,
                cacheRoot: coldCacheRoot,
                readSnapshot: async (identity) => {
                  coldReads++;
                  assert.deepEqual(identity, {
                    repository,
                    folder: targetFolder,
                    commit: colliding.commit,
                  });
                  return colliding;
                },
                writeFile: async () => {
                  coldWrites++;
                  assert.fail(
                    "must not stage bytes for a conflicting snapshot",
                  );
                },
              }),
              /Duplicate portable snapshot path|File and directory conflict/,
              `cold cache must reject conflict (${algorithm}/${name})`,
            );
            assert.equal(coldReads, 1);
            assert.equal(coldWrites, 0);
            await assert.rejects(
              lstat(coldCacheRoot),
              { code: "ENOENT" },
              "cold rejection must not create cache root",
            );

            // 2. Warm cache: reject before staging or publication without altering the cache root.
            let warmReads = 0;
            let warmWrites = 0;
            await assert.rejects(
              cacheSkillFolder({
                repository,
                folder: targetFolder,
                commit: colliding.commit,
                cacheRoot: warmCacheRoot,
                readSnapshot: async (identity) => {
                  warmReads++;
                  assert.deepEqual(identity, {
                    repository,
                    folder: targetFolder,
                    commit: colliding.commit,
                  });
                  return colliding;
                },
                writeFile: async () => {
                  warmWrites++;
                  assert.fail(
                    "must not stage bytes for a conflicting snapshot",
                  );
                },
              }),
              /Duplicate portable snapshot path|File and directory conflict/,
              `warm cache must reject conflict (${algorithm}/${name})`,
            );
            assert.equal(warmReads, 1);
            assert.equal(warmWrites, 0);
            assert.deepEqual(
              await readCacheRootEntries(warmCacheRoot),
              entriesBeforeConflicts,
              "rejected snapshot must leave cache root entries untouched",
            );

            // 3. Subsequent offline read of the rejected pin must miss cleanly.
            let offlineRejectedReads = 0;
            await assert.rejects(
              cacheSkillFolder({
                repository,
                folder: targetFolder,
                commit: colliding.commit,
                cacheRoot: warmCacheRoot,
                readSnapshot: async () => {
                  offlineRejectedReads++;
                  throw new Error("offline: source unavailable");
                },
              }),
              /offline: source unavailable/,
              "offline read of rejected commit must not observe partial publication",
            );
            assert.equal(offlineRejectedReads, 1);
            assert.deepEqual(
              await readCacheRootEntries(warmCacheRoot),
              entriesBeforeConflicts,
              "offline miss must leave cache root entries untouched",
            );

            // 4. Reopen both valid neighboring pins offline and verify exact bytes survive.
            let offlineValidReads = 0;
            const offlineReader = async () => {
              offlineValidReads++;
              throw new Error(
                "offline reader must not be called for valid pins",
              );
            };

            const reopenedPrior = await cacheSkillFolder({
              repository,
              folder: targetFolder,
              commit: validPrior.commit,
              cacheRoot: warmCacheRoot,
              readSnapshot: offlineReader,
            });
            const reopenedNeighbor = await cacheSkillFolder({
              repository,
              folder: neighborFolder,
              commit: neighborPin.commit,
              cacheRoot: warmCacheRoot,
              readSnapshot: offlineReader,
            });

            assert.equal(offlineValidReads, 0);
            assert.deepEqual(reopenedPrior, cachedPrior);
            assert.deepEqual(reopenedNeighbor, cachedNeighbor);
            await assertSnapshotOnDisk(
              reopenedPrior,
              collectDirs(validPriorFiles),
              validPrior,
              "valid prior pin offline reopen",
            );
            await assertSnapshotOnDisk(
              reopenedNeighbor,
              collectDirs(neighborFiles),
              neighborPin,
              "valid neighboring folder pin offline reopen",
            );
          });
        }
      }
    });
  }
});

test("allows distinct-accent sibling directories, multi-character folds, and file-versus-directory controls in both traversal orders", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    for (const entryOrder of ["forward", "reverse"]) {
      const name = `${algorithm}/distinct-accent-control/${entryOrder}`;
      await t.test(name, async (st) => {
        const base = await sandbox(st);
        const cacheRoot = join(base, "cache");

        const control = buildSnapshot({
          algorithm,
          folder: targetFolder,
          message: `control: distinct accents (${entryOrder})`,
          timestamp: 1700000501,
          files: passingControlFiles,
          entryOrder,
        });

        let reads = 0;
        const cached = await cacheSkillFolder({
          repository,
          folder: targetFolder,
          commit: control.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            reads++;
            assert.deepEqual(identity, {
              repository,
              folder: targetFolder,
              commit: control.commit,
            });
            return control;
          },
        });
        assert.equal(reads, 1);

        const expectedDirs = collectDirs(passingControlFiles);
        await assertSnapshotOnDisk(
          cached,
          expectedDirs,
          control,
          `control online fill (${name})`,
        );

        const entriesAfterControl = await readCacheRootEntries(cacheRoot);

        // Reject a conflicting sibling commit in the same cache root and verify
        // the distinct-accent control pin reopens offline with intact bytes.
        const conflicting = buildSnapshot({
          algorithm,
          folder: targetFolder,
          message: `conflicting sibling after control (${entryOrder})`,
          parent: control.commit,
          timestamp: 1700000502,
          files: collidingScenarios[0].files,
          entryOrder,
        });

        let stagedWrites = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder: targetFolder,
            commit: conflicting.commit,
            cacheRoot,
            readSnapshot: async () => conflicting,
            writeFile: async () => {
              stagedWrites++;
              assert.fail("must not stage bytes for a conflicting snapshot");
            },
          }),
          /Duplicate portable snapshot path|File and directory conflict/,
        );
        assert.equal(stagedWrites, 0);
        assert.deepEqual(
          await readCacheRootEntries(cacheRoot),
          entriesAfterControl,
          "conflict rejection must not alter cache root beside control pin",
        );

        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder: targetFolder,
          commit: control.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads++;
            throw new Error("offline reader must not be called for control");
          },
        });
        assert.equal(offlineReads, 0);
        assert.deepEqual(reopened, cached);
        await assertSnapshotOnDisk(
          reopened,
          expectedDirs,
          control,
          `control offline reopen (${name})`,
        );
      });
    }
  }
});
