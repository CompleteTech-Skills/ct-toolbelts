import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { measureLibraryOriginStorageAmplification } from "../packages/core/src/library-origin-storage-amplification.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const NAME = "storage-twin";
const V1 = "1.0.0";
const V2 = "2.0.0";

// Match the measurement's initial YAML so its first sample has an independent
// on-disk comparison before the two origins start changing separately.
function belt(version, description) {
  const text = [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: example",
    "    repo: github.com/example/skills",
    "    path: skills/example",
    `    commit: ${"a".repeat(40)}`,
    "",
  ].join("\n");
  return { version, text };
}

async function store(library, origin, { version, text }, previous) {
  const result = previous
    ? await library.replaceIfUnchanged(previous.id, previous.text, text, origin)
    : await library.put(text, origin);
  assert.equal(result.status, "stored");
  const { id, storedAt } = result.entry;
  if (previous) assert.equal(id, previous.id);
  assert.deepEqual(result.entry, {
    id,
    origin,
    storedAt,
    name: NAME,
    version,
    text,
  });
  return result.entry;
}

async function checkRetained(root, library, saved, imported) {
  const directory = await readLibraryVersionDirectory(library);
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.problems, { unreadable: [], rejected: [] });

  const versions = [];
  for (const version of [V1, V2]) {
    const copies = [imported, saved]
      .filter((entry) => entry.version === version)
      .map(({ text, ...copy }) => copy);
    if (copies.length) versions.push({ name: NAME, version, copies });
    assert.deepEqual(directory.find(NAME, version), {
      name: NAME,
      version,
      status: copies.length ? "found" : "absent",
      complete: true,
      problems: { unreadable: [], rejected: [] },
      copies,
    });
  }
  assert.deepEqual(directory.names, [{ name: NAME, versions }]);

  const names = (await readdir(root)).filter((name) => name.endsWith(".json"));
  assert.deepEqual(
    names.sort(),
    [`${saved.id}.json`, `${imported.id}.json`].sort(),
  );
  const files = [];
  let persistedBytes = 0;
  for (const entry of [saved, imported]) {
    const { id, origin, storedAt, text } = entry;
    assert.deepEqual(await library.get(id), entry);
    const path = join(root, `${id}.json`);
    const raw = await readFile(path);
    const { size } = await stat(path);
    assert.equal(size, raw.byteLength);
    assert.deepEqual(JSON.parse(raw.toString("utf8")), {
      format: 1,
      origin,
      storedAt,
      text,
    });
    const textUtf8Bytes = Buffer.byteLength(text, "utf8");
    assert.ok(size > textUtf8Bytes);
    files.push({
      origin,
      persistedBytes: size,
      textUtf8Bytes,
      characterCount: text.length,
      overheadBytes: size - textUtf8Bytes,
    });
    persistedBytes += size;
  }
  const submittedTextUtf8Bytes =
    Buffer.byteLength(saved.text) + Buffer.byteLength(imported.text);
  return {
    fileCount: names.length,
    files,
    persistedBytes,
    submittedTextUtf8Bytes,
    sharedOverheadBytes: persistedBytes - submittedTextUtf8Bytes,
  };
}

test("the version directory tracks only the two retained origin files through replacement and rollback", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-version-bytes-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });

  const library = open();
  const original = belt(
    V1,
    "初期の説明 🌱 with enough text to measure both copies",
  );
  const saved = await store(library, "saved", original);
  const imported = await store(library, "imported", original);
  assert.notEqual(saved.id, imported.id);
  const initial = await checkRetained(root, library, saved, imported);
  const report = await measureLibraryOriginStorageAmplification();
  assert.deepEqual(report.samples[0], { stage: "created", ...initial });

  const larger = belt(V1, "保存したベルトの詳しい説明 🧭".repeat(8));
  const updated = await store(library, "saved", larger, saved);
  const grown = await checkRetained(root, library, updated, imported);
  const growth =
    Buffer.byteLength(larger.text) - Buffer.byteLength(original.text);
  assert.ok(growth > 0);
  assert.ok(growth > larger.text.length - original.text.length);
  assert.equal(grown.persistedBytes, initial.persistedBytes + growth);
  assert.equal(grown.sharedOverheadBytes, initial.sharedOverheadBytes);
  assert.deepEqual(grown.files[1], initial.files[1]);

  const next = belt(V2, 'Imported "spring" revision 🌿');
  const stale = await library.replaceIfUnchanged(
    saved.id,
    saved.text,
    next.text,
    "saved",
  );
  assert.equal(stale.status, "changed");
  assert.deepEqual(
    await checkRetained(root, library, updated, imported),
    grown,
  );

  const advanced = await store(library, "imported", next, imported);
  const split = await checkRetained(root, library, updated, advanced);
  assert.deepEqual(split.files[0], grown.files[0]);
  // The embedded quotes need extra escaping in the outer JSON record.
  assert.ok(split.sharedOverheadBytes > grown.sharedOverheadBytes);
  assert.equal(
    split.persistedBytes,
    grown.persistedBytes -
      Buffer.byteLength(JSON.stringify(original.text)) +
      Buffer.byteLength(JSON.stringify(next.text)),
  );
  const reopened = open();
  assert.deepEqual(
    await checkRetained(root, reopened, updated, advanced),
    split,
  );

  const restored = await store(reopened, "imported", original, advanced);
  assert.deepEqual(
    await checkRetained(root, reopened, updated, restored),
    grown,
  );
  assert.deepEqual(await checkRetained(root, open(), updated, restored), grown);
});
