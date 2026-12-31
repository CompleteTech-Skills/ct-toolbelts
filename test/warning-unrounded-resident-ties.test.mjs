import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const capacity = 10_000;
const originalResidentTokens = 900;
const cases = [
  { boundary: 25, tokens: 977, display: "24.9", level: "good" },
  { boundary: 25, tokens: 978, display: "25", level: "warning", tie: true },
  { boundary: 25, tokens: 980, display: "25", level: "warning" },
  { boundary: 25, tokens: 982, display: "25.1", level: "warning" },
  { boundary: 50, tokens: 1_977, display: "49.9", level: "warning" },
  {
    boundary: 50,
    tokens: 1_978,
    display: "50",
    level: "slow-down",
    tie: true,
  },
  { boundary: 50, tokens: 1_980, display: "50", level: "slow-down" },
  { boundary: 50, tokens: 1_982, display: "50.1", level: "slow-down" },
  { boundary: 75, tokens: 2_977, display: "74.9", level: "slow-down" },
  {
    boundary: 75,
    tokens: 2_978,
    display: "75",
    level: "strong-warning",
    tie: true,
  },
  { boundary: 75, tokens: 2_980, display: "75", level: "strong-warning" },
  {
    boundary: 75,
    tokens: 2_982,
    display: "75.1",
    level: "strong-warning",
  },
];

function expandedResidentScore(tokens) {
  const initial = startUsageContext({
    report: { totalWindow: capacity, freeSpace: null },
    userSetting: null,
  });
  const resident = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: originalResidentTokens,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: {
        totalWindow: capacity,
        freeSpace: capacity - originalResidentTokens,
      },
      userSetting: null,
    },
  );
  const expanded = applyUsageContext(
    resident,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: {
        totalWindow: capacity,
        freeSpace: capacity - originalResidentTokens,
      },
      userSetting: null,
    },
  );
  const report = getScoreInput(expanded);
  return { report, score: calculateLoadScore(report.input) };
}

test("resident expansions use unrounded percentages for displayed warning boundaries", async (t) => {
  for (const example of cases) {
    await t.test(
      `${example.tokens} added tokens display ${example.display} around ${example.boundary}`,
      () => {
        const { report, score } = expandedResidentScore(example.tokens);
        const expectedRawScore =
          (1 + 5 * ((example.tokens / capacity) * 100)) / 2;
        const warning = describeScore(score, {
          estimate: report.estimate,
          usageBasis: report.usageBasis,
          contextBasis: report.contextBasis,
          usageEstimate: report.usageEstimate,
          contextEstimate: report.contextEstimate,
          personPresent: true,
        });
        const expectedLabel = {
          good: "Good",
          warning: "Warning",
          "slow-down": "Slow down",
          "strong-warning": "Strong warning",
        }[example.level];
        const expectedSymbol = {
          good: "+",
          warning: "!",
          "slow-down": ">",
          "strong-warning": "!!",
        }[example.level];
        const expectedMessage =
          example.level === "warning"
            ? "Results may suffer with this much loaded."
            : example.level === "slow-down" ||
                example.level === "strong-warning"
              ? "Hey bro, slow down. This may not perform as well as you think."
              : null;
        const expectedConfirm =
          example.level === "strong-warning" ? "click" : "none";

        assert.equal(
          report.input.freeContext,
          capacity - originalResidentTokens,
        );
        assert.deepEqual(report.input.items, [
          {
            kind: "skill",
            tokens: example.tokens,
            loaded: true,
            resident: true,
            residentTokens: originalResidentTokens,
          },
        ]);
        assert.equal(score.contextCapacity, capacity);
        assert.equal(score.tokensUsed, example.tokens);
        assert.equal(score.percentUsed, (example.tokens / capacity) * 100);
        assert.equal(score.rawScore, expectedRawScore);
        assert.equal(score.display, example.display);
        assert.equal(score.level, example.level);
        if (example.tie) {
          assert.equal(score.rawScore, example.boundary - 0.05);
        }
        assert.equal(warning.score, example.display);
        assert.equal(warning.level, example.level);
        assert.equal(warning.label, expectedLabel);
        assert.equal(warning.symbol, expectedSymbol);
        assert.equal(warning.message, expectedMessage);
        assert.equal(warning.confirm, expectedConfirm);
        assert.equal(
          scoreWarningText(warning),
          [example.display, expectedLabel, expectedMessage]
            .filter(Boolean)
            .join(" "),
        );

        const view = beltView({
          requestId: "resident-expansion",
          name: "Guide belt",
          items: [
            {
              id: "guide",
              kind: "skill",
              name: "Guide",
              provider: "Example",
              trust: "approved",
              tokens: example.tokens,
            },
          ],
          warning,
        });
        const html = renderNodes(view.body);
        assert.ok(
          html.includes(
            `${expectedSymbol === ">" ? "&gt;" : expectedSymbol} ${expectedLabel}: ${example.display}`,
          ),
        );
        if (expectedMessage === null)
          assert.equal(
            view.announcement,
            example.display + " " + expectedLabel,
          );
        else assert.ok(html.includes(expectedMessage));
        assert.equal(
          view.announcement,
          [example.display, expectedLabel, expectedMessage]
            .filter(Boolean)
            .join(" "),
        );
        assert.equal(html.includes("Waiting for a person"), false);
        assert.equal(html.includes("Load anyway"), expectedConfirm === "click");
      },
    );
  }

  const unattended = expandedResidentScore(2_978);
  const waitingWarning = describeScore(unattended.score, {
    estimate: unattended.report.estimate,
    usageBasis: unattended.report.usageBasis,
    contextBasis: unattended.report.contextBasis,
    usageEstimate: unattended.report.usageEstimate,
    contextEstimate: unattended.report.contextEstimate,
    personPresent: false,
  });
  const waitingView = beltView({
    requestId: "resident-expansion-waiting",
    name: "Guide belt",
    items: [],
    warning: waitingWarning,
  });
  const waitingHtml = renderNodes(waitingView.body);
  assert.equal(waitingWarning.confirm, "waiting");
  assert.ok(waitingHtml.includes("Waiting for a person"));
  assert.equal(waitingHtml.includes("Load anyway"), false);
});
