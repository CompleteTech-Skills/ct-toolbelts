import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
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

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";

const NOTE_ITEM_ONLY = "Estimate: item sizes are estimated.";
const NOTE_USER_SETTING = "Estimate: context size uses your setting.";
const NOTE_TOTAL_WINDOW =
  "Estimate: free space is estimated from the reported window.";
const NOTE_UNKNOWN_CONTEXT = "Estimate: context capacity is unknown.";
const NOTE_LEGACY_CONTEXT =
  "Estimate: the agent did not report its context size.";
const NOTE_ITEM_AND_SETTING =
  "Estimate: item sizes are estimated and context size uses your setting.";
const NOTE_ITEM_AND_TOTAL_WINDOW =
  "Estimate: item sizes are estimated and free space is estimated from the reported window.";

const ALL_ESTIMATE_PHRASES = [
  "Estimate:",
  "item sizes are estimated",
  "context size uses your setting",
  "free space is estimated from the reported window",
  "context capacity is unknown",
  "the agent did not report its context size",
];

const SAMPLE_LOADED = [
  { id: "skill-alpha", kind: "skill", name: "alpha-check", tokens: 2400 },
  { id: "tool-beta", kind: "tool", name: "beta-lint", tokens: 1200 },
];

const SAMPLE_STAYING = [
  { id: "skill-gamma", kind: "skill", name: "gamma-notes", tokens: 800 },
];

function boundaryScore(rawTarget, useFreeSpace = false) {
  // With multiplier 5, capacity 100_000, and 1 loaded item:
  // rawScore = (1 + 5 * (tokens / 100_000) * 100) / 2 = 0.5 + tokens / 400
  const tokens = Math.round(400 * (rawTarget - 0.5));
  const input = {
    items: [
      {
        kind: "skill",
        tokens,
        loaded: true,
        inContext: true,
        resident: useFreeSpace,
      },
    ],
  };
  if (useFreeSpace) {
    input.freeContext = 100_000 - tokens;
  } else {
    input.totalContext = 100_000;
  }
  const score = calculateLoadScore(input);
  assert.ok(
    Math.abs(score.rawScore - rawTarget) < 1e-9,
    `expected rawScore near ${rawTarget}, got ${score.rawScore}`,
  );
  return score;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function visibleText(node) {
  if (typeof node === "string") return node;
  return node.children.map(visibleText).join("");
}

function renderWarningSnapshot(warning, notice = scoreWarningText(warning)) {
  const view = loadedItemsView(
    {
      loaded: SAMPLE_LOADED,
      staying: SAMPLE_STAYING,
      warning,
    },
    notice,
  );
  const warningSection = view.body[0];
  const warningText = visibleText(warningSection);
  const warningHtml = renderNodes([warningSection]);
  const update = renderUpdate(view);
  const pageHtml = renderPage(view);
  return { view, warningText, warningHtml, update, pageHtml };
}

function assertWarningRendered({
  warning,
  expected,
  expectedNote,
  forbiddenPhrases,
}) {
  assert.equal(warning.score, expected.score);
  assert.equal(warning.level, expected.level);
  assert.equal(warning.label, expected.label);
  assert.equal(warning.symbol, expected.symbol);
  assert.equal(warning.message, expected.message);
  assert.equal(warning.note, expectedNote);
  assert.equal(warning.confirm, expected.confirm);

  const expectedText = [
    expected.score,
    expected.label,
    expected.message,
    expectedNote,
  ]
    .filter((part) => part !== null)
    .join(" ");
  const actualText = scoreWarningText(warning);
  assert.equal(actualText, expectedText);

  const rendered = renderWarningSnapshot(warning, actualText);
  assert.equal(rendered.view.title, "Loaded items");
  assert.equal(rendered.view.announcement, expectedText);

  const expectedHeader = `${expected.symbol} ${expected.label} ${expected.score}`;
  assert.ok(
    rendered.warningText.includes(expectedHeader),
    `expected warning header "${expectedHeader}" in "${rendered.warningText}"`,
  );
  assert.ok(
    rendered.warningHtml.includes(
      `<strong>${escapeHtml(expected.symbol)} ${expected.label}</strong> ${expected.score}`,
    ),
    `expected strong symbol/label in warning HTML: ${rendered.warningHtml}`,
  );
  if (expected.message !== null) {
    assert.ok(
      rendered.warningText.includes(expected.message),
      `expected message "${expected.message}" in "${rendered.warningText}"`,
    );
  } else {
    assert.ok(!rendered.warningText.includes(WARNING_MESSAGE));
    assert.ok(!rendered.warningText.includes(SLOW_DOWN_MESSAGE));
  }

  if (expectedNote !== null) {
    assert.ok(
      rendered.warningText.includes(expectedNote),
      `expected note "${expectedNote}" in "${rendered.warningText}"`,
    );
    assert.ok(
      rendered.update.main.includes(expectedNote),
      "expected current note in rendered update main HTML",
    );
    assert.ok(
      rendered.pageHtml.includes(expectedNote),
      "expected current note in rendered page HTML",
    );
  }

  for (const phrase of forbiddenPhrases) {
    assert.ok(
      !actualText.includes(phrase),
      `did not expect stale phrase "${phrase}" in scoreWarningText "${actualText}"`,
    );
    assert.ok(
      !rendered.warningText.includes(phrase),
      `did not expect stale phrase "${phrase}" in warning section "${rendered.warningText}"`,
    );
    assert.ok(
      !rendered.update.main.includes(phrase),
      `did not expect stale phrase "${phrase}" in rendered main HTML`,
    );
    assert.ok(
      !rendered.view.announcement.includes(phrase),
      `did not expect stale phrase "${phrase}" in announcement "${rendered.view.announcement}"`,
    );
  }

  const shouldMayLoadWithoutClick = expected.confirm === "none";
  const shouldMayLoadWithClick = expected.confirm !== "waiting";
  assert.equal(mayLoad(warning, false), shouldMayLoadWithoutClick);
  assert.equal(mayLoad(warning, true), shouldMayLoadWithClick);
}

const BOUNDARIES = [
  {
    name: "25 Warning",
    target: 25,
    below: 24.94,
    belowDisplay: "24.9",
    belowLevel: "good",
    expected: {
      score: "25",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: WARNING_MESSAGE,
      confirm: "none",
    },
  },
  {
    name: "50 Slow down",
    target: 50,
    below: 49.94,
    belowDisplay: "49.9",
    belowLevel: "warning",
    expected: {
      score: "50",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
      message: SLOW_DOWN_MESSAGE,
      confirm: "none",
    },
  },
  {
    name: "75 Strong warning",
    target: 75,
    below: 74.94,
    belowDisplay: "74.9",
    belowLevel: "slow-down",
    expected: {
      score: "75",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_MESSAGE,
      confirm: "click",
    },
  },
];

test("evidence switches at 25, 50, and 75 boundaries keep score, symbol, message, and confirmation", async (t) => {
  for (const boundary of BOUNDARIES) {
    await t.test(boundary.name, async (st) => {
      const belowControl = boundaryScore(boundary.below, true);
      assert.equal(belowControl.display, boundary.belowDisplay);
      assert.equal(belowControl.level, boundary.belowLevel);

      const sequence = [
        {
          label: "estimated item sizes only",
          score: boundaryScore(boundary.target - 0.05, true),
          options: {
            estimate: true,
            personPresent: true,
            usageBasis: "estimated",
            contextBasis: "free-space",
            usageEstimate: true,
            contextEstimate: false,
          },
          expectedNote: NOTE_ITEM_ONLY,
          forbiddenPhrases: [
            "context size uses your setting",
            "free space is estimated from the reported window",
            "context capacity is unknown",
            "the agent did not report its context size",
          ],
        },
        {
          label: "estimated context only",
          score: boundaryScore(boundary.target + 0.04, false),
          options: {
            estimate: true,
            personPresent: true,
            usageBasis: "reported",
            contextBasis: "user-setting",
            usageEstimate: false,
            contextEstimate: true,
          },
          expectedNote: NOTE_USER_SETTING,
          forbiddenPhrases: [
            "item sizes are estimated",
            "free space is estimated from the reported window",
            "context capacity is unknown",
            "the agent did not report its context size",
          ],
        },
        {
          label: "both estimates",
          score: boundaryScore(boundary.target - 0.01, false),
          options: {
            estimate: true,
            personPresent: true,
            usageBasis: "estimated",
            contextBasis: "user-setting",
            usageEstimate: true,
            contextEstimate: true,
          },
          expectedNote: NOTE_ITEM_AND_SETTING,
          forbiddenPhrases: [
            "free space is estimated from the reported window",
            "context capacity is unknown",
            "the agent did not report its context size",
          ],
        },
        {
          label: "fully reported measurement",
          score: boundaryScore(boundary.target, true),
          options: {
            estimate: false,
            personPresent: true,
            usageBasis: "reported",
            contextBasis: "free-space",
            usageEstimate: false,
            contextEstimate: false,
          },
          expectedNote: null,
          forbiddenPhrases: ALL_ESTIMATE_PHRASES,
        },
      ];

      for (const step of sequence) {
        await st.test(step.label, () => {
          const warning = describeScore(step.score, step.options);
          assertWarningRendered({
            warning,
            expected: boundary.expected,
            expectedNote: step.expectedNote,
            forbiddenPhrases: step.forbiddenPhrases,
          });
        });
      }
    });
  }
});

test("switching context estimate basis variants at 50 clears prior wording", () => {
  const expected = {
    score: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    confirm: "none",
  };
  const steps = [
    {
      score: boundaryScore(49.95, false),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "estimated",
        contextBasis: "total-window",
        usageEstimate: true,
        contextEstimate: true,
      },
      expectedNote: NOTE_ITEM_AND_TOTAL_WINDOW,
      forbiddenPhrases: [
        "context size uses your setting",
        "context capacity is unknown",
        "the agent did not report its context size",
      ],
    },
    {
      score: boundaryScore(49.99, false),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "total-window",
        usageEstimate: false,
        contextEstimate: true,
      },
      expectedNote: NOTE_TOTAL_WINDOW,
      forbiddenPhrases: [
        "item sizes are estimated",
        "context size uses your setting",
        "context capacity is unknown",
        "the agent did not report its context size",
      ],
    },
    {
      score: boundaryScore(50.04, false),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "unknown",
        usageEstimate: false,
        contextEstimate: true,
      },
      expectedNote: NOTE_UNKNOWN_CONTEXT,
      forbiddenPhrases: [
        "item sizes are estimated",
        "free space is estimated from the reported window",
        "context size uses your setting",
        "the agent did not report its context size",
      ],
    },
    {
      score: boundaryScore(50.0, false),
      options: {
        estimate: true,
        personPresent: true,
      },
      expectedNote: NOTE_LEGACY_CONTEXT,
      forbiddenPhrases: [
        "item sizes are estimated",
        "free space is estimated from the reported window",
        "context size uses your setting",
        "context capacity is unknown",
      ],
    },
    {
      score: boundaryScore(50.0, true),
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedNote: null,
      forbiddenPhrases: ALL_ESTIMATE_PHRASES,
    },
  ];

  for (const step of steps) {
    const warning = describeScore(step.score, step.options);
    assertWarningRendered({
      warning,
      expected,
      expectedNote: step.expectedNote,
      forbiddenPhrases: step.forbiddenPhrases,
    });
  }
});

test("strong warning at 75 switches evidence and presence independently and returns to reported values", async (t) => {
  const baseExpected = {
    score: "75",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
  };

  const steps = [
    {
      name: "both estimates while person is present",
      score: boundaryScore(74.95, false),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "estimated",
        contextBasis: "user-setting",
        usageEstimate: true,
        contextEstimate: true,
      },
      confirm: "click",
      expectedNote: NOTE_ITEM_AND_SETTING,
      forbiddenPhrases: [
        "free space is estimated from the reported window",
        "the agent did not report its context size",
      ],
    },
    {
      name: "both estimates after person leaves",
      score: boundaryScore(74.95, false),
      options: {
        estimate: true,
        personPresent: false,
        usageBasis: "estimated",
        contextBasis: "user-setting",
        usageEstimate: true,
        contextEstimate: true,
      },
      confirm: "waiting",
      expectedNote: NOTE_ITEM_AND_SETTING,
      forbiddenPhrases: [
        "free space is estimated from the reported window",
        "the agent did not report its context size",
      ],
    },
    {
      name: "item sizes only while still waiting for person",
      score: boundaryScore(74.99, true),
      options: {
        estimate: true,
        personPresent: false,
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
      },
      confirm: "waiting",
      expectedNote: NOTE_ITEM_ONLY,
      forbiddenPhrases: [
        "context size uses your setting",
        "free space is estimated from the reported window",
        "the agent did not report its context size",
      ],
    },
    {
      name: "item sizes only when person returns",
      score: boundaryScore(74.99, true),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
      },
      confirm: "click",
      expectedNote: NOTE_ITEM_ONLY,
      forbiddenPhrases: [
        "context size uses your setting",
        "free space is estimated from the reported window",
        "the agent did not report its context size",
      ],
    },
    {
      name: "estimated total window only while person is present",
      score: boundaryScore(75.04, false),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "total-window",
        usageEstimate: false,
        contextEstimate: true,
      },
      confirm: "click",
      expectedNote: NOTE_TOTAL_WINDOW,
      forbiddenPhrases: [
        "item sizes are estimated",
        "context size uses your setting",
        "the agent did not report its context size",
      ],
    },
    {
      name: "reported measurement while person is absent",
      score: boundaryScore(75.0, true),
      options: {
        estimate: false,
        personPresent: false,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      confirm: "waiting",
      expectedNote: null,
      forbiddenPhrases: ALL_ESTIMATE_PHRASES,
    },
    {
      name: "reported measurement after person returns",
      score: boundaryScore(75.0, true),
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      confirm: "click",
      expectedNote: null,
      forbiddenPhrases: ALL_ESTIMATE_PHRASES,
    },
    {
      name: "re-introduced user setting estimate while person is absent",
      score: boundaryScore(75.04, false),
      options: {
        estimate: true,
        personPresent: false,
        usageBasis: "reported",
        contextBasis: "user-setting",
        usageEstimate: false,
        contextEstimate: true,
      },
      confirm: "waiting",
      expectedNote: NOTE_USER_SETTING,
      forbiddenPhrases: [
        "item sizes are estimated",
        "free space is estimated from the reported window",
        "the agent did not report its context size",
      ],
    },
    {
      name: "return to fully reported values while person is present",
      score: boundaryScore(75.0, true),
      options: {
        estimate: false,
        personPresent: true,
        usageBasis: "reported",
        contextBasis: "free-space",
        usageEstimate: false,
        contextEstimate: false,
      },
      confirm: "click",
      expectedNote: null,
      forbiddenPhrases: ALL_ESTIMATE_PHRASES,
    },
  ];

  for (const step of steps) {
    await t.test(step.name, () => {
      const warning = describeScore(step.score, step.options);
      assertWarningRendered({
        warning,
        expected: { ...baseExpected, confirm: step.confirm },
        expectedNote: step.expectedNote,
        forbiddenPhrases: step.forbiddenPhrases,
      });
    });
  }
});
