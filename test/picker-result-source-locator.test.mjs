import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerResultSourceLocator } from "../packages/picker/src/picker-result-source-locator.ts";

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Shared skill",
    provider: "example-team",
    sources: [],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function state(rows, overrides = {}) {
  return {
    state: "results",
    text: "shared skill",
    rows,
    skipped: [],
    selectedIds: ["selected-id"],
    ...overrides,
  };
}

test("locates a shared skill and reports only the selected site's score", () => {
  const html = renderNodes([
    pickerResultSourceLocator(
      state([
        row("skill-1", {
          sources: ["alpha", "beta", "gamma"],
          scores: [
            { source: "alpha", label: "Stars", value: 20 },
            { source: "beta", label: "Stars", value: 4, max: 5 },
          ],
        }),
      ]),
      "alpha",
    ),
  ]);

  assert.match(html, /Results from alpha/);
  assert.match(html, /Original result row 1/);
  assert.match(html, /Shared skill \(ID: skill-1\)/);
  assert.match(html, /Site scores from alpha: Stars 20/);
  assert.match(html, /Listed elsewhere too: Yes, also listed on beta, gamma/);
  assert.doesNotMatch(html, /Stars 4 \/ 5/);
});

test("keeps repeated names with different IDs as separate ranked rows", () => {
  const rows = [
    row("id-first", { sources: ["alpha"] }),
    row("id-middle", { name: "Other", sources: ["beta"] }),
    row("id-last", { sources: ["alpha", "gamma"] }),
  ];
  const before = structuredClone(state(rows));
  const html = renderNodes([pickerResultSourceLocator(before, "alpha")]);

  assert.match(html, /Original result row 1/);
  assert.match(html, /Original result row 3/);
  assert.match(html, /ID: id-first/);
  assert.match(html, /ID: id-last/);
  assert.doesNotMatch(html, /ID: id-middle/);
  assert.deepEqual(before, state(rows));
});

test("shows missing site scores and retains a later skipped reason with earlier rows", () => {
  const html = renderNodes([
    pickerResultSourceLocator(
      state([row("earlier", { sources: ["alpha", "beta"] })], {
        skipped: [
          {
            source: "alpha",
            reason: "timeout",
            message: "The later page timed out",
          },
        ],
      }),
      "alpha",
    ),
  ]);

  assert.match(html, /ID: earlier/);
  assert.match(html, /No score reported by this source/);
  assert.match(html, /Listed elsewhere too: Yes, also listed on beta/);
  assert.match(html, /Skipped request for this source/);
  assert.match(html, /timeout: The later page timed out/);
});

test("keeps saved results and picks intact during an offline refresh", () => {
  const offline = state(
    [
      row("saved", {
        sources: ["alpha"],
        scores: [{ source: "alpha", label: "Rank", value: 2 }],
      }),
    ],
    {
      state: "offline",
      selectedIds: ["saved"],
      skipped: [{ source: "alpha", reason: "offline", message: "Offline." }],
    },
  );
  const before = structuredClone(offline);
  const html = renderNodes([pickerResultSourceLocator(offline, "alpha")]);

  assert.match(html, /ID: saved/);
  assert.match(html, /Offline refresh: these are saved results/);
  assert.match(html, /offline: Offline\./);
  assert.deepEqual(offline, before);
  assert.deepEqual(offline.selectedIds, ["saved"]);
});

test("returns nothing for a source absent from results and skipped facts", () => {
  assert.equal(pickerResultSourceLocator(state([row("other")]), "alpha"), null);
  assert.equal(
    pickerResultSourceLocator({ state: "loading", text: "x" }, "alpha"),
    null,
  );
});
