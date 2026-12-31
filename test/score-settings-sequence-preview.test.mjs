import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  previewScoreSettingsSequence,
  scoreSettingsSequencePreviewSection,
} from "../packages/picker/src/score-settings-sequence-preview.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

test("matches score-load-sequence fixed measurement and reports first group per level", () => {
  const sequence = {
    initial: { items: [], totalContext: 200_000 },
    groups: [
      Array.from({ length: 7 }, () => tool(900)),
      Array.from({ length: 13 }, () => tool(900)),
    ],
  };

  const reference = calculateLoadScoreSequence(sequence);
  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(preview.readOnly, true);
  assert.deepEqual(preview.saved.firstReached, reference.firstReached);
  assert.deepEqual(preview.draft.firstReached, reference.firstReached);
  assert.deepEqual(preview.saved.steps, reference.steps);
  assert.deepEqual(
    preview.levels.map((row) => [
      row.key,
      row.saved.status,
      row.saved.step,
      row.changed,
    ]),
    [
      ["warning", "reached", 2, false],
      ["slowDown", "never-reached", null, false],
      ["strongWarning", "never-reached", null, false],
    ],
  );
});

test("multiplier-only change shifts first warning points while keeping limits", () => {
  const sequence = {
    initial: { items: [], totalContext: 200_000 },
    groups: [
      Array.from({ length: 7 }, () => tool(900)),
      Array.from({ length: 13 }, () => tool(900)),
    ],
  };
  const draft = { ...DEFAULT_SCORE_SETTINGS, multiplier: 10 };

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.deepEqual(preview.saved.firstReached, {
    warning: 2,
    slowDown: null,
    strongWarning: null,
  });
  assert.deepEqual(preview.draft.firstReached, {
    warning: 2,
    slowDown: 2,
    strongWarning: null,
  });
  assert.equal(preview.draft.steps[1].score.display, "55");
  assert.deepEqual(preview.confirmationRanges, [
    {
      firstStep: 1,
      lastStep: 2,
      saved: "not-required",
      draft: "not-required",
      comparison: "neither",
    },
  ]);
  assert.deepEqual(preview.levels[1], {
    key: "slowDown",
    level: "slow-down",
    label: "Slow down",
    saved: { status: "never-reached", step: null, score: null },
    draft: {
      status: "reached",
      step: 2,
      score: preview.draft.steps[1].score,
    },
    changed: true,
    stepShift: null,
  });
});

test("closer ascending limits are accepted and detect level jumps within one group", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [
      [tool(9_780)], // display 25
      [tool(16)], // display 25.5
    ],
  };
  const draft = {
    warning: 25.1,
    slowDown: 25.2,
    strongWarning: 25.3,
    multiplier: 5,
  };

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(preview.saved.steps[0].score.display, "25");
  assert.equal(preview.saved.steps[1].score.display, "25.5");
  assert.deepEqual(preview.saved.firstReached, {
    warning: 1,
    slowDown: null,
    strongWarning: null,
  });
  assert.deepEqual(preview.draft.firstReached, {
    warning: 2,
    slowDown: 2,
    strongWarning: 2,
  });
  assert.deepEqual(
    preview.levels.map((row) => [
      row.key,
      row.draft.status,
      row.draft.step,
      row.changed,
    ]),
    [
      ["warning", "reached", 2, true],
      ["slowDown", "reached", 2, true],
      ["strongWarning", "reached", 2, true],
    ],
  );
  assert.equal(preview.levels[0].stepShift, 1);
});

test("handles a jump over several levels in a single group and already-reached initial state", () => {
  const initial = { items: [tool(9_780)], totalContext: 100_000 };
  const sequence = {
    initial,
    groups: [[tool(16)], Array.from({ length: 100 }, () => tool(900))],
  };
  const draft = {
    warning: 25,
    slowDown: 25.5,
    strongWarning: 26,
    multiplier: 5,
  };

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(preview.levels[0].saved.status, "already-reached");
  assert.equal(preview.levels[0].saved.step, 0);
  assert.deepEqual(preview.saved.firstReached, {
    warning: 0,
    slowDown: 2,
    strongWarning: 2,
  });
  assert.deepEqual(preview.draft.firstReached, {
    warning: 0,
    slowDown: 1,
    strongWarning: 2,
  });
  assert.equal(preview.levels[0].stepShift, 0);
  assert.equal(preview.levels[1].stepShift, -1);
  assert.equal(preview.levels[2].stepShift, 0);
  assert.deepEqual(preview.initialConfirmation, {
    saved: "not-required",
    draft: "not-required",
    comparison: "neither",
  });
});

test("retains measured residents in initial state without promoting added groups", () => {
  const resident = tool(900, {
    resident: true,
    loaded: false,
    inContext: true,
  });
  const added = [tool(500), tool(700)];
  const sequence = {
    initial: { items: [resident], freeContext: 10_000 },
    groups: [added],
  };
  const before = structuredClone(sequence);

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 6 },
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(preview.saved.initial.itemCount, 1);
  assert.equal(preview.saved.initial.tokensUsed, 900);
  assert.equal(preview.saved.initial.contextCapacity, 10_900);
  assert.equal(preview.saved.steps[0].score.contextCapacity, 10_900);
  assert.equal(preview.draft.steps[0].score.contextCapacity, 10_900);
  assert.deepEqual(
    preview.saved.steps[0].score,
    scoreWithSettings(
      { items: [resident, ...added], freeContext: 10_000 },
      DEFAULT_SCORE_SETTINGS,
    ),
  );
  assert.deepEqual(sequence, before);
});

test("applies half-up rounding boundaries consistently when classifying levels", () => {
  const sequence = {
    initial: { items: [tool(9_780)], totalContext: 100_000 },
    groups: [[tool(16)]],
  };

  const atExact = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    { warning: 25.4, slowDown: 25.5, strongWarning: 25.6, multiplier: 5 },
    sequence,
  );

  assert.equal(atExact.valid, true);
  assert.equal(atExact.saved.initial.display, "25");
  assert.equal(atExact.saved.steps[0].score.display, "25.5");
  assert.equal(atExact.draft.initial.level, "good");
  assert.equal(atExact.draft.steps[0].score.level, "slow-down");
  assert.deepEqual(atExact.confirmationRanges, [
    {
      firstStep: 1,
      lastStep: 1,
      saved: "not-required",
      draft: "not-required",
      comparison: "neither",
    },
  ]);
  assert.deepEqual(atExact.draft.firstReached, {
    warning: 1,
    slowDown: 1,
    strongWarning: null,
  });
});

test("reports unknown capacity for every level without throwing", () => {
  const sequence = {
    initial: { items: [] },
    groups: [[tool(900)], [tool(900)]],
  };

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 10 },
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(preview.saved.initial.display, "unknown");
  assert.equal(preview.draft.initial.display, "unknown");
  assert.deepEqual(
    preview.levels.map((row) => [
      row.key,
      row.saved.status,
      row.draft.status,
      row.changed,
    ]),
    [
      ["warning", "unknown", "unknown", false],
      ["slowDown", "unknown", "unknown", false],
      ["strongWarning", "unknown", "unknown", false],
    ],
  );
  assert.deepEqual(preview.initialConfirmation, {
    saved: "unavailable",
    draft: "unavailable",
    comparison: "unavailable",
  });
  assert.deepEqual(preview.confirmationRanges, [
    {
      firstStep: 1,
      lastStep: 2,
      saved: "unavailable",
      draft: "unavailable",
      comparison: "unavailable",
    },
  ]);
});

test("restoring defaults previews default settings without mutating saved values", () => {
  const saved = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 10,
  };
  const savedBefore = structuredClone(saved);
  const sequence = {
    initial: { items: [], totalContext: 200_000 },
    groups: [
      Array.from({ length: 7 }, () => tool(900)),
      Array.from({ length: 13 }, () => tool(900)),
    ],
  };

  const preview = previewScoreSettingsSequence(
    saved,
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.deepEqual(preview.saved.settings, savedBefore);
  assert.deepEqual(preview.draft.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(saved, savedBefore);
  assert.deepEqual(preview.saved.firstReached, {
    warning: 1,
    slowDown: 2,
    strongWarning: 2,
  });
  assert.deepEqual(preview.draft.firstReached, {
    warning: 2,
    slowDown: null,
    strongWarning: null,
  });
  assert.deepEqual(preview.confirmationRanges, [
    {
      firstStep: 1,
      lastStep: 1,
      saved: "not-required",
      draft: "not-required",
      comparison: "neither",
    },
    {
      firstStep: 2,
      lastStep: 2,
      saved: "required",
      draft: "not-required",
      comparison: "saved-only",
    },
  ]);
});

test("shows same first warning with different later confirmation ranges", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [
      Array.from({ length: 10 }, () => tool(900)),
      Array.from({ length: 10 }, () => tool(900)),
      Array.from({ length: 10 }, () => tool(900)),
    ],
  };
  const draft = {
    warning: 25,
    slowDown: 50,
    strongWarning: 80,
    multiplier: 4.5,
  };

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(preview.valid, true);
  assert.equal(
    preview.saved.firstReached.warning,
    preview.draft.firstReached.warning,
  );
  assert.deepEqual(preview.confirmationRanges, [
    {
      firstStep: 1,
      lastStep: 2,
      saved: "not-required",
      draft: "not-required",
      comparison: "neither",
    },
    {
      firstStep: 3,
      lastStep: 3,
      saved: "required",
      draft: "not-required",
      comparison: "saved-only",
    },
  ]);

  const both = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );
  assert.equal(both.confirmationRanges.at(-1)?.comparison, "both");

  const draftOnly = previewScoreSettingsSequence(
    { ...DEFAULT_SCORE_SETTINGS, strongWarning: 90 },
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );
  assert.equal(draftOnly.confirmationRanges.at(-1)?.comparison, "draft-only");
});

test("rejects invalid draft without returning or rendering stale results", () => {
  const sequence = {
    initial: { items: [], totalContext: 200_000 },
    groups: [Array.from({ length: 20 }, () => tool(900))],
  };
  const invalidDraft = {
    warning: 50,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const before = structuredClone(invalidDraft);

  const preview = previewScoreSettingsSequence(
    DEFAULT_SCORE_SETTINGS,
    invalidDraft,
    sequence,
  );

  assert.equal(preview.valid, false);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, null);
  assert.equal(preview.draft, null);
  assert.deepEqual(preview.levels, []);
  assert.deepEqual(preview.steps, []);
  assert.deepEqual(preview.problems, [
    "Draft settings: Warning limit must be lower than slow down limit.",
  ]);
  assert.deepEqual(invalidDraft, before);

  const html = renderPage({
    title: "Preview",
    body: [
      scoreSettingsSequencePreviewSection(
        DEFAULT_SCORE_SETTINGS,
        invalidDraft,
        sequence,
      ),
    ],
    announcement: null,
  });
  assert.match(
    html,
    /Draft settings: Warning limit must be lower than slow down limit\./,
  );
  assert.doesNotMatch(html, /<table|<form|<button|type="submit"/);
});

test("renders read-only comparison table with already reached, never reached and unknown states", () => {
  const sequence = {
    initial: { items: [tool(9_780)], totalContext: 100_000 },
    groups: [[tool(16)], Array.from({ length: 100 }, () => tool(900))],
  };
  const html = renderPage({
    title: "Preview",
    body: [
      scoreSettingsSequencePreviewSection(
        DEFAULT_SCORE_SETTINGS,
        { warning: 25, slowDown: 25.5, strongWarning: 26, multiplier: 5 },
        sequence,
      ),
    ],
    announcement: null,
  });

  assert.match(html, /Preview warning points for proposed settings/);
  assert.match(html, /Starting state/);
  assert.match(html, /Proposed steps/);
  assert.match(html, /Group 1/);
  assert.match(html, /neither/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);

  const unknownHtml = renderPage({
    title: "Preview",
    body: [
      scoreSettingsSequencePreviewSection(
        DEFAULT_SCORE_SETTINGS,
        DEFAULT_SCORE_SETTINGS,
        { initial: { items: [] }, groups: [[tool(900)]] },
      ),
    ],
    announcement: null,
  });
  assert.match(unknownHtml, /unavailable/);
});
