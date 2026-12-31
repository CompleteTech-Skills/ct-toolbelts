import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { announceScoreChange } from "../packages/picker/src/accessibility.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const NEUTRAL_ESTIMATE_NOTE = "Estimate: some score inputs are estimated.";
const UNKNOWN_CAPACITY_NOTE =
  "The context size is not known, so there is no score.";
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const scoreAt = (target) =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (target * 2 - 1) / 12.4,
  });

const unknownScore = () =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 500, loaded: true }],
  });

function collectText(node) {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map(collectText).filter(Boolean).join(" ");
  }
  if (node === null || node === undefined || typeof node !== "object") {
    return "";
  }
  const children = Array.isArray(node.children) ? node.children : [];
  return children.map(collectText).filter(Boolean).join(" ");
}

function renderBeltView(warning) {
  return beltView({
    requestId: "req-1",
    name: "Sample belt",
    items: [
      {
        id: "tool-1",
        kind: "tool",
        name: "check",
        provider: "local",
        trust: "trusted",
        tokens: 500,
      },
    ],
    warning,
  });
}

test("partial estimate options without a specific cause keep a neutral estimate note for known scores", async (t) => {
  const score = scoreAt(49.96);
  const cases = [
    {
      name: "reported usage with free-space context basis",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "free-space",
      },
    },
    {
      name: "reported usage with reported total-window context basis",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "total-window",
      },
    },
    {
      name: "reported usage with explicit false contextEstimate",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextEstimate: false,
      },
    },
    {
      name: "explicit false usageEstimate and contextEstimate",
      options: {
        estimate: true,
        usageEstimate: false,
        contextEstimate: false,
      },
    },
    {
      name: "free-space context basis only",
      options: {
        estimate: true,
        contextBasis: "free-space",
      },
    },
    {
      name: "total-window context basis only",
      options: {
        estimate: true,
        contextBasis: "total-window",
      },
    },
    {
      name: "user-setting context basis explicitly marked not estimated",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "user-setting",
        contextEstimate: false,
      },
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const warning = describeScore(score, {
        ...scenario.options,
        personPresent: true,
      });
      assert.equal(warning.note, NEUTRAL_ESTIMATE_NOTE);
      assert.equal(
        scoreWarningText(warning),
        `50 Slow down ${SLOW_DOWN_MESSAGE} ${NEUTRAL_ESTIMATE_NOTE}`,
      );
      const view = renderBeltView(warning);
      assert.equal(view.announcement, scoreWarningText(warning));
      assert.ok(collectText(view.body).includes(NEUTRAL_ESTIMATE_NOTE));
      assert.equal(
        announceScoreChange(null, warning),
        `Load score ${scoreWarningText(warning)}`,
      );
      assert.equal(announceScoreChange(warning, warning), null);
    });
  }
});

test("unknown scores keep the estimate visible with neutral or specific attribution", async (t) => {
  const score = unknownScore();
  const cases = [
    {
      name: "neutral fallback when reported usage and explicit false contextEstimate",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextEstimate: false,
      },
      expectedNote: `${UNKNOWN_CAPACITY_NOTE} ${NEUTRAL_ESTIMATE_NOTE}`,
    },
    {
      name: "neutral fallback when both detailed flags are false",
      options: {
        estimate: true,
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedNote: `${UNKNOWN_CAPACITY_NOTE} ${NEUTRAL_ESTIMATE_NOTE}`,
    },
    {
      name: "reported usage only still keeps an estimate note",
      options: {
        estimate: true,
        usageBasis: "reported",
      },
      expectedNote: `${UNKNOWN_CAPACITY_NOTE} Estimate: the agent did not report its context size.`,
    },
    {
      name: "specific item and unknown context attribution preserved",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "unknown",
      },
      expectedNote: `${UNKNOWN_CAPACITY_NOTE} Estimate: item sizes are estimated and context capacity is unknown.`,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const warning = describeScore(score, {
        ...scenario.options,
        personPresent: true,
      });
      assert.equal(warning.score, "unknown");
      assert.equal(warning.level, null);
      assert.equal(warning.label, "Unknown");
      assert.equal(warning.symbol, "?");
      assert.equal(warning.confirm, "none");
      assert.equal(mayLoad(warning, false), true);
      assert.equal(warning.note, scenario.expectedNote);
      const view = renderBeltView(warning);
      assert.equal(view.announcement, scoreWarningText(warning));
      assert.ok(collectText(view.body).includes(scenario.expectedNote));
      assert.equal(
        announceScoreChange(null, warning),
        `Load score ${scoreWarningText(warning)}`,
      );
    });
  }
});

test("specific explanations remain intact for item, manual setting, and total-window evidence", async (t) => {
  const score = scoreAt(24.96);
  const cases = [
    {
      name: "estimated item sizes with reported free-space context",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "free-space",
      },
      note: "Estimate: item sizes are estimated.",
    },
    {
      name: "manual user setting only",
      options: {
        estimate: true,
        contextBasis: "user-setting",
      },
      note: "Estimate: context size uses your setting.",
    },
    {
      name: "estimated item sizes with manual user setting",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "user-setting",
      },
      note: "Estimate: item sizes are estimated and context size uses your setting.",
    },
    {
      name: "reported total window with estimated free space",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "total-window",
        contextEstimate: true,
      },
      note: "Estimate: free space is estimated from the reported window.",
    },
    {
      name: "estimated item sizes with reported total window",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "total-window",
        contextEstimate: true,
      },
      note: "Estimate: item sizes are estimated and free space is estimated from the reported window.",
    },
    {
      name: "reported usage only still preserves an estimate note",
      options: {
        estimate: true,
        usageBasis: "reported",
      },
      note: "Estimate: the agent did not report its context size.",
    },
    {
      name: "legacy aggregate estimate flag without breakdown",
      options: {
        estimate: true,
      },
      note: "Estimate: the agent did not report its context size.",
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const warning = describeScore(score, {
        ...scenario.options,
        personPresent: true,
      });
      assert.equal(warning.note, scenario.note);
      const view = renderBeltView(warning);
      assert.equal(view.announcement, scoreWarningText(warning));
      assert.ok(collectText(view.body).includes(scenario.note));
    });
  }
});

test("fully measured inputs omit the estimate note and stay silent when unchanged", async (t) => {
  const score = scoreAt(24.94);
  for (const contextBasis of ["free-space", "total-window"]) {
    await t.test(contextBasis, () => {
      const warning = describeScore(score, {
        estimate: false,
        usageBasis: "reported",
        contextBasis,
        usageEstimate: false,
        contextEstimate: false,
        personPresent: true,
      });
      assert.equal(warning.note, null);
      assert.equal(scoreWarningText(warning), "24.9 Good");
      const view = renderBeltView(warning);
      assert.equal(view.announcement, "24.9 Good");
      assert.equal(collectText(view.body).includes("Estimate:"), false);
      assert.equal(announceScoreChange(warning, warning), null);
    });
  }
});

test("rounding, thresholds, confirmation, and announcements stay unchanged with fallback estimates", () => {
  const partialOptions = {
    estimate: true,
    usageBasis: "reported",
    contextBasis: "total-window",
  };

  for (const [value, display, level] of [
    [24.94, "24.9", "good"],
    [24.96, "25", "warning"],
    [49.94, "49.9", "warning"],
    [49.96, "50", "slow-down"],
    [74.94, "74.9", "slow-down"],
    [74.96, "75", "strong-warning"],
  ]) {
    const warning = describeScore(scoreAt(value), {
      ...partialOptions,
      personPresent: true,
    });
    assert.equal(warning.score, display);
    assert.equal(warning.level, level);
    assert.equal(warning.note, NEUTRAL_ESTIMATE_NOTE);
    const view = renderBeltView(warning);
    assert.equal(view.announcement, scoreWarningText(warning));
    assert.equal(mayLoad(warning, false), level !== "strong-warning");
  }

  const strongPresent = describeScore(scoreAt(74.96), {
    ...partialOptions,
    personPresent: true,
  });
  assert.equal(strongPresent.confirm, "click");
  assert.equal(mayLoad(strongPresent, false), false);
  assert.equal(mayLoad(strongPresent, true), true);

  const strongAbsent = describeScore(scoreAt(74.96), {
    ...partialOptions,
    personPresent: false,
  });
  assert.equal(strongAbsent.confirm, "waiting");
  assert.equal(mayLoad(strongAbsent, false), false);
  assert.equal(mayLoad(strongAbsent, true), false);

  const measuredStrong = describeScore(scoreAt(74.96), {
    estimate: false,
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    personPresent: true,
  });
  assert.equal(
    announceScoreChange(measuredStrong, strongPresent),
    `Load score ${scoreWarningText(strongPresent)}`,
  );
});
