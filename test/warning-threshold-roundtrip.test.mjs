import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  accessibilityProblems,
  announceScoreChange,
} from "../packages/picker/src/accessibility.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const TOTAL_CONTEXT = 100_000;
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const ESTIMATED_USAGE_NOTE =
  "Estimate: item sizes are estimated and free space is estimated from the reported window.";

const MEASURED_WINDOW = {
  phase: "start",
  report: { totalWindow: TOTAL_CONTEXT, freeSpace: null },
  userSetting: null,
};

// With 1 item, multiplier 5, and totalContext 100_000:
// rawScore = (1 + 5 * (tokens / 100_000) * 100) / 2 = 0.5 + tokens / 400
// Stepping by 4 tokens changes rawScore by exactly 0.01.
const BOUNDARY_STEPS = [
  {
    tokens: 9_776,
    rawScore: 24.94,
    display: "24.9",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
    confirmWhenPresent: "none",
  },
  {
    tokens: 9_780,
    rawScore: 24.95,
    display: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 9_784,
    rawScore: 24.96,
    display: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 19_776,
    rawScore: 49.94,
    display: "49.9",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 19_780,
    rawScore: 49.95,
    display: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 19_784,
    rawScore: 49.96,
    display: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 29_776,
    rawScore: 74.94,
    display: "74.9",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    confirmWhenPresent: "none",
  },
  {
    tokens: 29_780,
    rawScore: 74.95,
    display: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    confirmWhenPresent: "click",
  },
  {
    tokens: 29_784,
    rawScore: 74.96,
    display: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    confirmWhenPresent: "click",
  },
];

const ROUNDTRIP_STEPS = [
  ...BOUNDARY_STEPS,
  ...[...BOUNDARY_STEPS].reverse().slice(1),
];

function plainText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function makeBeltProjection(tokens, warning) {
  return {
    requestId: `projection-${tokens}`,
    name: "Synthetic warning projection",
    description: "Projection only; no load is initiated.",
    items: [
      {
        id: "skill-synthetic",
        kind: "skill",
        name: "Synthetic guide",
        description: "Self-contained fixture item.",
        provider: "Synthetic",
        trust: "verified",
        tokens,
      },
    ],
    warning,
  };
}

function assertStepView(step, score, warning, previousWarning, expectedNote) {
  assert.ok(
    Math.abs(score.rawScore - step.rawScore) < 1e-12,
    `expected rawScore ${step.rawScore}, got ${score.rawScore}`,
  );
  assert.equal(score.contextCapacity, TOTAL_CONTEXT);
  assert.equal(score.display, step.display);
  assert.doesNotMatch(score.display, /\.0$/);
  assert.equal(score.level, step.level);

  assert.equal(warning.score, step.display);
  assert.equal(warning.level, step.level);
  assert.equal(warning.label, step.label);
  assert.equal(warning.symbol, step.symbol);
  assert.equal(warning.message, step.message);
  assert.equal(warning.note, expectedNote);
  assert.equal(warning.confirm, step.confirmWhenPresent);

  const expectedText = scoreWarningText(warning);
  const expectedAnnouncement =
    previousWarning !== null &&
    scoreWarningText(previousWarning) === expectedText
      ? null
      : `Load score ${expectedText}`;
  const announcement = announceScoreChange(previousWarning, warning);
  assert.equal(announcement, expectedAnnouncement);

  const loadedView = loadedItemsView(
    {
      loaded: [
        {
          id: "skill-synthetic",
          kind: "skill",
          name: "Synthetic guide",
          tokens: step.tokens,
        },
      ],
      staying: [],
      warning,
    },
    announcement ?? undefined,
  );
  assert.deepEqual(accessibilityProblems(loadedView), []);

  const loadedText = plainText(renderNodes(loadedView.body));
  assert.ok(
    loadedText.includes(`${step.symbol} ${step.label} ${step.display}`),
    `expected "${step.symbol} ${step.label} ${step.display}" in "${loadedText}"`,
  );
  if (step.message === null) {
    assert.ok(!loadedText.includes(WARNING_MESSAGE));
    assert.ok(!loadedText.includes(SLOW_DOWN_MESSAGE));
  } else {
    assert.ok(loadedText.includes(step.message));
  }
  if (expectedNote !== null) {
    assert.ok(loadedText.includes(expectedNote));
  }

  const loadedPage = renderPage(loadedView);
  const loadedUpdate = renderUpdate(loadedView);
  assert.equal(loadedView.announcement, expectedAnnouncement);
  assert.equal(loadedUpdate.announcement, expectedAnnouncement);
  const expectedLiveText =
    expectedAnnouncement === null ? "" : escapeHtml(expectedAnnouncement);
  assert.ok(
    loadedPage.includes(
      `<div id="announcement" aria-live="polite" aria-atomic="true">${expectedLiveText}</div>`,
    ),
  );
}

function assertPresenceControls(
  tokens,
  presentWarning,
  absentWarning,
  belowWarning,
) {
  assert.equal(presentWarning.confirm, "click");
  assert.equal(absentWarning.confirm, "waiting");
  assert.equal(mayLoad(presentWarning, false), false);
  assert.equal(mayLoad(absentWarning, true), false);

  const presentView = beltView(makeBeltProjection(tokens, presentWarning));
  const presentHtml = renderNodes(presentView.body);
  const presentText = plainText(presentHtml);
  assert.match(presentHtml, /name="confirmed"/);
  assert.match(presentText, /Load anyway/);
  assert.doesNotMatch(presentText, /Waiting for a person/);
  assert.equal(presentView.announcement, scoreWarningText(presentWarning));

  const absentView = beltView(makeBeltProjection(tokens, absentWarning));
  const absentHtml = renderNodes(absentView.body);
  const absentText = plainText(absentHtml);
  assert.doesNotMatch(absentHtml, /name="confirmed"/);
  assert.doesNotMatch(absentHtml, /value="load-items"/);
  assert.match(absentText, /Waiting for a person/);
  assert.equal(absentView.announcement, scoreWarningText(absentWarning));
  assert.equal(announceScoreChange(presentWarning, absentWarning), null);

  // Shrinking below the highest threshold clears waiting text even while unattended.
  assert.equal(belowWarning.confirm, "none");
  const clearedView = beltView(makeBeltProjection(29_776, belowWarning));
  const clearedText = plainText(renderNodes(clearedView.body));
  assert.doesNotMatch(clearedText, /Waiting for a person/);
  assert.match(clearedText, /> Slow down: 74\.9/);
  assert.ok(clearedText.includes(SLOW_DOWN_MESSAGE));
  assert.equal(clearedView.announcement, scoreWarningText(belowWarning));
}

test("reported-usage roundtrip crosses every rounded warning boundary in both directions", () => {
  let previousWarning = null;
  let seenHighest = false;

  for (const step of ROUNDTRIP_STEPS) {
    const score = calculateLoadScore({
      items: [{ kind: "skill", tokens: step.tokens, loaded: true }],
      totalContext: TOTAL_CONTEXT,
    });
    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });

    assertStepView(step, score, warning, previousWarning, null);

    if (step.level === "strong-warning" && !seenHighest) {
      seenHighest = true;
      const absentWarning = describeScore(score, {
        estimate: false,
        personPresent: false,
      });
      const belowScore = calculateLoadScore({
        items: [{ kind: "skill", tokens: 29_776, loaded: true }],
        totalContext: TOTAL_CONTEXT,
      });
      const belowWarning = describeScore(belowScore, {
        estimate: false,
        personPresent: false,
      });
      assertPresenceControls(step.tokens, warning, absentWarning, belowWarning);
    }

    previousWarning = warning;
  }

  assert.equal(seenHighest, true);
  assert.equal(ROUNDTRIP_STEPS.length, 17);
});

test("estimated-usage roundtrip crosses every rounded warning boundary with fixed capacity", () => {
  let previousWarning = null;
  let seenHighest = false;

  const scoreForTokens = (tokens, personPresent) => {
    const text = "a".repeat(tokens * 4);
    const state = applyUsageContext(
      startUsageContext(MEASURED_WINDOW),
      {
        events: [
          {
            kind: "skill",
            name: "Synthetic guide",
            event: "loaded",
            text,
          },
          {
            kind: "skill",
            name: "Synthetic guide",
            event: "instructions-read",
            text,
            textMode: "current",
          },
        ],
      },
      MEASURED_WINDOW,
    );
    const report = getScoreInput(state);
    assert.equal(report.usageBasis, "estimated");
    assert.equal(report.usageEstimate, true);
    assert.equal(report.contextEstimate, true);
    assert.equal(report.estimate, true);

    const score = calculateLoadScore(report.input);
    const warning = describeScore(score, {
      estimate: report.estimate,
      usageBasis: report.usageBasis,
      contextBasis: report.contextBasis,
      usageEstimate: report.usageEstimate,
      contextEstimate: report.contextEstimate,
      personPresent,
    });
    return { score, warning };
  };

  for (const step of ROUNDTRIP_STEPS) {
    const { score, warning } = scoreForTokens(step.tokens, true);
    assertStepView(step, score, warning, previousWarning, ESTIMATED_USAGE_NOTE);

    if (step.level === "strong-warning" && !seenHighest) {
      seenHighest = true;
      const absent = scoreForTokens(step.tokens, false);
      const below = scoreForTokens(29_776, false);
      assertPresenceControls(
        step.tokens,
        warning,
        absent.warning,
        below.warning,
      );
    }

    previousWarning = warning;
  }

  assert.equal(seenHighest, true);
});

test("all four warning levels use distinct non-colour signs and strip trailing zeros", () => {
  const levels = [
    { tokens: 9_776, display: "24.9", label: "Good", symbol: "+" },
    { tokens: 9_780, display: "25", label: "Warning", symbol: "!" },
    { tokens: 19_780, display: "50", label: "Slow down", symbol: ">" },
    { tokens: 29_780, display: "75", label: "Strong warning", symbol: "!!" },
  ];

  const labels = new Set();
  const symbols = new Set();
  for (const expected of levels) {
    const score = calculateLoadScore({
      items: [{ kind: "skill", tokens: expected.tokens, loaded: true }],
      totalContext: TOTAL_CONTEXT,
    });
    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    assert.equal(warning.score, expected.display);
    assert.doesNotMatch(warning.score, /\.0$/);
    assert.equal(warning.label, expected.label);
    assert.equal(warning.symbol, expected.symbol);
    labels.add(warning.label);
    symbols.add(warning.symbol);
  }

  assert.equal(labels.size, 4);
  assert.equal(symbols.size, 4);
});
