import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText({ name, version, task, lineEnding = "\n" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join(lineEnding);
}

function openLibrary(root, timestamp) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(timestamp),
  });
}

async function temporaryRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-handoff-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function searchSnapshot(library, task) {
  const snapshot = await readLibrarySearchSnapshot(library);
  assert.deepEqual(snapshot.unreadable, []);
  const result = await searchBelts({
    needs: [task],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  return result.matches.map(({ candidate }) => ({
    source: candidate.source,
    name: candidate.entry.name,
    version: candidate.entry.version,
    tasks: candidate.entry.tasks?.value,
  }));
}

test("portable text round trips across independent libraries and replacements", async (t) => {
  const sourceRoot = await temporaryRoot(t);
  const receiverRoot = await temporaryRoot(t);
  const source = openLibrary(sourceRoot, "2026-12-30T10:00:00.000Z");
  const receiver = openLibrary(receiverRoot, "2026-12-30T11:00:00.000Z");
  const beltName = "shared-check";
  const originalText = beltText({
    name: beltName,
    version: "1.0.0",
    task: "check a website",
    lineEnding: "\r\n",
  });

  const sourceSaved = await source.put(originalText, "saved");
  assert.equal(sourceSaved.status, "stored");
  assert.equal(sourceSaved.entry.origin, "saved");
  assert.equal(sourceSaved.entry.storedAt, "2026-12-30T10:00:00.000Z");
  assert.equal(sourceSaved.entry.text, originalText);

  const sourceReader = openLibrary(sourceRoot, "2026-12-30T12:00:00.000Z");
  const handedOffText = (await sourceReader.get(sourceSaved.entry.id))?.text;
  assert.equal(handedOffText, originalText);

  const namesakeText = beltText({
    name: beltName,
    version: "9.0.0",
    task: "review a document",
  });
  const namesake = await receiver.put(namesakeText, "saved");
  assert.equal(namesake.status, "stored");

  const received = await receiver.put(handedOffText, "imported");
  assert.equal(received.status, "stored");
  assert.notEqual(received.entry.id, sourceSaved.entry.id);
  assert.notEqual(received.entry.id, namesake.entry.id);
  assert.equal(received.entry.origin, "imported");
  assert.equal(received.entry.storedAt, "2026-12-30T11:00:00.000Z");
  assert.equal(received.entry.name, beltName);
  assert.equal(received.entry.version, "1.0.0");
  assert.equal(received.entry.text, originalText);

  const sourceReplacement = beltText({
    name: beltName,
    version: "2.0.0",
    task: "audit a website",
  });
  const sourceUpdate = await source.replaceIfUnchanged(
    sourceSaved.entry.id,
    originalText,
    sourceReplacement,
    "saved",
  );
  assert.equal(sourceUpdate.status, "stored");
  assert.equal(sourceUpdate.entry.storedAt, "2026-12-30T10:00:00.000Z");

  const receivedReplacement = beltText({
    name: beltName,
    version: "3.0.0",
    task: "publish a website",
  });
  const receiverUpdate = await receiver.replaceIfUnchanged(
    received.entry.id,
    originalText,
    receivedReplacement,
    "imported",
  );
  assert.equal(receiverUpdate.status, "stored");
  assert.equal(receiverUpdate.entry.storedAt, "2026-12-30T11:00:00.000Z");

  const reopenedSource = openLibrary(sourceRoot, "2026-12-30T13:00:00.000Z");
  const reopenedReceiver = openLibrary(
    receiverRoot,
    "2026-12-30T14:00:00.000Z",
  );
  assert.deepEqual(await reopenedSource.get(sourceSaved.entry.id), {
    ...sourceUpdate.entry,
    storedAt: "2026-12-30T10:00:00.000Z",
  });
  assert.deepEqual(await reopenedReceiver.get(received.entry.id), {
    ...receiverUpdate.entry,
    storedAt: "2026-12-30T11:00:00.000Z",
  });

  assert.deepEqual(await searchSnapshot(reopenedSource, "audit a website"), [
    {
      source: "saved",
      name: beltName,
      version: "2.0.0",
      tasks: [{ verb: "audit", object: "a website" }],
    },
  ]);
  assert.deepEqual(
    await searchSnapshot(reopenedReceiver, "publish a website"),
    [
      {
        source: "imported",
        name: beltName,
        version: "3.0.0",
        tasks: [{ verb: "publish", object: "a website" }],
      },
    ],
  );
  assert.deepEqual(
    await searchSnapshot(reopenedReceiver, "review a document"),
    [
      {
        source: "saved",
        name: beltName,
        version: "9.0.0",
        tasks: [{ verb: "review", object: "a document" }],
      },
    ],
  );
});
