import test from "node:test";
import assert from "node:assert/strict";
import { pairedLibraryReviewSnapshot } from "../packages/picker/src/paired-library-review-snapshot.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const commitC = "c".repeat(40);
function entry(id, origin, description = "Original", version = "1.0.0") {
  const belt = {
    format_version: 1,
    name: "paired",
    version,
    description,
    items: [
      {
        kind: "skill",
        name: "checker",
        repo: "github.com/example/skills",
        path: "checker",
        commit:
          description === "Original"
            ? commitA
            : description === "Imported edit" ||
                description === "Imported new text"
              ? commitC
              : commitB,
      },
    ],
  };
  return {
    id,
    origin,
    name: "paired",
    version,
    storedAt: "2027-01-01T00:00:00.000Z",
    text: `${JSON.stringify(belt, null, 2)}\n`,
  };
}
function viewText(result) {
  return renderUpdate(result.view).main;
}
function library(entries, unreadable = []) {
  let lists = 0;
  return {
    get lists() {
      return lists;
    },
    async list() {
      lists += 1;
      return { entries, unreadable };
    },
  };
}

test("both changed copies and displayed pins come from one listing", async () => {
  const oldSaved = entry("saved", "saved");
  const oldImported = entry("imported", "imported");
  const currentSaved = entry("saved", "imported", "Saved edit", "2.0.0");
  const currentImported = entry("imported", "saved", "Imported edit", "3.0.0");
  const source = library([currentSaved, currentImported]);
  const result = await pairedLibraryReviewSnapshot(
    source,
    oldSaved,
    oldImported,
  );
  const text = viewText(result);

  assert.equal(source.lists, 1);
  assert.equal(result.saved.status, "revised");
  assert.deepEqual(result.saved.differences, {
    origin: true,
    text: true,
    version: true,
  });
  assert.equal(result.imported.status, "revised");
  assert.deepEqual(result.imported.differences, {
    origin: true,
    text: true,
    version: true,
  });
  assert.match(text, /Saved selection: changed in origin, text, version/);
  assert.match(text, /Imported selection: changed in origin, text, version/);
  assert.match(text, /2\.0\.0/);
  assert.match(text, /3\.0\.0/);
  assert.match(text, new RegExp(`${commitB} → ${commitC}`));
});

test("same-version edits on opposite sides are both reported from one generation", async () => {
  const oldSaved = entry("saved", "saved");
  const oldImported = entry("imported", "imported");
  let generation = 0;
  const source = {
    async list() {
      generation += 1;
      return {
        entries:
          generation === 1
            ? [
                entry("saved", "saved", "Saved new text"),
                entry("imported", "imported", "Imported new text"),
              ]
            : [
                entry("saved", "saved", "Wrong second generation"),
                entry("imported", "imported", "Wrong second generation"),
              ],
        unreadable: [],
      };
    },
  };
  const result = await pairedLibraryReviewSnapshot(
    source,
    oldSaved,
    oldImported,
  );
  const text = viewText(result);

  assert.equal(generation, 1);
  assert.equal(result.saved.differences.version, false);
  assert.equal(result.imported.differences.version, false);
  assert.equal(result.saved.differences.text, true);
  assert.equal(result.imported.differences.text, true);
  assert.match(text, new RegExp(`${commitB} → ${commitC}`));
  assert.doesNotMatch(text, /Wrong second generation/);
  assert.doesNotMatch(text, /Wrong second generation/);
});

test("a vanished selection surfaces its same-name copy as an unselected alternative", async () => {
  const saved = { ...entry("saved", "saved"), name: "other-belt" };
  const missing = { ...entry("imported", "imported") };
  const replacement = entry("replacement", "imported", "Replacement");
  const source = library([saved, replacement]);
  const result = await pairedLibraryReviewSnapshot(source, saved, missing);
  const text = viewText(result);

  assert.equal(source.lists, 1);
  assert.equal(result.imported.status, "alternative");
  assert.match(text, /selected copy is missing/);
  assert.match(
    text,
    /separate imported copy at version 1\.0\.0 is available as an alternative; it was not selected/,
  );
  assert.doesNotMatch(text, /Replacement.*→|→.*Replacement/);
});

test("unreadable records and listing failure leave both comparisons incomplete", async () => {
  const source = library(
    [entry("saved", "saved"), entry("imported", "imported")],
    ["broken.json"],
  );
  const result = await pairedLibraryReviewSnapshot(
    source,
    entry("saved", "saved"),
    entry("imported", "imported"),
  );
  assert.equal(source.lists, 1);
  assert.equal(result.status, "incomplete");
  assert.equal(result.saved.status, "incomplete");
  assert.equal(result.imported.status, "incomplete");
  assert.match(viewText(result), /unreadable records: broken\.json/);
  assert.doesNotMatch(viewText(result), /Pinned version changes/);

  const failed = await pairedLibraryReviewSnapshot(
    {
      async list() {
        throw new Error("offline");
      },
    },
    entry("s", "saved"),
    entry("i", "imported"),
  );
  assert.equal(failed.status, "incomplete");
  assert.equal(failed.saved.status, "incomplete");
  assert.equal(failed.imported.status, "incomplete");
  assert.match(viewText(failed), /library listing could not be read/);
});

test("a later refresh recovers from an unreadable listing", async () => {
  let lists = 0;
  const source = {
    async list() {
      lists += 1;
      return lists === 1
        ? { entries: [], unreadable: ["temporary.json"] }
        : {
            entries: [
              entry("saved", "saved", "Saved edit"),
              entry("imported", "imported", "Imported new text"),
            ],
            unreadable: [],
          };
    },
  };
  const saved = entry("saved", "saved");
  const imported = entry("imported", "imported");
  const first = await pairedLibraryReviewSnapshot(source, saved, imported);
  const recovered = await pairedLibraryReviewSnapshot(source, saved, imported);

  assert.equal(first.status, "incomplete");
  assert.equal(recovered.status, "ready");
  assert.equal(lists, 2);
  assert.match(viewText(recovered), /Pinned version changes/);
});
