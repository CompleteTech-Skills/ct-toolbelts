import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchSourceCoverageSection,
  summarizeSearchSourceCoverage,
} from "../packages/picker/src/search-source-coverage.ts";

const row = (id, name, sources) => ({
  id,
  kind: "skill",
  name,
  provider: null,
  sources,
  trust: "unknown",
  scores: [],
});

const results = (rows, skipped = []) => ({
  state: "results",
  text: "lint",
  rows,
  skipped,
});

test("counts source-exclusive and shared displayed rows, including repeated labels and equal names", () => {
  const state = results([
    row("one", "Same name", ["Alpha", "Alpha"]),
    row("two", "Same name", ["Alpha", "Beta", "Beta"]),
    row("three", "Other", ["Beta"]),
    row("four", "Unattributed", []),
  ]);

  assert.deepEqual(summarizeSearchSourceCoverage(state), {
    displayedResults: 4,
    unattributedResults: 1,
    sources: [
      { source: "Alpha", exclusiveResults: 1, sharedResults: 1 },
      { source: "Beta", exclusiveResults: 1, sharedResults: 1 },
    ],
    skipped: [],
  });
  const html = renderNodes([searchSourceCoverageSection(state)]);
  assert.match(html, /Counts cover the 4 displayed rows only/);
  assert.match(html, /Alpha: 1 exclusive, 1 shared/);
  assert.match(html, /Beta: 1 exclusive, 1 shared/);
  assert.match(html, /1 displayed result has no source attribution/);
});

test("keeps cached results counted when their source also has a skipped request", () => {
  const state = {
    state: "offline",
    text: "lint",
    rows: [
      row("cached", "Cached", ["Alpha"]),
      row("shared", "Shared", ["Alpha", "Beta"]),
    ],
    skipped: [
      { source: "Alpha", reason: "offline", message: "offline" },
      { source: "Gamma", reason: "timeout", message: "timeout" },
    ],
  };
  const summary = summarizeSearchSourceCoverage(state);
  assert.deepEqual(summary.sources, [
    { source: "Alpha", exclusiveResults: 1, sharedResults: 1 },
    { source: "Beta", exclusiveResults: 0, sharedResults: 1 },
  ]);
  assert.deepEqual(summary.skipped, [
    { source: "Alpha", reason: "offline" },
    { source: "Gamma", reason: "timeout" },
  ]);
  const html = renderNodes([searchSourceCoverageSection(state)]);
  assert.match(html, /Alpha: 1 exclusive, 1 shared/);
  assert.match(html, /Skipped requests/);
  assert.match(html, /Alpha: Offline/);
  assert.match(html, /Gamma: Timed out/);
});

test("renders empty partial results and an empty recovery without stale skipped requests", () => {
  const partialEmpty = results(
    [],
    [{ source: "Alpha", reason: "offline", message: "offline" }],
  );
  const partialHtml = renderNodes([searchSourceCoverageSection(partialEmpty)]);
  assert.match(partialHtml, /0 displayed rows only/);
  assert.match(partialHtml, /No displayed results have source attribution/);
  assert.match(partialHtml, /Alpha: Offline/);

  const recovered = results([row("fresh", "Fresh", ["Beta"])]);
  const recoveredHtml = renderNodes([searchSourceCoverageSection(recovered)]);
  assert.match(recoveredHtml, /Beta: 1 exclusive, 0 shared/);
  assert.match(recoveredHtml, /No source requests were skipped/);
  assert.doesNotMatch(recoveredHtml, /Alpha/);
});

test("does not render a coverage section outside a completed search state", () => {
  assert.equal(searchSourceCoverageSection({ state: "empty" }), null);
  assert.equal(
    searchSourceCoverageSection({ state: "loading", text: "lint" }),
    null,
  );
  assert.equal(
    searchSourceCoverageSection({
      state: "error",
      text: "lint",
      message: "failed",
    }),
    null,
  );
});
