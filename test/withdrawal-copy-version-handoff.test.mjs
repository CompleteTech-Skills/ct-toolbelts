import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalCopyVersionHandoff } from "../packages/picker/src/withdrawal-copy-version-handoff.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const checkedAt = "2026-12-29T10:00:00.000Z";
const priorReason = "Earlier synthetic release defect.";
const sharedReason = "Whole belt review is pending.";

function handoff(overrides = {}) {
  return {
    beltName: "starter",
    savedCopy: {
      id: "saved-copy",
      source: "saved",
      version: "1.0.0",
    },
    replacementVersion: "2.0.0",
    otherCopies: [
      { id: "imported-twin", source: "imported", version: "1.0.0" },
    ],
    snapshot: {
      checkedAt,
      list: {
        format_version: 1,
        generated_at: "2026-12-29T09:00:00.000Z",
        notices: [
          {
            belt: "starter",
            version: "1.0.0",
            state: "withdrawn",
            reason: priorReason,
            at: "2026-12-28T08:00:00.000Z",
          },
          {
            belt: "starter",
            version: null,
            state: "on-hold",
            reason: sharedReason,
            at: "2026-12-28T09:00:00.000Z",
          },
        ],
      },
    },
    now,
    maxAgeMs: 3 * 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

test("replacement keeps belt-wide warning and shows prior exact reason separately", () => {
  const input = handoff();
  const before = structuredClone(input);
  const result = withdrawalCopyVersionHandoff(input);
  const html = renderNodes(result.view.body);

  assert.deepEqual(input, before);
  assert.deepEqual(
    result.rows.map(({ id, source, version, status }) => [
      id,
      source,
      version,
      status,
    ]),
    [
      ["saved-copy", "saved", "1.0.0", "warn"],
      ["saved-copy", "saved", "2.0.0", "warn"],
      ["imported-twin", "imported", "1.0.0", "warn"],
    ],
  );
  assert.match(html, /Replacement version 2\.0\.0/);
  assert.match(html, /Whole belt review is pending\./);
  assert.match(
    html,
    /Earlier version reason.*Earlier synthetic release defect\./,
  );
  assert.match(html, /Imported.*1\.0\.0/);
  assert.match(html, /2026-12-29T10:00:00\.000Z/);
  assert.match(html, /does not establish that the earlier notice was lifted/);
  assert.doesNotMatch(html, /<(?:form|button|input|a)\b|load this belt/i);
});

test("rollback applies the same snapshot to the prior version again", () => {
  const result = withdrawalCopyVersionHandoff(
    handoff({
      savedCopy: { id: "saved-copy", source: "saved", version: "2.0.0" },
      replacementVersion: "1.0.0",
      otherCopies: [],
    }),
  );
  const html = renderNodes(result.view.body);

  assert.deepEqual(
    result.rows.map(({ version, status }) => [version, status]),
    [
      ["2.0.0", "warn"],
      ["1.0.0", "warn"],
    ],
  );
  assert.match(html, /Replacement version 1\.0\.0/);
  assert.match(html, /Earlier synthetic release defect\./);
  assert.match(html, /Whole belt review is pending\./);
});

test("stale unmatched notice list leaves replacement status unknown and preserves prior reason", () => {
  const result = withdrawalCopyVersionHandoff(
    handoff({
      snapshot: {
        checkedAt: "2026-12-20T10:00:00.000Z",
        list: {
          format_version: 1,
          generated_at: "2026-12-20T09:00:00.000Z",
          notices: [
            {
              belt: "starter",
              version: "1.0.0",
              state: "withdrawn",
              reason: priorReason,
              at: "2026-12-18T08:00:00.000Z",
            },
          ],
        },
      },
    }),
  );
  const html = renderNodes(result.view.body);

  assert.deepEqual(
    result.rows.map(({ version, status, stale, lastChecked }) => [
      version,
      status,
      stale,
      lastChecked,
    ]),
    [
      ["1.0.0", "warn", true, "2026-12-20T10:00:00.000Z"],
      ["2.0.0", "unknown", true, "2026-12-20T10:00:00.000Z"],
      ["1.0.0", "warn", true, "2026-12-20T10:00:00.000Z"],
    ],
  );
  assert.match(html, /status is unknown/);
  assert.match(html, /Earlier synthetic release defect\./);
  assert.match(html, /Last checked.*2026-12-20T10:00:00\.000Z/);
  assert.match(html, /cannot confirm that the earlier notice was lifted/);
});
