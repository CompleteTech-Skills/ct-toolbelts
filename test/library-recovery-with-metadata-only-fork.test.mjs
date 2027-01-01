import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { createLibrarySelectionRecoveryWindow } from "../packages/core/src/library-selection-recovery-window.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(description, tasks, lineEnding = "\n") {
  return `${[
    "format_version: 1",
    "name: shared-library-fork",
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join(lineEnding)}`;
}

function libraryOptions(root, extra = {}) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  };
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "metadata-fork-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      ...libraryOptions(root),
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  return { root, first: open(), second: open(), independent: open() };
}

function entryFor(entries, origin) {
  const entry = entries.find((candidate) => candidate.origin === origin);
  assert.ok(entry, `expected a ${origin} entry`);
  return entry;
}

for (const selectedOrigin of ["saved", "imported"]) {
  test(`recovers the ${selectedOrigin} selection across a metadata-only fork`, async (t) => {
    const { first, second, independent } = await fixture(t);
    const otherOrigin = selectedOrigin === "saved" ? "imported" : "saved";
    const selectedText = beltText("Selected description", [
      "check shared skill",
    ]);
    const otherText = beltText("Other description", ["check shared skill"]);
    const selectedPut = await first.put(selectedText, selectedOrigin);
    const otherPut = await second.put(otherText, otherOrigin);
    assert.equal(selectedPut.status, "stored");
    assert.equal(otherPut.status, "stored");
    assert.equal(selectedPut.entry.name, otherPut.entry.name);
    assert.equal(selectedPut.entry.version, otherPut.entry.version);
    assert.notEqual(selectedPut.entry.id, otherPut.entry.id);

    const initialDelta = compareLibraryOriginMetadataDelta(
      entryFor([selectedPut.entry, otherPut.entry], "saved"),
      entryFor([selectedPut.entry, otherPut.entry], "imported"),
    );
    assert.equal(initialDelta.status, "different");
    assert.deepEqual(
      initialDelta.differences.map(({ field }) => field),
      ["description"],
    );

    const window = createLibrarySelectionRecoveryWindow(selectedPut.entry);
    let failRead = true;
    const controlledReader = {
      async list() {
        if (failRead) {
          failRead = false;
          throw new Error("controlled selected-reader failure");
        }
        return first.list();
      },
    };
    const interrupted = await window.check(controlledReader);
    assert.equal(interrupted.status, "incomplete");
    assert.equal(interrupted.reason, "read-failed");
    assert.deepEqual(window.snapshot(), {
      lastConfirmed: selectedPut.entry,
      current: null,
      interrupted: true,
    });

    const changedOtherText = beltText("Other description revised", [
      "check shared skill",
    ]);
    const changedOther = await second.replaceIfUnchanged(
      otherPut.entry.id,
      otherText,
      changedOtherText,
      otherOrigin,
    );
    assert.equal(changedOther.status, "stored");

    const alternative = await window.check({
      async list() {
        return { entries: [changedOther.entry], unreadable: [] };
      },
    });
    assert.equal(alternative.status, "alternative");
    assert.equal(alternative.alternative.id, otherPut.entry.id);
    assert.equal(alternative.lastConfirmed.text, selectedText);
    assert.equal(alternative.current, null);
    assert.deepEqual(window.snapshot(), {
      lastConfirmed: selectedPut.entry,
      current: null,
      interrupted: false,
    });

    const secondGap = await window.check({
      async list() {
        throw new Error("controlled read failure before selected-copy restore");
      },
    });
    assert.equal(secondGap.status, "incomplete");
    assert.equal(secondGap.lastConfirmed.text, selectedText);

    const restoredSelectedText = beltText("Selected description", [
      "check shared skill",
      "review the selected copy",
    ]);
    const restoredSelected = await second.replaceIfUnchanged(
      selectedPut.entry.id,
      selectedText,
      restoredSelectedText,
      selectedOrigin,
    );
    assert.equal(restoredSelected.status, "stored");
    assert.equal(window.snapshot().lastConfirmed.text, selectedText);
    assert.equal(window.snapshot().current, null);

    const fresh = await independent.list();
    const freshSelected = entryFor(fresh.entries, selectedOrigin);
    const freshOther = entryFor(fresh.entries, otherOrigin);
    assert.equal(freshSelected.text, restoredSelectedText);
    assert.equal(freshOther.text, changedOtherText);

    const recovered = await window.check(controlledReader);
    assert.equal(recovered.status, "revised");
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.entry.id, selectedPut.entry.id);
    assert.equal(recovered.entry.origin, selectedOrigin);
    assert.equal(recovered.entry.text, restoredSelectedText);
    assert.deepEqual(recovered.differences, {
      text: true,
      version: false,
      origin: false,
    });
    assert.deepEqual(recovered.lastConfirmed, freshSelected);
    assert.deepEqual(recovered.current, freshSelected);
    assert.deepEqual(window.snapshot(), {
      lastConfirmed: freshSelected,
      current: freshSelected,
      interrupted: false,
    });

    const finalDelta = compareLibraryOriginMetadataDelta(
      entryFor(fresh.entries, "saved"),
      entryFor(fresh.entries, "imported"),
    );
    assert.equal(finalDelta.status, "different");
    assert.ok(finalDelta.differences.some(({ field }) => field === "tasks"));
    assert.ok(
      finalDelta.differences.some(({ field }) => field === "description"),
    );
    assert.equal(finalDelta.saved.text, entryFor(fresh.entries, "saved").text);
    assert.equal(
      finalDelta.imported.text,
      entryFor(fresh.entries, "imported").text,
    );
  });
}

test("recovery sees a byte-only edit that metadata comparison ignores", async (t) => {
  const { first, second, independent } = await fixture(t);
  const initialText = beltText("Same description", ["check shared skill"]);
  const selected = await first.put(initialText, "saved");
  const counterpart = await second.put(initialText, "imported");
  assert.equal(selected.status, "stored");
  assert.equal(counterpart.status, "stored");

  const window = createLibrarySelectionRecoveryWindow(selected.entry);
  const gap = await window.check({
    async list() {
      throw new Error("controlled read interruption");
    },
  });
  assert.equal(gap.status, "incomplete");
  assert.equal(window.snapshot().lastConfirmed.text, initialText);

  const formattedText = initialText.replaceAll("\n", "\r\n");
  const formatted = await second.replaceIfUnchanged(
    selected.entry.id,
    initialText,
    formattedText,
    "saved",
  );
  assert.equal(formatted.status, "stored");
  const fresh = await independent.list();
  const freshSaved = entryFor(fresh.entries, "saved");
  const freshImported = entryFor(fresh.entries, "imported");
  assert.equal(freshSaved.text, formattedText);
  assert.equal(freshImported.text, initialText);

  const recovered = await window.check(independent);
  assert.equal(recovered.status, "revised");
  assert.equal(recovered.entry.text, formattedText);
  assert.deepEqual(recovered.differences, {
    text: true,
    version: false,
    origin: false,
  });
  const delta = compareLibraryOriginMetadataDelta(freshSaved, freshImported);
  assert.equal(delta.status, "same");
  assert.deepEqual(delta.differences, []);
});
