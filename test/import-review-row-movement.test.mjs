import test from "node:test";
import assert from "node:assert/strict";
import { compareImportReviewRowMovement } from "../packages/picker/src/import-review-row-movement.ts";

const skill = (repo, path, commit = "a") => ({
  kind: "skill",
  name: "shared label",
  provider: "provider",
  repo,
  path,
  commit,
});

const tool = (server, name, fingerprint = "a") => ({
  kind: "tool",
  server,
  tool: name,
  fingerprint,
  address: null,
});

const preview = (rows) => ({ status: "preview", rows });

test("reports survivor reorder and keeps full identities for repeated labels", () => {
  const previous = preview([
    skill("github.com/one/skills", "skills/shared"),
    skill("github.com/two/skills", "skills/shared"),
    tool("server-one", "shared label"),
    tool("server-two", "shared label"),
  ]);
  const current = preview([
    previous.rows[1],
    previous.rows[0],
    previous.rows[3],
    previous.rows[2],
  ]);

  const result = compareImportReviewRowMovement(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.rows.map((row) => [
      row.identity,
      row.previousRow,
      row.currentRow,
      row.movement,
    ]),
    [
      ["github.com/one/skills/skills/shared", 1, 2, "reordered"],
      ["github.com/two/skills/skills/shared", 2, 1, "reordered"],
      ["server-one / shared label", 3, 4, "reordered"],
      ["server-two / shared label", 4, 3, "reordered"],
    ],
  );
  assert.equal(result.readOnly, true);
  assert.equal(result.requiresFullReview, true);
});

test("labels insertion at the front as offsets instead of reorder", () => {
  const previous = preview([
    skill("github.com/org/a", "a"),
    tool("tools", "one"),
  ]);
  const current = preview([tool("tools", "new"), ...previous.rows]);
  const result = compareImportReviewRowMovement(previous, current);

  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.rows.map((row) => [row.previousRow, row.currentRow, row.movement]),
    [
      [1, 2, "offset"],
      [2, 3, "offset"],
      [null, 1, "added"],
    ],
  );
});

test("labels tool expansion as a local added row and later offsets", () => {
  const previous = preview([tool("tools", "first"), tool("tools", "last")]);
  const current = preview([
    tool("tools", "first"),
    tool("tools", "expanded"),
    tool("tools", "last"),
  ]);
  const result = compareImportReviewRowMovement(previous, current);

  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.rows.map((row) => [
      row.identity,
      row.previousRow,
      row.currentRow,
      row.movement,
    ]),
    [
      ["tools / first", 1, 1, "unchanged"],
      ["tools / last", 2, 3, "offset"],
      ["tools / expanded", null, 2, "added"],
    ],
  );
});

test("pairs pin revisions by identity while reporting accompanying moves", () => {
  const previous = preview([
    skill("github.com/org/skills", "skills/pinned", "old-pin"),
    tool("tools", "stable"),
  ]);
  const current = preview([
    tool("tools", "stable"),
    skill("github.com/org/skills", "skills/pinned", "new-pin"),
  ]);
  const result = compareImportReviewRowMovement(previous, current);

  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.rows.map((row) => [
      row.identity,
      row.previousRow,
      row.currentRow,
      row.movement,
    ]),
    [
      ["github.com/org/skills/skills/pinned", 1, 2, "reordered"],
      ["tools / stable", 2, 1, "reordered"],
    ],
  );
});

test("rejects a second preview that failed without reusing the previous preview", () => {
  const result = compareImportReviewRowMovement(
    preview([skill("github.com/org/skills", "skills/a")]),
    {
      status: "invalid",
      problems: [],
    },
  );

  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "current-not-preview");
  assert.match(result.message, /previous preview cannot be reused/);
});

test("reports duplicate identities as ambiguous", () => {
  const repeated = skill("github.com/org/skills", "skills/a");
  const result = compareImportReviewRowMovement(
    preview([repeated]),
    preview([repeated, repeated]),
  );

  assert.equal(result.status, "ambiguous");
  assert.deepEqual(result.duplicates, [
    {
      kind: "skill",
      identity: "github.com/org/skills/skills/a",
      previousCount: 1,
      currentCount: 2,
    },
  ]);
});
