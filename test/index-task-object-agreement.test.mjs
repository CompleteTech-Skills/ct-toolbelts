import assert from "node:assert/strict";
import test from "node:test";
import { compareIndexTaskObjectAgreement } from "../packages/core/src/index-task-object-agreement.ts";

const entry = (id, tasks, origin = "stated") => ({
  id,
  name: id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...(tasks === undefined ? {} : { tasks: { value: tasks, origin } }),
});

test("groups exact matches and reports original positions and provenance", () => {
  const result = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "audit", object: "repository files" },
      { verb: "review", object: "release notes" },
    ]),
    entry(
      "listing",
      [
        { verb: "review", object: "release notes" },
        { verb: "audit", object: "repository files" },
      ],
      "worked-out",
    ),
  );

  assert.deepEqual(result.exactMatches, [
    {
      verb: "audit",
      object: "repository files",
      reviewer1: [{ position: 0, origin: "stated" }],
      reviewer2: [{ position: 1, origin: "worked-out" }],
    },
    {
      verb: "review",
      object: "release notes",
      reviewer1: [{ position: 1, origin: "stated" }],
      reviewer2: [{ position: 0, origin: "worked-out" }],
    },
  ]);
  assert.deepEqual(result.sharedVerbsDifferentObjects, []);
  assert.deepEqual(result.sharedObjectsDifferentVerbs, []);
  assert.deepEqual(result.neither, { reviewer1: [], reviewer2: [] });
});

test("keeps many-to-many shared verb disagreements grouped without pairing", () => {
  const result = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "check", object: "redirects" },
    ]),
    entry("listing", [
      { verb: "check", object: "pages" },
      { verb: "check", object: "images" },
    ]),
  );

  assert.deepEqual(result.sharedVerbsDifferentObjects, [
    {
      verb: "check",
      reviewer1: [
        { position: 0, origin: "stated" },
        { position: 1, origin: "stated" },
      ],
      reviewer2: [
        { position: 0, origin: "stated" },
        { position: 1, origin: "stated" },
      ],
    },
  ]);
});

test("does not report repeated exact verbs as disagreements on self-comparison", () => {
  const listing = entry("listing", [
    { verb: "check", object: "links" },
    { verb: "check", object: "pages" },
  ]);

  const result = compareIndexTaskObjectAgreement(listing, listing);

  assert.equal(result.exactMatches.length, 2);
  assert.deepEqual(result.sharedVerbsDifferentObjects, []);
  assert.deepEqual(result.sharedObjectsDifferentVerbs, []);
});

test("does not report repeated exact objects as disagreements on self-comparison", () => {
  const listing = entry("listing", [
    { verb: "audit", object: "records" },
    { verb: "review", object: "records" },
  ]);

  const result = compareIndexTaskObjectAgreement(listing, listing);

  assert.equal(result.exactMatches.length, 2);
  assert.deepEqual(result.sharedObjectsDifferentVerbs, []);
  assert.deepEqual(result.sharedVerbsDifferentObjects, []);
});

test("keeps genuine disagreement tasks when the lists also have exact matches", () => {
  const result = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "check", object: "files" },
    ]),
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "check", object: "pages" },
    ]),
  );

  assert.deepEqual(result.sharedVerbsDifferentObjects, [
    {
      verb: "check",
      reviewer1: [{ position: 1, origin: "stated" }],
      reviewer2: [{ position: 1, origin: "stated" }],
    },
  ]);
});

test("keeps one-sided extras that share a verb with an exact match", () => {
  const leftExtra = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "check", object: "pages" },
    ]),
    entry("listing", [{ verb: "check", object: "links" }]),
  );
  assert.deepEqual(leftExtra.sharedVerbsDifferentObjects, [
    {
      verb: "check",
      reviewer1: [{ position: 1, origin: "stated" }],
      reviewer2: [],
    },
  ]);
  assert.deepEqual(leftExtra.neither, { reviewer1: [], reviewer2: [] });

  const rightExtra = compareIndexTaskObjectAgreement(
    entry("listing", [{ verb: "check", object: "links" }]),
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "check", object: "pages" },
    ]),
  );
  assert.deepEqual(rightExtra.sharedVerbsDifferentObjects, [
    {
      verb: "check",
      reviewer1: [],
      reviewer2: [{ position: 1, origin: "stated" }],
    },
  ]);
  assert.deepEqual(rightExtra.neither, { reviewer1: [], reviewer2: [] });
});

test("keeps one-sided extras that share an object with an exact match", () => {
  const leftExtra = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "read", object: "links" },
    ]),
    entry("listing", [{ verb: "check", object: "links" }]),
  );
  assert.deepEqual(leftExtra.sharedObjectsDifferentVerbs, [
    {
      object: "links",
      reviewer1: [{ position: 1, origin: "stated" }],
      reviewer2: [],
    },
  ]);
  assert.deepEqual(leftExtra.neither, { reviewer1: [], reviewer2: [] });

  const rightExtra = compareIndexTaskObjectAgreement(
    entry("listing", [{ verb: "check", object: "links" }]),
    entry("listing", [
      { verb: "check", object: "links" },
      { verb: "read", object: "links" },
    ]),
  );
  assert.deepEqual(rightExtra.sharedObjectsDifferentVerbs, [
    {
      object: "links",
      reviewer1: [],
      reviewer2: [{ position: 1, origin: "stated" }],
    },
  ]);
  assert.deepEqual(rightExtra.neither, { reviewer1: [], reviewer2: [] });
});

test("reports shared object with different verbs and unrelated tasks", () => {
  const result = compareIndexTaskObjectAgreement(
    entry("listing", [
      { verb: "audit", object: "records" },
      { verb: "write", object: "summaries" },
    ]),
    entry("listing", [
      { verb: "review", object: "records" },
      { verb: "publish", object: "guides" },
    ]),
  );

  assert.deepEqual(result.sharedObjectsDifferentVerbs, [
    {
      object: "records",
      reviewer1: [{ position: 0, origin: "stated" }],
      reviewer2: [{ position: 0, origin: "stated" }],
    },
  ]);
  assert.deepEqual(result.neither, {
    reviewer1: [{ position: 1, origin: "stated" }],
    reviewer2: [{ position: 1, origin: "stated" }],
  });
});

test("does not treat near-identical object phrases as shared", () => {
  const result = compareIndexTaskObjectAgreement(
    entry("listing", [{ verb: "audit", object: "release notes" }]),
    entry("listing", [{ verb: "review", object: "release note" }]),
  );
  assert.deepEqual(result.sharedObjectsDifferentVerbs, []);
  assert.deepEqual(
    result.neither.reviewer1.map((task) => task.position),
    [0],
  );
  assert.deepEqual(
    result.neither.reviewer2.map((task) => task.position),
    [0],
  );
});

test("handles repeated verbs, empty task fields, and different listing ids", () => {
  const repeated = compareIndexTaskObjectAgreement(
    entry("listing", [{ verb: "scan", object: "files" }]),
    entry("listing", [{ verb: "scan", object: "folders" }]),
  );
  assert.equal(repeated.sharedVerbsDifferentObjects.length, 1);

  const empty = compareIndexTaskObjectAgreement(
    entry("listing", undefined),
    entry("listing", [{ verb: "scan", object: "folders" }]),
  );
  assert.deepEqual(empty.exactMatches, []);
  assert.deepEqual(empty.neither.reviewer1, []);
  assert.deepEqual(
    empty.neither.reviewer2.map((task) => task.position),
    [0],
  );

  assert.throws(
    () =>
      compareIndexTaskObjectAgreement(
        entry("one", [{ verb: "scan", object: "files" }]),
        entry("two", [{ verb: "scan", object: "files" }]),
      ),
    /same listing id/,
  );
});
