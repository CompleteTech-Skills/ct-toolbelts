import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/single-materialization";
const folder = "skills/single-pass";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeSnapshot(files, extraDirectories = []) {
  const trees = {};
  const writeTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootMap = new Map();
  const ensureDir = (dirPath) => {
    let current = rootMap;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment)) current.set(segment, new Map());
      const next = current.get(segment);
      assert.ok(next instanceof Map, `conflict creating directory ${dirPath}`);
      current = next;
    }
    return current;
  };

  for (const dir of extraDirectories) ensureDir(dir);
  for (const file of files) {
    const segments = file.path.split("/");
    const parent =
      segments.length > 1
        ? ensureDir(segments.slice(0, -1).join("/"))
        : rootMap;
    parent.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: objectId("blob", file.bytes),
    });
  }

  const buildTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = buildTree(rootMap);
  for (const segment of folder.split("/").reverse()) {
    rootTree = writeTree([["40000", segment, rootTree]]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000200 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsingle materialization fixture\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => {
      const entry = {
        path: file.path,
        kind: "file",
        executable: Boolean(file.executable),
      };
      Object.defineProperty(entry, "bytes", {
        enumerable: true,
        configurable: true,
        get: file.getBytes,
      });
      return entry;
    }),
  };
}

function makePattern(size, seed) {
  const out = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}

async function listInventory(root) {
  const files = [];
  const directories = [];
  async function visit(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const fullPath = join(dir, item.name);
      assert.equal(
        item.isSymbolicLink(),
        false,
        `unexpected link: ${fullPath}`,
      );
      const rel = relative(root, fullPath).split(sep).join("/");
      if (item.isDirectory()) {
        directories.push(rel);
        await visit(fullPath);
      } else if (item.isFile()) {
        files.push(rel);
      } else {
        assert.fail(`unexpected entry type: ${fullPath}`);
      }
    }
  }
  await visit(root);
  return {
    files: files.sort(),
    directories: directories.sort(),
  };
}

test("materializes and reads supplied snapshot bytes once per file", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-single-mat-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const largeA = makePattern(512 * 1024 + 13, 7);
  const largeB = makePattern(768 * 1024 + 29, 19);
  const skillBytes = Buffer.from(
    "---\nname: single-pass\ndescription: Single materialization fixture\n---\n# Single pass\n",
  );
  const scriptBytes = Buffer.from("#!/bin/sh\necho fixture\n");
  const emptyBytes = Buffer.alloc(0);

  // Pack all payloads inside one shared backing buffer at non-zero offsets.
  const pad = 17;
  const totalSize =
    pad +
    skillBytes.length +
    pad +
    largeA.length +
    pad +
    largeB.length +
    pad +
    scriptBytes.length +
    pad;
  const backing = Buffer.alloc(totalSize, 0xaa);
  let cursor = pad;
  const place = (data) => {
    const start = cursor;
    data.copy(backing, start);
    cursor += data.length + pad;
    return backing.subarray(start, start + data.length);
  };

  const specs = [
    {
      path: "SKILL.md",
      expected: Buffer.from(skillBytes),
      view: place(skillBytes),
      executable: false,
    },
    {
      path: "references/nested/large-a.bin",
      expected: Buffer.from(largeA),
      view: place(largeA),
      executable: false,
    },
    {
      path: "references/nested/deep/large-b.bin",
      expected: Buffer.from(largeB),
      view: place(largeB),
      executable: false,
    },
    {
      path: "references/empty-slice.bin",
      expected: Buffer.alloc(0),
      view: backing.subarray(cursor, cursor),
      executable: false,
    },
    {
      path: "assets/empty.dat",
      expected: Buffer.alloc(0),
      view: emptyBytes,
      executable: false,
    },
    {
      path: "scripts/run.sh",
      expected: Buffer.from(scriptBytes),
      view: place(scriptBytes),
      executable: true,
    },
  ];

  const byteReads = new Map(specs.map((spec) => [spec.path, 0]));
  const files = specs.map((spec) => ({
    path: spec.path,
    bytes: spec.expected,
    executable: spec.executable,
    getBytes: () => {
      byteReads.set(spec.path, byteReads.get(spec.path) + 1);
      return spec.view;
    },
  }));

  const snapshot = makeSnapshot(files, ["references/empty-dir"]);
  let snapshotReads = 0;
  let stagedWrites = 0;

  const cold = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      snapshotReads++;
      assert.deepEqual(identity, {
        repository,
        folder,
        commit: snapshot.commit,
      });
      return snapshot;
    },
    writeFile: async (path, bytes) => {
      stagedWrites++;
      await writeFile(path, bytes);
      // Corrupt the backing buffer on the first write to prove staging reads
      // from an already materialized copy.
      backing.fill(0x55);
    },
  });

  assert.equal(snapshotReads, 1);
  assert.equal(stagedWrites, specs.length);
  for (const spec of specs) {
    assert.equal(
      byteReads.get(spec.path),
      1,
      `expected exactly one read of supplied bytes for ${spec.path}`,
    );
  }

  const expectedFiles = specs.map((spec) => spec.path).sort();
  assert.deepEqual(cold.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  assert.deepEqual(cold.files, expectedFiles);

  const inventory = await listInventory(cold.path);
  assert.deepEqual(inventory, {
    files: expectedFiles,
    directories: [
      "assets",
      "references",
      "references/empty-dir",
      "references/nested",
      "references/nested/deep",
      "scripts",
    ],
  });

  for (const spec of specs) {
    const target = join(cold.path, ...spec.path.split("/"));
    assert.deepEqual(await readFile(target), spec.expected, spec.path);
    if (process.platform !== "win32") {
      const mode = (await lstat(target)).mode & 0o7111;
      assert.equal(mode, spec.executable ? 0o111 : 0, `mode for ${spec.path}`);
    }
  }

  const offline = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("offline reader must never run");
    },
  });
  assert.deepEqual(offline, cold);
  for (const spec of specs) {
    assert.equal(
      byteReads.get(spec.path),
      1,
      `offline reopen must not read supplied bytes for ${spec.path}`,
    );
  }
});

test("still rejects portable path clashes against verified directories", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-single-mat-clash-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const files = [
    {
      path: "SKILL.md",
      bytes: Buffer.from("# Skill\n"),
      executable: false,
      getBytes: () => Buffer.from("# Skill\n"),
    },
    {
      path: "docs",
      bytes: Buffer.from("file colliding with directory case\n"),
      executable: false,
      getBytes: () => Buffer.from("file colliding with directory case\n"),
    },
  ];
  const snapshot = makeSnapshot(files, ["Docs"]);

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => snapshot,
    }),
    /Duplicate portable snapshot path|File and directory conflict/,
  );

  assert.deepEqual(await readdir(cacheRoot), []);
});
