import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  beltView,
  rescoreBeltSelection,
} from "../packages/picker/src/belt-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createWarningChangeAnnouncementQueue } from "../packages/picker/src/warning-change-announcement-queue.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const reports = [
  {
    name: "estimated sizes with known capacity",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: false,
    note: "Estimate: item sizes are estimated.",
    absent: [],
  },
  {
    name: "known sizes with a user supplied window",
    estimate: true,
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    note: "Estimate: context size uses your setting.",
    absent: [/item sizes are estimated/],
  },
  {
    name: "both sizes and window estimated",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
    note: "Estimate: item sizes are estimated and context size uses your setting.",
    absent: [],
  },
  {
    name: "neither sizes nor capacity estimated",
    estimate: false,
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    note: null,
    absent: [
      /Estimate:/,
      /item sizes are estimated/,
      /context size uses your setting/,
    ],
  },
];

const boundaries = [
  {
    display: "25",
    raw: 24.95,
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    confirm: "none",
  },
  {
    display: "50",
    raw: 49.95,
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
    confirm: "none",
  },
  {
    display: "75",
    raw: 74.95,
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
    confirm: "click",
  },
];

function scoreAt(raw) {
  // With one item and a 100,000 token window, this gives the exact half-up tie.
  const tokens = Math.round(400 * (raw - 0.5));
  const score = calculateLoadScore({
    items: [{ kind: "skill", tokens, loaded: true, inContext: true }],
    totalContext: 100_000,
  });
  assert.equal(score.rawScore, raw);
  return score;
}

function visibleText(node) {
  if (typeof node === "string") return node;
  return node.children.map(visibleText).join("");
}

function renderWarning(warning) {
  const view = beltView({
    requestId: "offline-warning-review",
    name: "Fixture belt",
    description: "Presentation only.",
    items: [
      {
        id: "fixture-skill",
        kind: "skill",
        name: "fixture-skill",
        description: "Synthetic item.",
        provider: "Fixture",
        trust: "verified",
        tokens: 1,
      },
    ],
    warning,
  });
  const warningSection = view.body.find(
    (node) => node.attrs?.["aria-label"] === "Load score",
  );
  assert.ok(warningSection);
  return {
    view,
    visible: visibleText(warningSection),
    pageText: visibleText({ children: view.body }),
    html: renderNodes(view.body),
  };
}

test("estimate reasons exchange without stale visible or spoken warning text", async (t) => {
  for (const boundary of boundaries) {
    await t.test(`rounded ${boundary.display} boundary`, async (st) => {
      const score = scoreAt(boundary.raw);
      assert.equal(score.display, boundary.display);
      assert.equal(score.level, boundary.level);

      for (const personPresent of [true, false]) {
        for (const report of reports) {
          await st.test(
            `${report.name}, personPresent=${personPresent}`,
            () => {
              const warning = describeScore(score, {
                ...report,
                personPresent,
              });
              const expectedConfirm =
                boundary.level !== "strong-warning"
                  ? "none"
                  : personPresent
                    ? "click"
                    : "waiting";
              assert.deepEqual(
                {
                  score: warning.score,
                  level: warning.level,
                  label: warning.label,
                  symbol: warning.symbol,
                  message: warning.message,
                  note: warning.note,
                  confirm: warning.confirm,
                },
                {
                  score: boundary.display,
                  level: boundary.level,
                  label: boundary.label,
                  symbol: boundary.symbol,
                  message: boundary.message,
                  note: report.note,
                  confirm: expectedConfirm,
                },
              );

              const spoken = scoreWarningText(warning);
              assert.equal(
                spoken,
                [
                  boundary.display,
                  boundary.label,
                  boundary.message,
                  report.note,
                ]
                  .filter((part) => part !== null)
                  .join(" "),
              );
              for (const phrase of report.absent) {
                assert.doesNotMatch(spoken, phrase);
              }

              const rendered = renderWarning(warning);
              assert.equal(rendered.view.announcement, spoken);
              assert.match(
                rendered.visible,
                new RegExp(
                  `${boundary.symbol} ${boundary.label}: ${boundary.display}`,
                ),
              );
              assert.match(rendered.visible, new RegExp(boundary.label));
              assert.ok(rendered.visible.includes(boundary.message));
              if (report.note === null) {
                assert.doesNotMatch(rendered.visible, /Estimate:/);
              } else {
                assert.ok(rendered.visible.includes(report.note));
              }
              for (const phrase of report.absent) {
                assert.doesNotMatch(rendered.visible, phrase);
                assert.doesNotMatch(rendered.view.announcement, phrase);
              }

              if (boundary.level === "strong-warning" && !personPresent) {
                assert.match(rendered.pageText, /Waiting for a person/);
                assert.doesNotMatch(
                  rendered.html,
                  /name="action" value="load-items"/,
                );
                assert.equal(mayLoad(warning, false), false);
                assert.equal(mayLoad(warning, true), false);
              } else if (boundary.level === "strong-warning") {
                assert.match(rendered.pageText, /Load anyway/);
                assert.match(rendered.html, /name="confirmed"/);
                assert.equal(mayLoad(warning, false), false);
                assert.equal(mayLoad(warning, true), true);
              } else {
                assert.equal(mayLoad(warning, false), true);
                assert.equal(mayLoad(warning, true), true);
              }
            },
          );
        }
      }
    });
  }
});

test("rescores replace the visible and delivered estimate reason on one preview", async () => {
  const score = scoreAt(24.95);
  const item = {
    id: "fixture-skill",
    kind: "skill",
    name: "fixture-skill",
    description: "Synthetic item.",
    provider: "Fixture",
    trust: "verified",
    tokens: 1,
  };
  const transitions = [reports[1], reports[3], reports[2], reports[0]];
  let current = {
    requestId: "preview-0",
    name: "Fixture belt",
    description: "Presentation only.",
    items: [item],
    warning: describeScore(score, {
      ...reports[0],
      personPresent: true,
    }),
  };
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });
  queue.markRendered("preview");
  queue.update("preview", score, {
    ...reports[0],
    personPresent: true,
  });
  let previousNote = reports[0].note;

  for (const [index, report] of transitions.entries()) {
    const requestId = `preview-${index + 1}`;
    const result = await rescoreBeltSelection({
      current,
      values: {
        action: ["score-items"],
        request: [current.requestId],
        item: [item.id],
      },
      nextRequestId: () => requestId,
      score: () => describeScore(score, { ...report, personPresent: true }),
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    current = result.current;
    const rendered = renderWarning(current.warning);
    const returnedPreviewText = visibleText({ children: result.view.body });
    const spoken = scoreWarningText(current.warning);
    assert.equal(result.view.announcement, spoken);
    assert.equal(rendered.view.announcement, spoken);
    if (report.note === null) {
      assert.doesNotMatch(rendered.visible, /Estimate:/);
      assert.doesNotMatch(returnedPreviewText, /Estimate:/);
      assert.doesNotMatch(spoken, /Estimate:/);
    } else {
      assert.ok(rendered.visible.includes(report.note));
      assert.ok(returnedPreviewText.includes(report.note));
      assert.ok(spoken.includes(report.note));
    }
    if (previousNote !== null && previousNote !== report.note) {
      assert.ok(!rendered.visible.includes(previousNote));
      assert.ok(!returnedPreviewText.includes(previousNote));
      assert.ok(!spoken.includes(previousNote));
    }

    queue.update("preview", score, {
      ...report,
      personPresent: true,
    });
    assert.equal(delivered.at(-1), spoken);
    assert.equal(delivered.length, index + 2);
    previousNote = report.note;
  }
});
