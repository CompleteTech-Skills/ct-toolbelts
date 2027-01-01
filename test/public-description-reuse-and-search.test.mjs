import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { comparePublicListDescriptionRefresh } from "../packages/core/src/public-list-description-refresh.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const copy = {
  name: "copy-desk",
  version: "1.4.0",
  description: "Proofread draft leaflets.",
};
const editedCopy = { ...copy, description: "  Proofread FINAL\nbrochures!  " };
const library = {
  name: "library",
  version: "2.3.1",
  description: "Catalog journals.",
};
const press = {
  name: "press",
  version: "3.0.0",
  description: "Print posters.",
};
const updatedPress = {
  ...press,
  version: "3.1.0",
  description: "Print leaflets.",
};

function file(belt, indent) {
  const data = {
    format_version: 1,
    ...belt,
    license: "CC-BY-4.0",
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/skills",
        path: "skills/review",
        commit: "a".repeat(40),
      },
    ],
  };
  return {
    name: `${belt.name}.yaml`,
    text: JSON.stringify(data, null, indent),
  };
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return { ...result, entries: parsePublicBeltList(result.text) };
}

const beforeFiles = [file(press), file(copy), file(library)];
const afterFiles = [file(library, 2), file(updatedPress), file(editedCopy)];

function compare(previousFiles, currentFiles) {
  const before = build(previousFiles);
  const after = build(currentFiles);
  return {
    before,
    after,
    current: isListCurrent(before.text, after.text),
    refresh: comparePublicListDescriptionRefresh(before.text, after.text),
    reuse: reviewPublicListVersionReuse(before.list, after.list),
  };
}

function listing({ version, description }) {
  return { version, description };
}

function search(entries, word) {
  const { total, hits } = searchIndex(entries, { text: word });
  assert.equal(total, hits.length, word);
  return hits.map(({ id, matched }) => {
    assert.deepEqual(matched, [{ field: "description", word }]);
    const entry = entries.find((candidate) => candidate.id === id);
    assert.ok(entry, id);
    return { name: entry.name, ...listing(entry) };
  });
}

test("a description edit alone makes the committed list stale at the same version", () => {
  const committed = build([file(copy)]);
  const rebuilt = build([file(editedCopy)]);
  assert.equal(isListCurrent(committed.text, rebuilt.text), false);
  assert.equal(
    comparePublicListDescriptionRefresh(committed.text, rebuilt.text).stale,
    true,
  );
  assert.equal(
    isListCurrent(rebuilt.text.replaceAll("\n", "\r\n"), rebuilt.text),
    true,
  );
});

test("the reviews distinguish a reused version, a formatting edit and a version bump", () => {
  const { before, after, current, refresh, reuse } = compare(
    beforeFiles,
    afterFiles,
  );
  assert.equal(current, false);

  const [oldCopy, oldLibrary, oldPress] = before.entries;
  const [newCopy, newLibrary, newPress] = after.entries;
  assert.deepEqual(
    before.entries.map(({ id, name, version, description }) => ({
      id,
      name,
      version,
      description,
    })),
    [copy, library, press].map((belt) => ({
      id: `belt:["public-list","belts/${belt.name}.yaml"]`,
      ...belt,
    })),
  );
  assert.deepEqual(after.entries, [
    { ...oldCopy, ...editedCopy },
    oldLibrary,
    { ...oldPress, ...updatedPress },
  ]);

  assert.deepEqual(refresh, {
    stale: true,
    changes: [
      {
        file: "belts/copy-desk.yaml",
        name: copy.name,
        kind: "changed",
        previous: listing(oldCopy),
        current: listing(newCopy),
        descriptionOnly: true,
        itemsChanged: false,
        versionChanged: false,
        otherMetadataChanged: false,
        removedWords: ["draft", "leaflet"],
        addedWords: ["brochure", "final"],
      },
      {
        file: "belts/press.yaml",
        name: press.name,
        kind: "changed",
        previous: listing(oldPress),
        current: listing(newPress),
        descriptionOnly: false,
        itemsChanged: false,
        versionChanged: true,
        otherMetadataChanged: false,
        removedWords: ["poster"],
        addedWords: ["leaflet"],
      },
    ],
  });

  const [previousCopy, previousLibrary] = before.list.belts;
  const [nextCopy, nextLibrary] = after.list.belts;
  assert.notEqual(previousCopy.sha256, nextCopy.sha256);
  assert.notEqual(previousLibrary.sha256, nextLibrary.sha256);
  assert.deepEqual(previousLibrary.belt, nextLibrary.belt);
  assert.deepEqual(reuse, {
    reusedVersions: [
      {
        file: "belts/copy-desk.yaml",
        previousFile: "belts/copy-desk.yaml",
        name: newCopy.name,
        version: newCopy.version,
        previousSha256: previousCopy.sha256,
        nextSha256: nextCopy.sha256,
        changedGroups: ["discovery_metadata"],
      },
    ],
    sourceOnlyChanges: [
      {
        file: "belts/library.yaml",
        previousFile: "belts/library.yaml",
        name: newLibrary.name,
        version: newLibrary.version,
        previousSha256: previousLibrary.sha256,
        nextSha256: nextLibrary.sha256,
      },
    ],
  });
});

test("reordering the files preserves both lists, the reviews and every description match", () => {
  const original = compare(beforeFiles, afterFiles);
  const reordered = compare(beforeFiles.toReversed(), afterFiles.toReversed());
  assert.deepEqual(reordered, original);
  assert.equal(isListCurrent(original.after.text, reordered.after.text), true);

  // "leaflet" still has one hit, but the matching belt and version both change.
  for (const { before, after } of [original, reordered]) {
    for (const [word, previous, current] of [
      ["draft", [copy], []],
      ["leaflet", [copy], [updatedPress]],
      ["brochure", [], [editedCopy]],
      ["final", [], [editedCopy]],
      ["journal", [library], [library]],
      ["poster", [press], []],
    ]) {
      assert.deepEqual(search(before.entries, word), previous, word);
      assert.deepEqual(search(after.entries, word), current, word);
    }
  }
});
