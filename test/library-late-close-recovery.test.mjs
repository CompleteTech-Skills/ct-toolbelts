import assert from "node:assert/strict";
import { mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function makeImported(name, version) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "description: Synthetic imported belt for close recovery.",
    "items:",
    "  - kind: skill",
    "    name: recovery-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/recovery-check",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function makeSaved(name, version) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "description: Synthetic saved belt for close recovery.",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: inspect_item",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-late-close-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function reader(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function openLibrary(root, failClose) {
  return openBeltLibrary({
    root,
    read: reader,
    now: () => new Date("2027-01-01T12:00:00.000Z"),
    ...(failClose
      ? {
          fs: {
            async open(path, flags, mode) {
              const handle = await open(path, flags, mode);
              return {
                writeFile: (text) => handle.writeFile(text),
                sync: () => handle.sync(),
                async close() {
                  await handle.close();
                  if (failClose()) throw new Error("injected close failure");
                },
              };
            },
          },
        }
      : {}),
  });
}

async function assertCommittedState(library, expected) {
  const detailed = await library.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.equal(detailed.entries.length, expected.length);

  const listed = new Map(detailed.entries.map((entry) => [entry.id, entry]));
  for (const entry of expected) {
    assert.deepEqual(await library.get(entry.id), entry);
    assert.deepEqual(listed.get(entry.id), {
      id: entry.id,
      origin: entry.origin,
      storedAt: entry.storedAt,
      name: entry.name,
      version: entry.version,
    });
  }
}

test("late close failures preserve committed library state and allow retry", async (t) => {
  const root = await createRoot(t);
  let shouldFailClose = false;
  const writer = openLibrary(root, () => {
    if (!shouldFailClose) return false;
    shouldFailClose = false;
    return true;
  });
  const readerAgain = openLibrary(root);

  const unrelatedResult = await writer.put(
    makeSaved("unrelated-copy", "1.0.0"),
    "saved",
  );
  assert.equal(unrelatedResult.status, "stored");
  const unrelated = unrelatedResult.entry;

  const firstText = makeImported("close-recovery", "1.0.0");
  shouldFailClose = true;
  await assert.rejects(
    writer.put(firstText, "imported"),
    /injected close failure/,
  );
  await assertCommittedState(readerAgain, [unrelated]);
  assert.deepEqual((await readdir(root)).sort(), [`${unrelated.id}.json`]);

  const firstSave = await writer.put(firstText, "imported");
  assert.equal(firstSave.status, "stored");
  const original = firstSave.entry;
  await assertCommittedState(readerAgain, [unrelated, original]);

  const replacementText = makeImported("close-recovery", "2.0.0");
  shouldFailClose = true;
  await assert.rejects(
    writer.replaceIfUnchanged(
      original.id,
      firstText,
      replacementText,
      "imported",
    ),
    /injected close failure/,
  );
  await assertCommittedState(readerAgain, [unrelated, original]);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${original.id}.json`, `${unrelated.id}.json`].sort(),
  );

  const retried = await writer.replaceIfUnchanged(
    original.id,
    firstText,
    replacementText,
    "imported",
  );
  assert.equal(retried.status, "stored");
  assert.equal(retried.entry.origin, "imported");
  assert.equal(retried.entry.version, "2.0.0");
  assert.equal(retried.entry.text, replacementText);
  await assertCommittedState(readerAgain, [unrelated, retried.entry]);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${original.id}.json`, `${unrelated.id}.json`].sort(),
  );
});
