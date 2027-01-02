import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const repository = "example-org/folder-alphabet-fixture";
const dummyCommit = "0123456789abcdef0123456789abcdef01234567";

const makeBelt = (path) => ({
  format_version: 1,
  name: "folder-alphabet-contract",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "alphabet-sample",
      repo: `github.com/${repository}`,
      path,
      commit: dummyCommit,
    },
  ],
});

function formatBeltWithPathLine(belt) {
  const text = JSON.stringify(belt, null, 2);
  const lines = text.split("\n");
  const index = lines.findIndex((line) => /^\s*"path"\s*:/.test(line));
  assert.ok(index >= 0, "formatted belt contains a path line");
  return { text, line: index + 1 };
}

function assertAjvRejected(validate, belt, expectedKeyword, mode, label) {
  assert.equal(validate(belt), false, `${mode} Ajv should reject ${label}`);
  const errors = validate.errors ?? [];
  const pathErrors = errors.filter(
    (error) => error.instancePath === "/items/0/path",
  );
  assert.ok(
    pathErrors.some((error) => error.keyword === expectedKeyword),
    `${mode} Ajv expected ${expectedKeyword} at /items/0/path for ${label}, got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === "/items/0/path" ||
        (error.keyword === "oneOf" && error.instancePath === "/items/0") ||
        (error.keyword === "required" &&
          error.instancePath === "/items/0" &&
          error.params.missingProperty === "server") ||
        (error.keyword === "allOf" && error.instancePath === ""),
    ),
    `${mode} Ajv reported unrelated errors for ${label}: ${JSON.stringify(errors)}`,
  );
}

function assertReaderRejected(text, expectedLine, mode, label) {
  const result = readBelt(text, mode);
  assert.equal(result.ok, false, `${mode} readBelt should reject ${label}`);
  assert.ok(
    result.problems.some(
      (problem) =>
        problem.field === "items[0].path" && problem.line === expectedLine,
    ),
    `${mode} readBelt expected items[0].path at line ${expectedLine} for ${label}, got ${JSON.stringify(result.problems)}`,
  );
  assert.ok(
    result.problems.every((problem) => problem.field === "items[0].path"),
    `${mode} readBelt reported unrelated fields for ${label}: ${JSON.stringify(result.problems)}`,
  );
}

function buildAlphabetCases() {
  const allowed = [];
  for (let code = 65; code <= 90; code++)
    allowed.push(String.fromCharCode(code)); // A-Z
  for (let code = 97; code <= 122; code++)
    allowed.push(String.fromCharCode(code)); // a-z
  for (let code = 48; code <= 57; code++)
    allowed.push(String.fromCharCode(code)); // 0-9
  allowed.push(".", "_", "-");

  const cases = [{ label: "root dot", path: ".", expected: true }];

  for (const ch of allowed) {
    if (ch !== ".") {
      cases.push({
        label: `single ${JSON.stringify(ch)}`,
        path: ch,
        expected: true,
      });
    }
    cases.push(
      { label: `start ${JSON.stringify(ch)}`, path: `${ch}a`, expected: true },
      {
        label: `middle ${JSON.stringify(ch)}`,
        path: `a${ch}b`,
        expected: true,
      },
      { label: `end ${JSON.stringify(ch)}`, path: `a${ch}`, expected: true },
    );
  }

  for (const path of [
    "...",
    "skills/...",
    ".hidden",
    "a..b",
    "..a",
    "a..",
    "a/b",
    "a/b/c",
    "A/0/._-",
    "a".repeat(240),
  ]) {
    cases.push({
      label: `valid ${JSON.stringify(path)}`,
      path,
      expected: true,
    });
  }

  // Immediate ASCII neighbors outside allowed ranges plus delimiters/controls/non-ASCII.
  const rejectedChars = [
    ",", // 44, before '-' (45)
    ":", // 58, after '9' (57)
    "@", // 64, before 'A' (65)
    "[", // 91, after 'Z' (90)
    "^", // 94, before '_' (95)
    "`", // 96, between '_' (95) and 'a' (97)
    "{", // 123, after 'z' (122)
    " ",
    "\t",
    "\n",
    "\r",
    "\0",
    "\\",
    "~",
    "!",
    "#",
    "*",
    "?",
    "<",
    ">",
    '"',
    "|",
    "é",
    "ß",
  ];
  for (const ch of rejectedChars) {
    cases.push(
      {
        label: `rejected start ${JSON.stringify(ch)}`,
        path: `${ch}a`,
        expected: false,
        keyword: "pattern",
      },
      {
        label: `rejected middle ${JSON.stringify(ch)}`,
        path: `a${ch}b`,
        expected: false,
        keyword: "pattern",
      },
      {
        label: `rejected end ${JSON.stringify(ch)}`,
        path: `a${ch}`,
        expected: false,
        keyword: "pattern",
      },
    );
  }

  for (const path of [
    "",
    "/",
    "//",
    "/a",
    "a/",
    "a//b",
    "./",
    "/.",
    "./a",
    "a/./b",
    "a/.",
    "..",
    "../",
    "/..",
    "../a",
    "a/../b",
    "a/..",
  ]) {
    cases.push({
      label: `boundary ${JSON.stringify(path)}`,
      path,
      expected: false,
      keyword: "pattern",
    });
  }

  cases.push({
    label: "maxLength + 1",
    path: "a".repeat(241),
    expected: false,
    keyword: "maxLength",
  });

  return cases;
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-alphabet-cache-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function buildPinnedTree(items, algorithm = "sha1", message = "alphabet tree") {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");

  const rootNode = { dirs: new Map(), files: new Map() };
  for (const { folder, skillBytes } of items) {
    const parts = folder === "." ? [] : folder.split("/");
    let node = rootNode;
    for (const segment of parts) {
      let next = node.dirs.get(segment);
      if (!next) {
        next = { dirs: new Map(), files: new Map() };
        node.dirs.set(segment, next);
      }
      node = next;
    }
    node.files.set("SKILL.md", Buffer.from(skillBytes));
  }

  function writeTree(node) {
    const entries = [
      ...[...node.files.entries()].map(([name, bytes]) => ({
        mode: "100644",
        name,
        sortKey: Buffer.from(name, "utf8"),
        id: objectId("blob", bytes),
      })),
      ...[...node.dirs.entries()].map(([name, child]) => ({
        mode: "40000",
        name,
        sortKey: Buffer.from(`${name}/`, "utf8"),
        id: writeTree(child),
      })),
    ].sort((a, b) => Buffer.compare(a.sortKey, b.sortKey));

    const body = Buffer.concat(
      entries.flatMap((entry) => [
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTreeId = writeTree(rootNode);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const bytesByFolder = new Map(
    items.map(({ folder, skillBytes }) => [folder, Buffer.from(skillBytes)]),
  );

  return {
    repository,
    commit,
    getSnapshot(folder) {
      const skillBytes = bytesByFolder.get(folder);
      assert.ok(skillBytes, `missing fixture bytes for ${folder}`);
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
    },
  };
}

const offline = async () => {
  throw new Error("Offline reuse must not retrieve snapshots");
};

test("complete folder alphabet table agrees across strict Ajv and readBelt", () => {
  const cases = buildAlphabetCases();
  for (const row of cases) {
    const belt = makeBelt(row.path);
    const { text, line } = formatBeltWithPathLine(belt);
    if (row.expected) {
      assert.equal(validateLocal(belt), true, `local Ajv: ${row.label}`);
      assert.equal(validatePortable(belt), true, `portable Ajv: ${row.label}`);
      assert.equal(
        readBelt(text, "local").ok,
        true,
        `local readBelt: ${row.label}`,
      );
      assert.equal(
        readBelt(text, "portable").ok,
        true,
        `portable readBelt: ${row.label}`,
      );
    } else {
      assertAjvRejected(validateLocal, belt, row.keyword, "local", row.label);
      assertAjvRejected(
        validatePortable,
        belt,
        row.keyword,
        "portable",
        row.label,
      );
      assertReaderRejected(text, line, "local", row.label);
      assertReaderRejected(text, line, "portable", row.label);
    }
  }
});

test("representative alphabet spellings and case-distinct folders reopen offline byte-for-byte", async (t) => {
  const trees = [
    buildPinnedTree(
      [{ folder: ".", skillBytes: "# Root dot skill\n" }],
      "sha1",
      "root dot",
    ),
    buildPinnedTree(
      [
        "Alpha",
        "alpha",
        "Case/Mix",
        "case/mix",
        "0start",
        "m5mid",
        "end9",
        ".dot",
        "a.b",
        "end.",
        "...",
        "a..b",
        "_under",
        "a_b",
        "end_",
        "-dash",
        "a-b",
        "end-",
        "A/0/._-/z9",
      ].map((folder) => ({
        folder,
        skillBytes: `# Skill for ${folder}\n`,
      })),
      "sha1",
      "class representatives",
    ),
    buildPinnedTree(
      ["Z_0-.a", "z_0-.A"].map((folder) => ({
        folder,
        skillBytes: `# SHA-256 skill for ${folder}\n`,
      })),
      "sha256",
      "sha256 case distinct",
    ),
  ];

  const root = await sandbox(t);
  const openedByKey = new Map();

  const manifest = [
    { tree: trees[0], folders: ["."] },
    {
      tree: trees[1],
      folders: [
        "Alpha",
        "alpha",
        "Case/Mix",
        "case/mix",
        "0start",
        "m5mid",
        "end9",
        ".dot",
        "a.b",
        "end.",
        "...",
        "a..b",
        "_under",
        "a_b",
        "end_",
        "-dash",
        "a-b",
        "end-",
        "A/0/._-/z9",
      ],
    },
    { tree: trees[2], folders: ["Z_0-.a", "z_0-.A"] },
  ];

  for (const { tree, folders } of manifest) {
    for (const folder of folders) {
      const belt = makeBelt(folder);
      assert.equal(validateLocal(belt), true, `local Ajv: ${folder}`);
      assert.equal(validatePortable(belt), true, `portable Ajv: ${folder}`);
      const { text } = formatBeltWithPathLine(belt);
      assert.equal(
        readBelt(text, "local").ok,
        true,
        `local readBelt: ${folder}`,
      );
      assert.equal(
        readBelt(text, "portable").ok,
        true,
        `portable readBelt: ${folder}`,
      );

      const snapshot = tree.getSnapshot(folder);
      const expectedBytes = Buffer.from(snapshot.entries[0].bytes);
      let reads = 0;
      const stored = await cacheSkillFolder({
        repository: tree.repository,
        folder,
        commit: tree.commit,
        cacheRoot: root,
        readSnapshot: async () => {
          reads++;
          return snapshot;
        },
      });
      assert.equal(reads, 1, `initial store reads once for ${folder}`);
      assert.equal(stored.identity.folder, folder);

      const reopened = await cacheSkillFolder({
        repository: tree.repository,
        folder,
        commit: tree.commit,
        cacheRoot: root,
        readSnapshot: offline,
      });
      assert.equal(reopened.identity.folder, folder);
      assert.equal(reopened.path, stored.path);
      const actualBytes = await readFile(join(reopened.path, "SKILL.md"));
      assert.equal(
        Buffer.compare(actualBytes, expectedBytes),
        0,
        `offline bytes match for ${folder}`,
      );
      openedByKey.set(`${tree.commit}:${folder}`, {
        path: reopened.path,
        bytes: actualBytes,
      });
    }
  }

  for (const [commit, upper, lower] of [
    [trees[1].commit, "Alpha", "alpha"],
    [trees[1].commit, "Case/Mix", "case/mix"],
    [trees[2].commit, "Z_0-.a", "z_0-.A"],
  ]) {
    const a = openedByKey.get(`${commit}:${upper}`);
    const b = openedByKey.get(`${commit}:${lower}`);
    assert.notEqual(
      a.path,
      b.path,
      `case-distinct cache folders stay separate: ${upper} vs ${lower}`,
    );
    assert.notEqual(
      Buffer.compare(a.bytes, b.bytes),
      0,
      `case-distinct SKILL.md bytes differ: ${upper} vs ${lower}`,
    );
  }
});

test("schema-rejected nonportable Git folder names are distinct from raw cache identity checks", async (t) => {
  const nonAlphabet = ["skills/has space", "skills/é"];
  const root = await sandbox(t);
  const tree = buildPinnedTree(
    nonAlphabet.map((folder) => ({
      folder,
      skillBytes: `# Non-belt Git folder ${folder}\n`,
    })),
    "sha1",
    "nonportable git names",
  );

  for (const folder of nonAlphabet) {
    const belt = makeBelt(folder);
    const { text, line } = formatBeltWithPathLine(belt);
    assertAjvRejected(validateLocal, belt, "pattern", "local", folder);
    assertAjvRejected(validatePortable, belt, "pattern", "portable", folder);
    assertReaderRejected(text, line, "local", folder);
    assertReaderRejected(text, line, "portable", folder);

    const snapshot = tree.getSnapshot(folder);
    const stored = await cacheSkillFolder({
      repository: tree.repository,
      folder,
      commit: tree.commit,
      cacheRoot: root,
      readSnapshot: async () => snapshot,
    });
    const reopened = await cacheSkillFolder({
      repository: tree.repository,
      folder,
      commit: tree.commit,
      cacheRoot: root,
      readSnapshot: offline,
    });
    assert.equal(reopened.path, stored.path);
    const actualBytes = await readFile(join(reopened.path, "SKILL.md"));
    assert.equal(
      Buffer.compare(actualBytes, Buffer.from(snapshot.entries[0].bytes)),
      0,
      `raw cache reopened ${folder} without assuming nonportable rejection`,
    );
  }
});
