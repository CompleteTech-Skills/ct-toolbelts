import assert from "node:assert/strict";
import test from "node:test";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";

const SAVED_ID = "a".repeat(64);
const IMPORTED_ID = "b".repeat(64);

function entry(id, origin, version, text, name = "shared-name") {
  return { id, origin, name, version, text };
}

function listing(entries, unreadable = []) {
  return { entries, unreadable };
}

test("reader reuse preserves independent history for saved and imported copies", () => {
  const reusedHistory = createLibraryOriginVersionHistory();
  const freshHistory = createLibraryOriginVersionHistory();
  const saved = entry(SAVED_ID, "saved", "1.0.0", "saved initial");
  const imported = entry(IMPORTED_ID, "imported", "1.0.0", "import initial");
  const reusedReports = [];

  function compare(reusedListing, immutableListing) {
    const reused = reusedHistory.observe(reusedListing);
    const fresh = freshHistory.observe(immutableListing);
    assert.deepEqual(reused, fresh);
    reusedReports.push(structuredClone(reused));
    return reused;
  }

  compare(
    listing([saved, imported]),
    listing([
      entry(SAVED_ID, "saved", "1.0.0", "saved initial"),
      entry(IMPORTED_ID, "imported", "1.0.0", "import initial"),
    ]),
  );

  saved.version = "2.0.0";
  saved.text = "saved second";
  imported.text = "import second";
  compare(
    listing([saved, imported]),
    listing([
      entry(SAVED_ID, "saved", "2.0.0", "saved second"),
      entry(IMPORTED_ID, "imported", "1.0.0", "import second"),
    ]),
  );

  saved.version = "3.0.0";
  saved.text = "saved third";
  imported.version = "1.1.0";
  imported.text = "import third";
  const successive = compare(
    listing([saved, imported]),
    listing([
      entry(SAVED_ID, "saved", "3.0.0", "saved third"),
      entry(IMPORTED_ID, "imported", "1.1.0", "import third"),
    ]),
  );
  assert.deepEqual(successive.versionChanges, [
    {
      id: SAVED_ID,
      origin: "saved",
      name: "shared-name",
      fromVersion: "2.0.0",
      toVersion: "3.0.0",
    },
    {
      id: IMPORTED_ID,
      origin: "imported",
      name: "shared-name",
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
    },
  ]);

  saved.version = "4.0.0";
  saved.text = "saved while unreadable";
  imported.text = "import fourth";
  compare(
    listing([imported], [SAVED_ID + ".json"]),
    listing(
      [entry(IMPORTED_ID, "imported", "1.1.0", "import fourth")],
      [SAVED_ID + ".json"],
    ),
  );

  saved.version = "5.0.0";
  saved.text = "saved recovered";
  imported.name = "changed imported name";
  imported.text = "import fifth";
  compare(
    listing([saved, imported]),
    listing([
      entry(SAVED_ID, "saved", "5.0.0", "saved recovered"),
      entry(
        IMPORTED_ID,
        "imported",
        "1.1.0",
        "import fifth",
        "changed imported name",
      ),
    ]),
  );
  assert.deepEqual(reusedReports.at(-1).versionChanges, [
    {
      id: SAVED_ID,
      origin: "saved",
      name: "shared-name",
      fromVersion: "3.0.0",
      toVersion: "5.0.0",
    },
  ]);
  assert.deepEqual(reusedReports.at(-1).textEdits, [
    {
      id: IMPORTED_ID,
      origin: "imported",
      name: "changed imported name",
      version: "1.1.0",
    },
  ]);

  compare(
    listing([saved]),
    listing([entry(SAVED_ID, "saved", "5.0.0", "saved recovered")]),
  );
  assert.deepEqual(reusedReports.at(-1).removals, [
    {
      id: IMPORTED_ID,
      origin: "imported",
      name: "changed imported name",
      version: "1.1.0",
    },
  ]);

  assert.deepEqual(reusedReports[1].versionChanges, [
    {
      id: SAVED_ID,
      origin: "saved",
      name: "shared-name",
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
    },
  ]);
  assert.deepEqual(reusedReports[1].textEdits, [
    {
      id: IMPORTED_ID,
      origin: "imported",
      name: "shared-name",
      version: "1.0.0",
    },
  ]);
});
