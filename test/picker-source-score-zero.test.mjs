import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerResultScoreContext } from "../packages/picker/src/picker-result-score-context.ts";
import {
  compareSourceScoreChanges,
  sourceScoreChangesView,
} from "../packages/picker/src/picker-source-score-changes.ts";
import { summarizeSourceScoreCoverage } from "../packages/picker/src/picker-source-score-coverage.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { selectedScoreCoverageView } from "../packages/picker/src/selected-score-coverage.ts";

const QUERY = "lint";
const SELECTED_ID = "skill-alpha";
const CHANGING_SOURCE = "site-a";
const UNCHANGED_SOURCE = "site-b";
const SKIPPED_SIMILAR_SOURCE = "site-a-mirror";

const UNCHANGED_SCORE = Object.freeze({
  source: UNCHANGED_SOURCE,
  label: "Rating",
  value: 4,
  max: 5,
});

const STEPS = [
  {
    name: "numeric zero",
    scores: [
      { source: CHANGING_SOURCE, label: "Rating", value: 0, max: 5 },
      UNCHANGED_SCORE,
    ],
    siteAScored: true,
    resultPattern: /site-a: Rating 0 \/ 5/,
    detailPattern: /0<\/span> \/ <span dir="ltr">5<\/span>/,
  },
  {
    name: "absent",
    scores: [UNCHANGED_SCORE],
    siteAScored: false,
    resultPattern: null,
    detailPattern: /No score reported by this source\./,
  },
  {
    name: "textual zero",
    scores: [
      { source: CHANGING_SOURCE, label: "Rating", value: "0" },
      UNCHANGED_SCORE,
    ],
    siteAScored: true,
    resultPattern: /site-a: Rating 0(?:<|\s)/,
    detailPattern: /&quot;0&quot;<\/span> \(no maximum supplied\)/,
  },
  {
    name: "numeric zero with different maximum",
    scores: [
      { source: CHANGING_SOURCE, label: "Rating", value: 0, max: 10 },
      UNCHANGED_SCORE,
    ],
    siteAScored: true,
    resultPattern: /site-a: Rating 0 \/ 10/,
    detailPattern: /0<\/span> \/ <span dir="ltr">10<\/span>/,
  },
];

function makeSelectedRow(scores) {
  return {
    id: SELECTED_ID,
    kind: "skill",
    name: "Alpha linter",
    provider: "Org One",
    sources: [CHANGING_SOURCE, UNCHANGED_SOURCE],
    trust: "verified",
    scores: scores.map((score) => ({ ...score })),
  };
}

function makeUnrelatedRow() {
  return {
    id: "skill-beta",
    kind: "skill",
    name: "Beta helper",
    provider: "Org Two",
    sources: [UNCHANGED_SOURCE],
    trust: "Trust not known",
    scores: [{ source: UNCHANGED_SOURCE, label: "Rating", value: 3, max: 5 }],
  };
}

function makeSearchState(mode, step) {
  const skipped =
    mode === "partial"
      ? [
          {
            source: SKIPPED_SIMILAR_SOURCE,
            reason: "timeout",
            message: "Timed out.",
          },
        ]
      : [
          {
            source: SKIPPED_SIMILAR_SOURCE,
            reason: "offline",
            message: "Offline.",
          },
        ];

  return {
    state: mode === "offline" ? "offline" : "results",
    text: QUERY,
    rows: [makeSelectedRow(step.scores), makeUnrelatedRow()],
    skipped,
    selectedIds: [SELECTED_ID],
  };
}

function extractSection(html, startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker ${startMarker}`);
  const end = endMarker ? html.indexOf(endMarker, start) : -1;
  return html.slice(start, end === -1 ? html.length : end);
}

function loadScorePreview(requestId, selectedRow) {
  const loadScore = calculateLoadScore({
    items: [{ kind: "skill", tokens: 600, loaded: true }],
    totalContext: 10_000,
  });
  const warning = describeScore(loadScore, {
    estimate: false,
    personPresent: true,
  });
  const view = beltView({
    requestId,
    name: "Preview belt",
    items: [
      {
        id: selectedRow.id,
        kind: "skill",
        name: selectedRow.name,
        provider: selectedRow.provider,
        trust: selectedRow.trust,
        tokens: 600,
      },
    ],
    warning,
  });
  const html = renderNodes(view.body);
  return {
    loadScore,
    warning,
    view,
    sectionHtml: extractSection(
      html,
      '<section aria-label="Load score">',
      "</section>",
    ),
  };
}

for (const mode of ["partial", "offline"]) {
  test(`follows selected result through zero/absent/text-zero/new-max in ${mode} results`, () => {
    const states = STEPS.map((step) => makeSearchState(mode, step));
    const expectedSkipLabel = mode === "partial" ? "Timed out" : "Offline";
    const expectedHeading = mode === "partial" ? /Partial results/ : /Offline/;
    const baselinePreview = loadScorePreview("req-0", states[0].rows[0]);

    assert.deepEqual(accessibilityProblems(baselinePreview.view), []);

    for (let i = 0; i < STEPS.length; i += 1) {
      const step = STEPS[i];
      const state = states[i];
      const snapshot = structuredClone(state);
      const selectedRow = state.rows[0];

      // 1. Rendered search result view and selection summary.
      const view = searchView(state);
      assert.deepEqual(accessibilityProblems(view), []);
      const html = renderNodes(view.body);

      assert.match(html, expectedHeading);
      const skippedHtml = extractSection(
        html,
        '<section aria-label="Skipped sources">',
        "</section>",
      );
      assert.match(
        skippedHtml,
        new RegExp(`${SKIPPED_SIMILAR_SOURCE}: ${expectedSkipLabel}`),
      );
      assert.doesNotMatch(skippedHtml, new RegExp(`(?<!-)${CHANGING_SOURCE}:`));

      const rowHtml = extractSection(
        html,
        '<li id="result-0">',
        '<li id="result-1">',
      );
      assert.match(rowHtml, /value="skill-alpha"[^>]*checked/);
      assert.match(rowHtml, /site-b: Rating 4 \/ 5/);
      if (step.resultPattern === null) {
        assert.doesNotMatch(rowHtml, /site-a: Rating/);
      } else {
        assert.match(rowHtml, step.resultPattern);
      }

      const summaryHtml = extractSection(
        html,
        '<section id="selection-summary">',
        "</section>",
      );
      assert.match(summaryHtml, /1 selected result: 1 skill, 0 tools\./);
      assert.match(
        summaryHtml,
        /data-selected-id="skill-alpha">Alpha linter \(skill, Org One\)/,
      );

      // 2. Selection score coverage summary.
      const selectedCoverage = selectedScoreCoverageView({
        previousText: QUERY,
        previousSelection: [
          {
            id: SELECTED_ID,
            name: selectedRow.name,
            kind: selectedRow.kind,
            sources: selectedRow.sources,
          },
        ],
        currentState: state,
      });
      assert.equal(
        selectedCoverage.summary.selection.items[0].status,
        "still-found",
      );
      const coverageBySource = new Map(
        selectedCoverage.summary.scores.sources.map((entry) => [
          entry.source,
          entry,
        ]),
      );
      assert.deepEqual(coverageBySource.get(CHANGING_SOURCE), {
        source: CHANGING_SOURCE,
        listedRows: 1,
        scoredRows: step.siteAScored ? 1 : 0,
        unscoredRows: step.siteAScored ? 0 : 1,
        unlistedScoredRows: 0,
        listedRowIds: [SELECTED_ID],
        scoredRowIds: step.siteAScored ? [SELECTED_ID] : [],
        unscoredRowIds: step.siteAScored ? [] : [SELECTED_ID],
        unlistedScoredRowIds: [],
        skippedReasons: [],
      });
      assert.deepEqual(coverageBySource.get(UNCHANGED_SOURCE), {
        source: UNCHANGED_SOURCE,
        listedRows: 1,
        scoredRows: 1,
        unscoredRows: 0,
        unlistedScoredRows: 0,
        listedRowIds: [SELECTED_ID],
        scoredRowIds: [SELECTED_ID],
        unscoredRowIds: [],
        unlistedScoredRowIds: [],
        skippedReasons: [],
      });
      assert.equal(coverageBySource.has(SKIPPED_SIMILAR_SOURCE), false);
      assert.deepEqual(selectedCoverage.summary.scores.skipped, [
        {
          source: SKIPPED_SIMILAR_SOURCE,
          reason: mode === "partial" ? "timeout" : "offline",
          label: expectedSkipLabel,
        },
      ]);

      // 3. Score detail view grouped by source.
      const detailNode = pickerResultScoreContext(selectedRow);
      assert.notEqual(detailNode, null);
      const detailHtml = renderNodes([detailNode]);
      assert.match(
        detailHtml,
        /A reported value of 0 is distinct from a missing score\./,
      );
      const siteADetail = extractSection(
        detailHtml,
        '<section aria-label="Scores from site-a">',
        '<section aria-label="Scores from site-b">',
      );
      assert.match(siteADetail, step.detailPattern);
      const siteBDetail = extractSection(
        detailHtml,
        '<section aria-label="Scores from site-b">',
        "</section>",
      );
      assert.match(siteBDetail, /4<\/span> \/ <span dir="ltr">5<\/span>/);
      assert.doesNotMatch(detailHtml, /site-a-mirror/);

      // 4. Independent load score preview is unchanged across rating steps.
      const preview = loadScorePreview(`req-${i}`, selectedRow);
      assert.deepEqual(accessibilityProblems(preview.view), []);
      assert.deepEqual(preview.loadScore, baselinePreview.loadScore);
      assert.deepEqual(preview.warning, baselinePreview.warning);
      assert.equal(preview.sectionHtml, baselinePreview.sectionHtml);
      assert.equal(
        preview.view.announcement,
        baselinePreview.view.announcement,
      );

      // Inputs remain unmutated.
      assert.deepEqual(state, snapshot);
    }

    // Transition 0 -> 1: numeric zero / 5 to absent while site-a still lists it.
    const dropComp = compareSourceScoreChanges(states[0], states[1]);
    assert.equal(dropComp.status, "compared");
    assert.equal(dropComp.results.length, 1);
    assert.deepEqual(dropComp.results[0].changes, [
      {
        source: CHANGING_SOURCE,
        label: "Rating",
        kind: "dropped-by-source",
        scaleChanged: false,
        previous: {
          source: CHANGING_SOURCE,
          label: "Rating",
          value: 0,
          max: 5,
        },
      },
    ]);
    const dropHtml = renderNodes(
      sourceScoreChangesView(states[0], states[1]).body,
    );
    assert.match(
      dropHtml,
      /site-a: Rating was previously 0 \/ 5; site-a returned this result without this score/,
    );
    assert.doesNotMatch(dropHtml, /site-a was skipped/);
    assert.doesNotMatch(dropHtml, /site-b:/);

    // Transition 1 -> 2: absent to textual zero.
    const textZeroComp = compareSourceScoreChanges(states[1], states[2]);
    assert.equal(textZeroComp.status, "compared");
    assert.deepEqual(textZeroComp.results[0].changes, [
      {
        source: CHANGING_SOURCE,
        label: "Rating",
        kind: "added",
        scaleChanged: false,
        current: { source: CHANGING_SOURCE, label: "Rating", value: "0" },
      },
    ]);
    const textZeroHtml = renderNodes(
      sourceScoreChangesView(states[1], states[2]).body,
    );
    assert.match(
      textZeroHtml,
      /site-a: Rating reported &quot;0&quot; \(not present in the previous snapshot\)/,
    );
    assert.doesNotMatch(textZeroHtml, /site-b:/);

    // Transition 2 -> 3: textual zero to numeric zero / 10.
    const typeComp = compareSourceScoreChanges(states[2], states[3]);
    assert.equal(typeComp.status, "compared");
    assert.deepEqual(typeComp.results[0].changes, [
      {
        source: CHANGING_SOURCE,
        label: "Rating",
        kind: "type-changed",
        scaleChanged: true,
        previous: { source: CHANGING_SOURCE, label: "Rating", value: "0" },
        current: {
          source: CHANGING_SOURCE,
          label: "Rating",
          value: 0,
          max: 10,
        },
      },
    ]);
    const typeHtml = renderNodes(
      sourceScoreChangesView(states[2], states[3]).body,
    );
    assert.match(
      typeHtml,
      /site-a: Rating changed from &quot;0&quot; to 0 \/ 10 \(value type changed; do not compare as improvement or decline\)/,
    );
    assert.doesNotMatch(typeHtml, /site-b:/);

    // Direct 0 -> 3: numeric zero / 5 to numeric zero / 10 flags scale change.
    const scaleComp = compareSourceScoreChanges(states[0], states[3]);
    assert.equal(scaleComp.status, "compared");
    assert.deepEqual(scaleComp.results[0].changes, [
      {
        source: CHANGING_SOURCE,
        label: "Rating",
        kind: "scale-changed",
        scaleChanged: true,
        previous: {
          source: CHANGING_SOURCE,
          label: "Rating",
          value: 0,
          max: 5,
        },
        current: {
          source: CHANGING_SOURCE,
          label: "Rating",
          value: 0,
          max: 10,
        },
      },
    ]);
    const scaleHtml = renderNodes(
      sourceScoreChangesView(states[0], states[3]).body,
    );
    assert.match(
      scaleHtml,
      /site-a: Rating changed from 0 \/ 5 to 0 \/ 10 \(scale changed; do not compare as improvement or decline\)/,
    );
    assert.doesNotMatch(scaleHtml, /site-b:/);
  });
}

test("distinguishes a real zero from missing evidence on a single-source row", () => {
  const zeroRow = {
    id: "single-1",
    kind: "skill",
    name: "Single source skill",
    provider: "Org One",
    sources: [CHANGING_SOURCE],
    trust: "Trust not known",
    scores: [{ source: CHANGING_SOURCE, label: "Rating", value: 0, max: 5 }],
  };
  const absentRow = { ...zeroRow, scores: [] };
  const textZeroRow = {
    ...zeroRow,
    scores: [{ source: CHANGING_SOURCE, label: "Rating", value: "0" }],
  };

  const zeroSummary = summarizeSourceScoreCoverage({
    state: "results",
    text: QUERY,
    rows: [zeroRow],
    skipped: [],
    selectedIds: ["single-1"],
  });
  const absentSummary = summarizeSourceScoreCoverage({
    state: "results",
    text: QUERY,
    rows: [absentRow],
    skipped: [],
    selectedIds: ["single-1"],
  });
  const textZeroSummary = summarizeSourceScoreCoverage({
    state: "results",
    text: QUERY,
    rows: [textZeroRow],
    skipped: [],
    selectedIds: ["single-1"],
  });

  assert.equal(zeroSummary.scoredResults, 1);
  assert.equal(zeroSummary.unscoredResults, 0);
  assert.equal(absentSummary.scoredResults, 0);
  assert.equal(absentSummary.unscoredResults, 1);
  assert.equal(textZeroSummary.scoredResults, 1);
  assert.equal(textZeroSummary.unscoredResults, 0);
});
