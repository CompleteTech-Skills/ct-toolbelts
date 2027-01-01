import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  createLibraryOriginSelectionScreen,
  LIBRARY_ORIGIN_CANCEL_ACTION,
  LIBRARY_ORIGIN_SELECT_ACTION,
} from "../packages/picker/src/library-origin-selection-screen.ts";
import {
  LIBRARY_ORIGIN_INSPECT_ACTION,
  LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION,
} from "../packages/picker/src/library-origin-inspection.ts";

const pinA = "a".repeat(40);
const pinB = "b".repeat(40);

function entry(id, origin, commit, description = "Same belt") {
  const belt = {
    format_version: 1,
    name: "same-belt",
    version: "1.2.3",
    description,
    items: [
      {
        kind: "skill",
        name: "checker",
        repo: "github.com/example/skills",
        path: "checker",
        commit,
      },
    ],
  };
  return {
    id,
    origin,
    storedAt: `${id}-time`,
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
  };
}

function reader(entries, unreadable = []) {
  let current = [...entries];
  let broken = [...unreadable];
  let fail = false;
  return {
    set(next, unreadableNow = []) {
      current = [...next];
      broken = [...unreadableNow];
    },
    setFailure(value) {
      fail = value;
    },
    async list() {
      if (fail) throw new Error("read failed");
      return { entries: [...current], unreadable: [...broken] };
    },
  };
}

function values(action, fields = {}) {
  return Object.fromEntries(
    Object.entries({ action, ...fields }).map(([key, value]) => [key, [value]]),
  );
}

test("inspect same-version content differences, return refreshed, then select", async () => {
  const saved = entry("saved-id", "saved", pinA);
  const imported = entry("import-id", "imported", pinB);
  const library = reader([saved, imported]);
  const screen = createLibraryOriginSelectionScreen(saved, library);
  const chooser = await screen.page();
  assert.match(chooser, /Same-name choices/);
  assert.match(chooser, /Inspect saved and other copy/);
  assert.match(chooser, /Inspect imported and other copy/);

  const inspected = await screen.actions[LIBRARY_ORIGIN_INSPECT_ACTION](
    values(LIBRARY_ORIGIN_INSPECT_ACTION),
  );
  assert.match(inspected.main, /Pinned version changes/);
  assert.match(inspected.main, /1\.2\.3/);
  assert.match(inspected.main, new RegExp(`${pinA}.*→.*${pinB}`));

  const edited = entry("import-id", "imported", pinA, "Edited description");
  library.set([saved, edited]);
  const returned = await screen.actions[
    LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION
  ](values(LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION, { name: saved.name }));
  assert.match(returned.main, /replaced or changed during inspection/);
  const selected = await screen.submit(
    values(LIBRARY_ORIGIN_SELECT_ACTION, {
      originalMissing: "no",
      candidateId: edited.id,
      candidateOrigin: edited.origin,
      candidateStoredAt: edited.storedAt,
      candidateName: edited.name,
      candidateVersion: edited.version,
      candidateTextSha256: createHash("sha256")
        .update(edited.text, "utf8")
        .digest("hex"),
    }),
  );
  assert.equal(selected.status, "selected");
  assert.equal(selected.entry.id, edited.id);
});

test("one missing origin is identified as absent and cancellation yields no choice", async () => {
  const saved = entry("saved-id", "saved", pinA);
  const library = reader([saved]);
  const screen = createLibraryOriginSelectionScreen(saved, library);
  const inspection = await screen.actions[LIBRARY_ORIGIN_INSPECT_ACTION](
    values(LIBRARY_ORIGIN_INSPECT_ACTION),
  );
  assert.match(
    inspection.main,
    /Imported copy: <\/strong>No copy is available/,
  );
  assert.match(inspection.main, /no copy on one side to compare/);
  assert.doesNotMatch(inspection.main, /Could not read this library entry/);

  const imported = entry("import-id", "imported", pinB);
  library.set([imported]);
  const afterRemoval = await createLibraryOriginSelectionScreen(
    saved,
    library,
  ).actions[LIBRARY_ORIGIN_INSPECT_ACTION](
    values(LIBRARY_ORIGIN_INSPECT_ACTION),
  );
  assert.match(afterRemoval.main, /Saved copy: <\/strong>No copy is available/);
  assert.doesNotMatch(afterRemoval.main, /Could not read this library entry/);

  library.set([saved], ["unreadable record"]);
  const returned = await screen.actions[
    LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION
  ](values(LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION, { name: saved.name }));
  assert.match(returned.main, /became unreadable during inspection/);

  library.setFailure(true);
  const cancelled = await screen.submit(values(LIBRARY_ORIGIN_CANCEL_ACTION));
  assert.equal(cancelled.status, "cancelled");
  assert.match(renderPage(cancelled.view), /No copy selected/);
});
