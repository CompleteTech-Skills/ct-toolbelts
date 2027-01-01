import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/segment-recombination-case";
const folder = "skills/recombined-names";

// Armenian small ligature men now (U+FB13) vs expanded uppercase men + now (U+0544 U+0546).
const ARMENIAN_LIGATURE = "\uFB13";
const ARMENIAN_UPPER_EXPANDED = "\u0544\u0546";

// Latin ligature ff (U+FB00) + 'i' vs 'f' + Latin ligature fi (U+FB01).
// Both expand to "ffi", crossing the original character boundary.
const LATIN_FF_THEN_I = "\uFB00i";
const LATIN_F_THEN_FI = "f\uFB01";

// Combined segment with both adjacent expansions.
const COMBINED_LIGATURE = `${ARMENIAN_LIGATURE}${LATIN_FF_THEN_I}`;
const COMBINED_EXPANDED = `${ARMENIAN_UPPER_EXPANDED}${LATIN_F_THEN_FI}`;

// Mirrors portablePathKey in packages/core/src/skill-folder-cache.ts:
// NFD, per-code-point case conversion (with sharp S -> "ss"), join, NFD.
function portablePathKey(value) {
  return [...value.normalize("NFD")]
    .map((character) =>
      character === "ẞ" ? "ss" : character.toUpperCase().toLowerCase(),
    )
    .join("")
    .normalize("NFD");
}

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left[0] === "40000" ? `${left[1]}/` : left[1];
    const rightKey = right[0] === "40000" ? `${right[1]}/` : right[1];
    return Buffer.compare(
      Buffer.from(leftKey, "utf8"),
      Buffer.from(rightKey, "utf8"),
    );
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function cacheKeyFor(commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
}

function buildSkillCommit({ fileMap, timestamp, message }) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  function buildDirectoryTree(prefix) {
    const children = new Map();
    const prefixWithSlash = prefix ? `${prefix}/` : "";
    for (const [path, bytes] of fileMap) {
      if (!path.startsWith(prefixWithSlash)) continue;
      const rest = path.slice(prefixWithSlash.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        children.set(`file:${rest}`, [
          "100644",
          rest,
          hashObject("blob", bytes),
        ]);
      } else {
        const dirName = rest.slice(0, slash);
        const dirKey = `dir:${dirName}`;
        if (!children.has(dirKey)) {
          const childPrefix = prefix ? `${prefix}/${dirName}` : dirName;
          children.set(dirKey, [
            "40000",
            dirName,
            buildDirectoryTree(childPrefix),
          ]);
        }
      }
    }
    return saveTree([...children.values()]);
  }

  const skillTree = buildDirectoryTree("");
  const folderSegments = folder.split("/");
  let currentTree = skillTree;
  for (let i = folderSegments.length - 1; i >= 0; i--) {
    currentTree = saveTree([["40000", folderSegments[i], currentTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${currentTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashObject("commit", commitBody);

  return {
    commit,
    fileMap,
    snapshot(orderedPaths) {
      const paths = orderedPaths ?? [...fileMap.keys()];
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees: { ...trees } },
        entries: paths.map((path) => {
          const bytes = fileMap.get(path);
          assert.ok(bytes, `missing fixture bytes for ${path}`);
          return {
            path,
            kind: "file",
            executable: false,
            bytes: new Uint8Array(bytes),
          };
        }),
      };
    },
  };
}

async function createCacheRoot(t) {
  const created = await mkdtemp(join(tmpdir(), "case-recombination-"));
  const root = await realpath(created);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function assertCachedBytes(cached, expectedMap) {
  const expectedFiles = [...expectedMap.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(cached.files, expectedFiles);
  for (const [relativePath, expectedBytes] of expectedMap) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(
      actual,
      expectedBytes,
      `bytes mismatch for ${relativePath}`,
    );
  }
}

async function assertRefusedBeforePublication({
  cacheRoot,
  pin,
  orderedPaths,
  expectedBefore,
}) {
  let writeAttempts = 0;
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: pin.commit,
        cacheRoot,
        readSnapshot: async () => pin.snapshot(orderedPaths),
        writeFile: async () => {
          writeAttempts += 1;
          throw new Error("writeFile must not run for a refused snapshot");
        },
      }),
    /Duplicate portable snapshot path/i,
  );
  assert.equal(writeAttempts, 0);

  const conflictKey = cacheKeyFor(pin.commit);
  const after = (await readdir(cacheRoot)).sort();
  assert.deepEqual(
    after.filter((name) => name.startsWith(conflictKey)),
    [],
    "refused pin must not publish a cache slot",
  );
  assert.deepEqual(
    after.filter((name) => name.startsWith(".entry-")),
    expectedBefore.filter((name) => name.startsWith(".entry-")),
    "refused pin must not leave new staging directories",
  );
  assert.deepEqual(after, expectedBefore);

  // Confirm a retry misses the cache and invokes the reader again.
  let retryReads = 0;
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: pin.commit,
        cacheRoot,
        readSnapshot: async () => {
          retryReads += 1;
          throw new Error("refused pin was not cached");
        },
      }),
    /refused pin was not cached/,
  );
  assert.equal(retryReads, 1);
}

const SKILL_BYTES = Buffer.from(
  "---\nname: recombined-names\ndescription: inert synthetic fixture\n---\n",
  "utf8",
);

const EQUIVALENT_PAIRS = [
  {
    label: "armenian-ligature-vs-expanded-uppercase",
    left: ARMENIAN_LIGATURE,
    right: ARMENIAN_UPPER_EXPANDED,
    expectedKey: "\u0574\u0576",
    splitLeft: "\u0544/\u0546",
    splitRight: ARMENIAN_LIGATURE,
  },
  {
    label: "latin-ff-i-vs-f-fi-cross-boundary",
    left: LATIN_FF_THEN_I,
    right: LATIN_F_THEN_FI,
    expectedKey: "ffi",
    splitLeft: "\uFB00/i",
    splitRight: "f/\uFB01",
  },
  {
    label: "combined-armenian-and-latin-recombination",
    left: COMBINED_LIGATURE,
    right: COMBINED_EXPANDED,
    expectedKey: "\u0574\u0576ffi",
    splitLeft: `\u0544/\u0546${LATIN_FF_THEN_I}`,
    splitRight: `${ARMENIAN_LIGATURE}\uFB00/i`,
  },
];

test("establishes portable key equivalence for Armenian and Latin boundary-crossing pairs", () => {
  for (const pair of EQUIVALENT_PAIRS) {
    assert.notEqual(pair.left, pair.right, `${pair.label}: raw strings differ`);
    assert.notEqual(
      pair.left.normalize("NFD"),
      pair.right.normalize("NFD"),
      `${pair.label}: NFD alone must not equate them`,
    );
    assert.equal(
      portablePathKey(pair.left),
      pair.expectedKey,
      `${pair.label}: left expands to expected key`,
    );
    assert.equal(
      portablePathKey(pair.right),
      pair.expectedKey,
      `${pair.label}: right expands to expected key`,
    );
    assert.equal(
      portablePathKey(pair.left),
      portablePathKey(pair.right),
      `${pair.label}: portable keys match after recombination`,
    );
    assert.notEqual(
      portablePathKey(pair.splitLeft),
      portablePathKey(pair.left),
      `${pair.label}: real path separator breaks recombination`,
    );
    assert.notEqual(
      portablePathKey(pair.splitLeft),
      portablePathKey(pair.splitRight),
      `${pair.label}: split controls remain distinct`,
    );
  }
});

test("refuses colliding parent directories with disjoint children, accepts corrected checkout and replays offline", async (t) => {
  for (const pair of EQUIVALENT_PAIRS) {
    for (const order of [
      { label: "left-first", first: pair.left, second: pair.right },
      { label: "right-first", first: pair.right, second: pair.left },
    ]) {
      await t.test(`${pair.label} (${order.label})`, async (st) => {
        const cacheRoot = await createCacheRoot(st);
        const firstPath = `refs/${order.first}/alpha.txt`;
        const secondPath = `refs/${order.second}/beta.txt`;

        const conflictingPin = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", SKILL_BYTES],
            [firstPath, Buffer.from("inert alpha bytes\n", "utf8")],
            [secondPath, Buffer.from("inert beta bytes\n", "utf8")],
          ]),
          timestamp: 1700010000,
          message: `conflicting parents ${pair.label}`,
        });

        await assertRefusedBeforePublication({
          cacheRoot,
          pin: conflictingPin,
          orderedPaths: ["SKILL.md", firstPath, secondPath],
          expectedBefore: [],
        });

        const correctedPin = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", SKILL_BYTES],
            [
              `refs/${pair.left}/alpha.txt`,
              Buffer.from("corrected alpha bytes\n", "utf8"),
            ],
            [
              `refs/${pair.left}/beta.txt`,
              Buffer.from("corrected beta bytes\n", "utf8"),
            ],
          ]),
          timestamp: 1700010001,
          message: `corrected parents ${pair.label}`,
        });

        const checkedOut = await cacheSkillFolder({
          repository,
          folder,
          commit: correctedPin.commit,
          cacheRoot,
          readSnapshot: async () => correctedPin.snapshot(),
        });
        await assertCachedBytes(checkedOut, correctedPin.fileMap);

        // Refusing the conflicting pin again leaves the corrected checkout untouched.
        const entriesWithCorrected = (await readdir(cacheRoot)).sort();
        await assertRefusedBeforePublication({
          cacheRoot,
          pin: conflictingPin,
          orderedPaths: ["SKILL.md", firstPath, secondPath],
          expectedBefore: entriesWithCorrected,
        });

        // Exact offline replay of the corrected checkout.
        let offlineReads = 0;
        const replayed = await cacheSkillFolder({
          repository,
          folder,
          commit: correctedPin.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error("offline replay must not call readSnapshot");
          },
        });
        assert.equal(offlineReads, 0);
        assert.deepEqual(replayed, checkedOut);
        await assertCachedBytes(replayed, correctedPin.fileMap);
      });
    }
  }
});

test("refuses file competing with directory under recombined names, accepts corrected checkout and replays offline", async (t) => {
  for (const pair of EQUIVALENT_PAIRS) {
    for (const variant of [
      { label: "file-left-dir-right", file: pair.left, dir: pair.right },
      { label: "file-right-dir-left", file: pair.right, dir: pair.left },
    ]) {
      await t.test(`${pair.label} (${variant.label})`, async (st) => {
        const cacheRoot = await createCacheRoot(st);
        const filePath = `nested/${variant.file}`;
        const childPath = `nested/${variant.dir}/child.txt`;

        const conflictingPin = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", SKILL_BYTES],
            [filePath, Buffer.from("competing file bytes\n", "utf8")],
            [childPath, Buffer.from("competing directory child\n", "utf8")],
          ]),
          timestamp: 1700020000,
          message: `file vs dir conflict ${pair.label}`,
        });

        await assertRefusedBeforePublication({
          cacheRoot,
          pin: conflictingPin,
          orderedPaths: ["SKILL.md", filePath, childPath],
          expectedBefore: [],
        });

        const correctedPin = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", SKILL_BYTES],
            [
              `nested/${variant.file}.txt`,
              Buffer.from("renamed file bytes\n", "utf8"),
            ],
            [childPath, Buffer.from("directory child bytes\n", "utf8")],
          ]),
          timestamp: 1700020001,
          message: `corrected file vs dir ${pair.label}`,
        });

        const checkedOut = await cacheSkillFolder({
          repository,
          folder,
          commit: correctedPin.commit,
          cacheRoot,
          readSnapshot: async () => correctedPin.snapshot(),
        });
        await assertCachedBytes(checkedOut, correctedPin.fileMap);

        let offlineReads = 0;
        const replayed = await cacheSkillFolder({
          repository,
          folder,
          commit: correctedPin.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error("offline replay must not call readSnapshot");
          },
        });
        assert.equal(offlineReads, 0);
        assert.deepEqual(replayed, checkedOut);
        await assertCachedBytes(replayed, correctedPin.fileMap);
      });
    }
  }
});

test("accepts control where the same expanded text is divided by a real path separator", async (t) => {
  for (const pair of EQUIVALENT_PAIRS) {
    await t.test(pair.label, async (st) => {
      const cacheRoot = await createCacheRoot(st);
      const controlPin = buildSkillCommit({
        fileMap: new Map([
          ["SKILL.md", SKILL_BYTES],
          [
            `control/${pair.splitLeft}/part-a.txt`,
            Buffer.from("separated spelling A\n", "utf8"),
          ],
          [
            `control/${pair.splitRight}/part-b.txt`,
            Buffer.from("separated spelling B\n", "utf8"),
          ],
          [
            `control/${pair.left}/flat.txt`,
            Buffer.from("unsplit spelling\n", "utf8"),
          ],
        ]),
        timestamp: 1700030000,
        message: `separator control ${pair.label}`,
      });

      const checkedOut = await cacheSkillFolder({
        repository,
        folder,
        commit: controlPin.commit,
        cacheRoot,
        readSnapshot: async () => controlPin.snapshot(),
      });
      await assertCachedBytes(checkedOut, controlPin.fileMap);

      let offlineReads = 0;
      const replayed = await cacheSkillFolder({
        repository,
        folder,
        commit: controlPin.commit,
        cacheRoot,
        readSnapshot: async () => {
          offlineReads += 1;
          throw new Error("offline replay must not call readSnapshot");
        },
      });
      assert.equal(offlineReads, 0);
      assert.deepEqual(replayed, checkedOut);
      await assertCachedBytes(replayed, controlPin.fileMap);
    });
  }
});
