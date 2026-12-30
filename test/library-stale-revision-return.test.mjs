import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "aba-shared-belt";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "123456789abcdef0123456789abcdef012345678";
const COMMIT_C = "23456789abcdef0123456789abcdef0123456789";

function savedBelt({
  name = SHARED_NAME,
  version,
  description,
  tasks,
  fingerprint,
  eol = "\r\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-local-tools",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function importedBelt({
  name = SHARED_NAME,
  version,
  description,
  tasks,
  commit,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: synthetic-review",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/synthetic-review",
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function beltForOrigin(origin, spec) {
  return origin === "saved" ? savedBelt(spec) : importedBelt(spec);
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function makeRoot(t) {
  const raw = await mkdtemp(
    join(await realpath(tmpdir()), "lib-stale-return-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openWithClock(root, isoGetter) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(isoGetter()),
  });
}

function makeOriginFixtures(origin) {
  const pinA =
    origin === "saved" ? { fingerprint: FINGERPRINT_A } : { commit: COMMIT_A };
  const pinB =
    origin === "saved" ? { fingerprint: FINGERPRINT_B } : { commit: COMMIT_B };
  const pinC =
    origin === "saved" ? { fingerprint: FINGERPRINT_C } : { commit: COMMIT_C };

  return {
    textA: beltForOrigin(origin, {
      version: "1.0.0",
      description: "Original synthetic belt text.",
      tasks: ["run original check"],
      ...pinA,
    }),
    textB: beltForOrigin(origin, {
      version: "1.1.0",
      description: "Intermediate synthetic belt text.",
      tasks: ["run intermediate check"],
      ...pinB,
    }),
    textSameVersionDiffTask: beltForOrigin(origin, {
      version: "1.0.0",
      description: "Original synthetic belt text.",
      tasks: ["run different task check"],
      ...pinA,
    }),
    textSameVersionDiffPin: beltForOrigin(origin, {
      version: "1.0.0",
      description: "Original synthetic belt text.",
      tasks: ["run original check"],
      ...pinC,
    }),
    editorSave: beltForOrigin(origin, {
      version: "1.2.0",
      description: "Stale editor replacement.",
      tasks: ["run editor save check"],
      ...pinC,
    }),
    otherOrigin: origin === "saved" ? "imported" : "saved",
    namesakeText: beltForOrigin(origin === "saved" ? "imported" : "saved", {
      version: "1.0.0",
      description: "Namesake in the other origin.",
      tasks: ["keep other origin untouched"],
      ...(origin === "saved"
        ? { commit: COMMIT_A }
        : { fingerprint: FINGERPRINT_A }),
    }),
  };
}

/**
 * Caller-side check contrasting metadata-aware guards against the library's
 * text-and-origin-only replaceIfUnchanged contract.
 */
async function replaceWithStoredAtCheck(library, openedEntry, nextText) {
  const current = await library.get(openedEntry.id);
  if (
    !current ||
    current.origin !== openedEntry.origin ||
    current.text !== openedEntry.text ||
    current.storedAt !== openedEntry.storedAt
  ) {
    return { status: "metadata-changed", current };
  }
  return library.replaceIfUnchanged(
    openedEntry.id,
    openedEntry.text,
    nextText,
    openedEntry.origin,
  );
}

for (const origin of ["saved", "imported"]) {
  test(`${origin}: exact A -> B -> A return satisfies text-based replaceIfUnchanged despite newer storedAt`, async (t) => {
    const root = await makeRoot(t);
    const fixtures = makeOriginFixtures(origin);

    let editorTime = "2026-12-30T09:00:00.000Z";
    let writerTime = "2026-12-30T09:00:00.000Z";

    const editor = openWithClock(root, () => editorTime);
    const writer = openWithClock(root, () => writerTime);

    const seeded = await editor.put(fixtures.textA, origin);
    const namesake = await writer.put(
      fixtures.namesakeText,
      fixtures.otherOrigin,
    );
    assert.equal(seeded.status, "stored");
    assert.equal(namesake.status, "stored");
    assert.notEqual(seeded.entry.id, namesake.entry.id);

    const openedByEditor = await editor.get(seeded.entry.id);
    assert.ok(openedByEditor);
    assert.equal(openedByEditor.text, fixtures.textA);
    assert.equal(openedByEditor.storedAt, "2026-12-30T09:00:00.000Z");

    // Writer moves the entry from A -> B -> exact text of A at later timestamps.
    writerTime = "2026-12-30T09:01:00.000Z";
    const toB = await writer.replaceIfUnchanged(
      seeded.entry.id,
      fixtures.textA,
      fixtures.textB,
      origin,
    );
    assert.equal(toB.status, "stored");
    assert.equal(toB.entry.storedAt, "2026-12-30T09:01:00.000Z");
    assert.equal(toB.entry.text, fixtures.textB);

    writerTime = "2026-12-30T09:02:00.000Z";
    const backToA = await writer.replaceIfUnchanged(
      seeded.entry.id,
      fixtures.textB,
      fixtures.textA,
      origin,
    );
    assert.equal(backToA.status, "stored");
    assert.equal(backToA.entry.storedAt, "2026-12-30T09:02:00.000Z");
    assert.equal(backToA.entry.text, fixtures.textA);

    // Contrast: a caller checking storedAt rejects the save without mutating disk.
    editorTime = "2026-12-30T09:03:00.000Z";
    const metadataGuard = await replaceWithStoredAtCheck(
      editor,
      openedByEditor,
      fixtures.editorSave,
    );
    assert.equal(metadataGuard.status, "metadata-changed");
    assert.deepEqual(metadataGuard.current, backToA.entry);

    // Library contract: replaceIfUnchanged compares exact text and origin, not storedAt.
    const rawResult = await editor.replaceIfUnchanged(
      seeded.entry.id,
      openedByEditor.text,
      fixtures.editorSave,
      origin,
    );
    assert.equal(rawResult.status, "stored");
    assert.equal(rawResult.entry.id, seeded.entry.id);
    assert.equal(rawResult.entry.origin, origin);
    assert.equal(rawResult.entry.storedAt, "2026-12-30T09:03:00.000Z");
    assert.equal(rawResult.entry.text, fixtures.editorSave);

    // Wrong origin on the target id is refused and leaves both namesakes untouched.
    const crossOriginRefusal = await editor.replaceIfUnchanged(
      seeded.entry.id,
      fixtures.editorSave,
      fixtures.namesakeText,
      fixtures.otherOrigin,
    );
    assert.deepEqual(crossOriginRefusal, { status: "changed" });

    // Reopen independently to verify surviving text, origin, record format, and namesake.
    const reopened = openWithClock(root, () => "2026-12-30T10:00:00.000Z");
    const targetAfter = await reopened.get(seeded.entry.id);
    const namesakeAfter = await reopened.get(namesake.entry.id);
    assert.deepEqual(targetAfter, rawResult.entry);
    assert.deepEqual(namesakeAfter, namesake.entry);

    const diskRecord = JSON.parse(
      await readFile(join(root, `${seeded.entry.id}.json`), "utf8"),
    );
    assert.deepEqual(diskRecord, {
      format: 1,
      origin,
      storedAt: "2026-12-30T09:03:00.000Z",
      text: fixtures.editorSave,
    });

    const listing = await reopened.list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 2);
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${seeded.entry.id}.json`, `${namesake.entry.id}.json`].sort(),
    );
  });

  for (const variant of [
    { label: "different tasks", key: "textSameVersionDiffTask" },
    { label: "different pin", key: "textSameVersionDiffPin" },
  ]) {
    test(`${origin}: returning to same version with ${variant.label} rejects stale editor`, async (t) => {
      const root = await makeRoot(t);
      const fixtures = makeOriginFixtures(origin);

      let editorTime = "2026-12-30T11:00:00.000Z";
      let writerTime = "2026-12-30T11:00:00.000Z";

      const editor = openWithClock(root, () => editorTime);
      const writer = openWithClock(root, () => writerTime);

      const seeded = await editor.put(fixtures.textA, origin);
      const namesake = await writer.put(
        fixtures.namesakeText,
        fixtures.otherOrigin,
      );
      assert.equal(seeded.status, "stored");
      assert.equal(namesake.status, "stored");

      const openedByEditor = await editor.get(seeded.entry.id);
      assert.ok(openedByEditor);
      assert.equal(openedByEditor.version, "1.0.0");

      // Writer updates A -> B -> A' (same name and version 1.0.0, different task or pin).
      writerTime = "2026-12-30T11:01:00.000Z";
      const toB = await writer.replaceIfUnchanged(
        seeded.entry.id,
        fixtures.textA,
        fixtures.textB,
        origin,
      );
      assert.equal(toB.status, "stored");
      assert.equal(toB.entry.version, "1.1.0");

      const returnedText = fixtures[variant.key];
      writerTime = "2026-12-30T11:02:00.000Z";
      const toReturned = await writer.replaceIfUnchanged(
        seeded.entry.id,
        fixtures.textB,
        returnedText,
        origin,
      );
      assert.equal(toReturned.status, "stored");
      assert.equal(toReturned.entry.version, "1.0.0");
      assert.equal(toReturned.entry.storedAt, "2026-12-30T11:02:00.000Z");
      assert.notEqual(toReturned.entry.text, openedByEditor.text);

      const recordBeforeRefusal = await readFile(
        join(root, `${seeded.entry.id}.json`),
        "utf8",
      );

      // Stale editor holding original A text is rejected even though version is back to 1.0.0.
      editorTime = "2026-12-30T11:03:00.000Z";
      const staleAttempt = await editor.replaceIfUnchanged(
        seeded.entry.id,
        openedByEditor.text,
        fixtures.editorSave,
        origin,
      );
      assert.deepEqual(staleAttempt, { status: "changed" });

      // Disk record is untouched and namesake in the other origin survives.
      assert.equal(
        await readFile(join(root, `${seeded.entry.id}.json`), "utf8"),
        recordBeforeRefusal,
      );

      const reopened = openWithClock(root, () => "2026-12-30T12:00:00.000Z");
      const targetAfter = await reopened.get(seeded.entry.id);
      const namesakeAfter = await reopened.get(namesake.entry.id);
      assert.deepEqual(targetAfter, toReturned.entry);
      assert.equal(targetAfter.origin, origin);
      assert.equal(targetAfter.text, returnedText);
      assert.deepEqual(namesakeAfter, namesake.entry);
      assert.equal(namesakeAfter.origin, fixtures.otherOrigin);
      assert.equal(namesakeAfter.text, fixtures.namesakeText);

      const parsed = readForLibrary(targetAfter.text, targetAfter.origin);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.belt.version, "1.0.0");

      const listing = await reopened.list();
      assert.deepEqual(listing.unreadable, []);
      assert.equal(listing.entries.length, 2);
      assert.deepEqual(
        (await readdir(root)).sort(),
        [`${seeded.entry.id}.json`, `${namesake.entry.id}.json`].sort(),
      );
    });
  }
}

test("same-timestamp ABA return still succeeds in text-based replaceIfUnchanged while metadata check cannot detect it", async (t) => {
  const root = await makeRoot(t);
  const fixtures = makeOriginFixtures("saved");
  const frozenClock = () => "2026-12-30T14:00:00.000Z";

  const editor = openWithClock(root, frozenClock);
  const writer = openWithClock(root, frozenClock);

  const seeded = await editor.put(fixtures.textA, "saved");
  const namesake = await writer.put(fixtures.namesakeText, "imported");
  assert.equal(seeded.status, "stored");
  assert.equal(namesake.status, "stored");

  const openedByEditor = await editor.get(seeded.entry.id);
  assert.ok(openedByEditor);

  const toB = await writer.replaceIfUnchanged(
    seeded.entry.id,
    fixtures.textA,
    fixtures.textB,
    "saved",
  );
  assert.equal(toB.status, "stored");

  const backToA = await writer.replaceIfUnchanged(
    seeded.entry.id,
    fixtures.textB,
    fixtures.textA,
    "saved",
  );
  assert.equal(backToA.status, "stored");
  assert.equal(backToA.entry.storedAt, openedByEditor.storedAt);
  assert.equal(backToA.entry.text, openedByEditor.text);

  // Without a revision identifier, even a storedAt-checking caller cannot distinguish this return.
  const metadataCheck = await replaceWithStoredAtCheck(
    editor,
    openedByEditor,
    fixtures.editorSave,
  );
  assert.equal(metadataCheck.status, "stored");
  assert.equal(metadataCheck.entry.text, fixtures.editorSave);
  assert.equal(metadataCheck.entry.storedAt, "2026-12-30T14:00:00.000Z");

  const reopened = openWithClock(root, () => "2026-12-30T15:00:00.000Z");
  assert.deepEqual(await reopened.get(seeded.entry.id), metadataCheck.entry);
  assert.deepEqual(await reopened.get(namesake.entry.id), namesake.entry);
});
