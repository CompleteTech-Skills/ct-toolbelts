import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/legacy-refresh";
const folder = "skills/example";
const legacyFiles = {
  "SKILL.md": Buffer.from("# Example\r\n"),
  "ref/guide.md": Buffer.from("Guide\n"),
  "ref/asset.bin": Buffer.from([0, 255, 128, 13, 10, 0]),
};

function objectId(type, body) {
  return createHash("sha1")
    .update(`${type} ${body.length}\0`)
    .update(body)
    .digest("hex");
}

// Keep both spellings in Git objects even on a case-insensitive volume.
function snapshotReader(t, files) {
  const root = {};
  const entries = [];
  for (const [path, bytes] of Object.entries(files)) {
    const parts = `${folder}/${path}`.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory[part] ??= {};
      directory = directory[part];
    }
    directory[parts.at(-1)] = bytes;
    entries.push({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    });
  }

  const trees = {};
  function tree(directory) {
    const parts = [];
    for (const name of Object.keys(directory).sort()) {
      const child = directory[name];
      const file = Buffer.isBuffer(child);
      const id = file ? objectId("blob", child) : tree(child);
      parts.push(
        Buffer.from(`${file ? "100644" : "40000"} ${name}\0`),
        Buffer.from(id, "hex"),
      );
    }
    const body = Buffer.concat(parts);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${tree(root)}\nauthor ${author}\ncommitter ${author}\n\nLegacy refresh\n`,
  );
  const identity = { repository, folder, commit: objectId("commit", body) };
  const git = { commit: body.toString("base64"), trees };
  const readSnapshot = t.mock.fn(async (pin) => {
    assert.deepEqual(pin, identity);
    return { ...identity, complete: true, git, entries };
  });
  return { identity, readSnapshot };
}

async function contents(directory) {
  const result = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    assert.ok(entry.isFile() || entry.isDirectory());
    result[entry.name] = entry.isDirectory()
      ? await contents(path)
      : await readFile(path);
  }
  return result;
}

async function setup(t, identity) {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "legacy-case-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  // Seed the exact pin's old layout with just the portable subset. The
  // current cache cannot publish a seed containing the colliding pair.
  const key = createHash("sha256")
    .update(JSON.stringify([repository, folder, identity.commit]))
    .digest("hex");
  const legacy = join(cacheRoot, key);
  const files = [];
  for (const [path, bytes] of Object.entries(legacyFiles)) {
    const target = join(legacy, "payload", ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  await writeFile(
    join(legacy, "manifest.json"),
    JSON.stringify({ identity, files }),
  );

  const options = { cacheRoot, ...identity };
  const before = await contents(cacheRoot);
  await assert.rejects(
    cacheSkillFolder({
      ...options,
      readSnapshot: async () => {
        throw new Error("offline");
      },
    }),
    /Legacy cache requires a fresh snapshot/,
  );
  assert.deepEqual(await contents(cacheRoot), before);
  return { options, legacy };
}

async function assertExact(cached, identity, files) {
  assert.deepEqual(cached.identity, identity);
  assert.deepEqual(cached.files, Object.keys(files).sort());
  for (const [path, bytes] of Object.entries(files)) {
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      bytes,
    );
  }
}

async function assertOffline(t, cacheRoot, cached, files) {
  const readSnapshot = t.mock.fn(async () =>
    assert.fail("cached pin must reopen offline"),
  );
  const reopened = await cacheSkillFolder({
    cacheRoot,
    ...cached.identity,
    readSnapshot,
  });
  assert.equal(readSnapshot.mock.callCount(), 0);
  assert.deepEqual(reopened, cached);
  await assertExact(reopened, cached.identity, files);
}

for (const [conflict, path] of [
  ["file names", "ref/Guide.md"],
  ["parent folders with distinct children", "Ref/other.md"],
]) {
  test(`legacy refresh refuses case-conflicting ${conflict} on both attempts`, async (t) => {
    const { identity, readSnapshot } = snapshotReader(t, {
      ...legacyFiles,
      [path]: Buffer.from("Different contents\n"),
    });
    const { options } = await setup(t, identity);
    const neighborFiles = {
      "SKILL.md": Buffer.from("# Neighbor\n"),
      "ref/guide.md": Buffer.from("Another revision\n"),
    };
    const neighbor = snapshotReader(t, neighborFiles);
    const cached = await cacheSkillFolder({
      cacheRoot: options.cacheRoot,
      ...neighbor.identity,
      readSnapshot: neighbor.readSnapshot,
    });
    assert.equal(neighbor.readSnapshot.mock.callCount(), 1);
    await assertExact(cached, neighbor.identity, neighborFiles);

    const before = await contents(options.cacheRoot);
    const writer = t.mock.fn(async () =>
      assert.fail("unexpected payload write"),
    );
    for (let attempt = 1; attempt <= 2; attempt++) {
      await assert.rejects(
        cacheSkillFolder({ ...options, readSnapshot, writeFile: writer }),
        { message: /^Duplicate portable snapshot path:/ },
      );
      assert.equal(readSnapshot.mock.callCount(), attempt);
      assert.equal(writer.mock.callCount(), 0);
      // Includes every publication, staging directory, manifest and payload.
      assert.deepEqual(await contents(options.cacheRoot), before);
      await assertOffline(t, options.cacheRoot, cached, neighborFiles);
    }
  });
}

test("legacy refresh publishes consistent parent spelling and reopens all bytes offline", async (t) => {
  const files = {
    ...legacyFiles,
    "ref/other.md": Buffer.from("Different contents\n"),
  };
  const { identity, readSnapshot } = snapshotReader(t, files);
  const { options, legacy } = await setup(t, identity);
  const before = await contents(legacy);

  const refreshed = await cacheSkillFolder({ ...options, readSnapshot });
  assert.equal(readSnapshot.mock.callCount(), 1);
  assert.notEqual(refreshed.path, join(legacy, "payload"));
  await assertExact(refreshed, identity, files);
  await assertOffline(t, options.cacheRoot, refreshed, files);
  assert.deepEqual(await contents(legacy), before);
});
