import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function beltText({ name, version = "1.0.0", description, tasks, portable }) {
  return [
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
    "    server: synthetic-tools",
    ...(portable ? ["    package: npm:@example/synthetic-tools@1.0.0"] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

async function makeRoot(t) {
  const raw = await mkdtemp(join(await realpath(tmpdir()), "stale-editor-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const openAt = (root, isoTimestamp) =>
  openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(isoTimestamp),
  });

for (const { origin, portable } of [
  { origin: "saved", portable: false },
  { origin: "imported", portable: true },
]) {
  test(`stale ${origin} editor cannot overwrite sequential same-version replacements until reopening`, async (t) => {
    const root = await makeRoot(t);
    const seedTime = "2026-12-30T10:00:00.000Z";
    const descriptionTime = "2026-12-30T10:01:00.000Z";
    const taskTime = "2026-12-30T10:02:00.000Z";
    const staleTime = "2026-12-30T10:03:00.000Z";
    const retryTime = "2026-12-30T10:04:00.000Z";

    const seeder = openAt(root, seedTime);
    const initialText = beltText({
      name: "shared-belt",
      version: "1.0.0",
      description: "Initial synthetic description.",
      tasks: ["run initial check"],
      portable,
    });
    const siblingText = beltText({
      name: "untouched-sibling",
      version: "1.0.0",
      description: "Sibling belt that stays untouched.",
      tasks: ["verify sibling stays discoverable"],
      portable,
    });

    const seededTarget = await seeder.put(initialText, origin);
    const seededSibling = await seeder.put(siblingText, origin);
    assert.equal(seededTarget.status, "stored");
    assert.equal(seededSibling.status, "stored");
    const targetId = seededTarget.entry.id;
    const siblingId = seededSibling.entry.id;

    // Three independent handles open the same library root.
    const staleReader = openAt(root, staleTime);
    const descriptionEditor = openAt(root, descriptionTime);
    const taskEditor = openAt(root, taskTime);

    // Reader 1 retains the original text.
    const retained = await staleReader.get(targetId);
    assert.ok(retained);
    assert.equal(retained.text, initialText);
    assert.equal(retained.name, "shared-belt");
    assert.equal(retained.version, "1.0.0");
    assert.equal(retained.origin, origin);
    assert.equal(retained.storedAt, seedTime);

    // Reader 2 updates only the description, keeping the same name and version.
    const beforeDescriptionEdit = await descriptionEditor.get(targetId);
    assert.ok(beforeDescriptionEdit);
    const descriptionUpdatedText = beltText({
      name: "shared-belt",
      version: "1.0.0",
      description: "Updated synthetic description.",
      tasks: ["run initial check"],
      portable,
    });
    const descriptionResult = await descriptionEditor.replaceIfUnchanged(
      targetId,
      beforeDescriptionEdit.text,
      descriptionUpdatedText,
      origin,
    );
    assert.equal(descriptionResult.status, "stored");
    assert.equal(descriptionResult.entry.id, targetId);
    assert.equal(descriptionResult.entry.name, "shared-belt");
    assert.equal(descriptionResult.entry.version, "1.0.0");
    assert.equal(descriptionResult.entry.origin, origin);
    assert.equal(descriptionResult.entry.storedAt, descriptionTime);
    assert.equal(descriptionResult.entry.text, descriptionUpdatedText);

    // Reader 3 reads the updated entry and changes a task, keeping name and version.
    const beforeTaskEdit = await taskEditor.get(targetId);
    assert.ok(beforeTaskEdit);
    assert.equal(beforeTaskEdit.text, descriptionUpdatedText);
    const taskUpdatedText = beltText({
      name: "shared-belt",
      version: "1.0.0",
      description: "Updated synthetic description.",
      tasks: ["run updated task check"],
      portable,
    });
    const taskResult = await taskEditor.replaceIfUnchanged(
      targetId,
      beforeTaskEdit.text,
      taskUpdatedText,
      origin,
    );
    assert.equal(taskResult.status, "stored");
    assert.equal(taskResult.entry.id, targetId);
    assert.equal(taskResult.entry.name, "shared-belt");
    assert.equal(taskResult.entry.version, "1.0.0");
    assert.equal(taskResult.entry.origin, origin);
    assert.equal(taskResult.entry.storedAt, taskTime);
    assert.equal(taskResult.entry.text, taskUpdatedText);

    const expectedRecord = await readFile(
      join(root, `${targetId}.json`),
      "utf8",
    );
    const parsedExpectedRecord = JSON.parse(expectedRecord);
    assert.deepEqual(parsedExpectedRecord, {
      format: 1,
      origin,
      storedAt: taskTime,
      text: taskUpdatedText,
    });

    // Stale editor submits replaceIfUnchanged using the original retained text.
    const staleAttemptText = beltText({
      name: "shared-belt",
      version: "1.0.0",
      description: "Initial synthetic description.",
      tasks: ["run initial check", "add stale editor task"],
      portable,
    });
    const staleResult = await staleReader.replaceIfUnchanged(
      targetId,
      retained.text,
      staleAttemptText,
      origin,
    );
    assert.deepEqual(staleResult, { status: "changed" });

    // Current entry, origin, stored metadata, and files survive intact.
    const afterStale = await taskEditor.get(targetId);
    assert.deepEqual(afterStale, taskResult.entry);
    assert.equal(
      await readFile(join(root, `${targetId}.json`), "utf8"),
      expectedRecord,
    );
    const parsedAfterStale = readForLibrary(afterStale.text, afterStale.origin);
    assert.equal(parsedAfterStale.ok, true);
    assert.equal(parsedAfterStale.belt.name, "shared-belt");
    assert.equal(parsedAfterStale.belt.version, "1.0.0");
    assert.equal(
      parsedAfterStale.belt.description,
      "Updated synthetic description.",
    );
    assert.deepEqual(parsedAfterStale.belt.tasks, ["run updated task check"]);
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${targetId}.json`, `${siblingId}.json`].sort(),
    );

    // Reopen the library and retry the intended edit using freshly read text.
    const reopened = openAt(root, retryTime);
    const fresh = await reopened.get(targetId);
    assert.deepEqual(fresh, taskResult.entry);

    const freshParsed = readForLibrary(fresh.text, fresh.origin);
    assert.equal(freshParsed.ok, true);
    const retriedText = beltText({
      name: freshParsed.belt.name,
      version: freshParsed.belt.version,
      description: freshParsed.belt.description,
      tasks: [...freshParsed.belt.tasks, "add intended editor task"],
      portable,
    });
    const retryResult = await reopened.replaceIfUnchanged(
      targetId,
      fresh.text,
      retriedText,
      origin,
    );
    assert.equal(retryResult.status, "stored");
    assert.equal(retryResult.entry.id, targetId);
    assert.equal(retryResult.entry.name, "shared-belt");
    assert.equal(retryResult.entry.version, "1.0.0");
    assert.equal(retryResult.entry.origin, origin);
    assert.equal(retryResult.entry.storedAt, retryTime);
    assert.equal(retryResult.entry.text, retriedText);

    const finalParsed = readForLibrary(
      retryResult.entry.text,
      retryResult.entry.origin,
    );
    assert.equal(finalParsed.ok, true);
    assert.equal(
      finalParsed.belt.description,
      "Updated synthetic description.",
    );
    assert.deepEqual(finalParsed.belt.tasks, [
      "run updated task check",
      "add intended editor task",
    ]);

    // Both the updated target and untouched sibling remain discoverable.
    const listed = await reopened.list();
    assert.deepEqual(listed.unreadable, []);
    assert.deepEqual(listed.entries, [retryResult.entry, seededSibling.entry]);
    assert.deepEqual(await reopened.get(siblingId), seededSibling.entry);
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${targetId}.json`, `${siblingId}.json`].sort(),
    );
  });
}
