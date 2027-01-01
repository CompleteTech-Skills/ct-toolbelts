import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { announceScoreChange } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { describeWarningRoundedPlateauChange } from "../packages/picker/src/warning-rounded-plateau-changes.ts";

const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const LEVEL_SPECS = {
  good: {
    label: "Good",
    symbol: "+",
    message: null,
  },
  warning: {
    label: "Warning",
    symbol: "!",
    message: WARNING_MESSAGE,
  },
  "slow-down": {
    label: "Slow down",
    symbol: ">",
    message: SLOW_DOWN_MESSAGE,
  },
  "strong-warning": {
    label: "Strong warning",
    symbol: "!!",
    message: SLOW_DOWN_MESSAGE,
  },
};

const THRESHOLDS = [
  {
    display: "25",
    rawValues: [24.95, 24.99, 25.0, 25.04],
    level: "warning",
    belowRaw: 24.94,
    belowDisplay: "24.9",
    belowLevel: "good",
  },
  {
    display: "50",
    rawValues: [49.95, 49.99, 50.0, 50.04],
    level: "slow-down",
    belowRaw: 49.94,
    belowDisplay: "49.9",
    belowLevel: "warning",
  },
  {
    display: "75",
    rawValues: [74.95, 74.99, 75.0, 75.04],
    level: "strong-warning",
    belowRaw: 74.94,
    belowDisplay: "74.9",
    belowLevel: "slow-down",
  },
];

const BASIS_MODES = [
  {
    label: "user-setting window replaced by reported total window",
    estimatedContextBasis: "user-setting",
    estimatedContextReason: "context size uses your setting",
    reportedContextBasis: "total-window",
  },
  {
    label: "mid-session total-window estimate replaced by reported free space",
    estimatedContextBasis: "total-window",
    estimatedContextReason: "free space is estimated from the reported window",
    reportedContextBasis: "free-space",
  },
];

function scoreAtRaw(
  rawScore,
  { useFreeSpace = false, capacity = 100_000 } = {},
) {
  const tokens = Math.round((rawScore - 0.5) * 400);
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
    input.freeContext = capacity - tokens;
  } else {
    input.totalContext = capacity;
  }
  const result = calculateLoadScore(input);
  assert.ok(
    Math.abs((result.rawScore ?? NaN) - rawScore) < 1e-9,
    `expected rawScore near ${rawScore}, got ${result.rawScore}`,
  );
  return result;
}

function buildEstimateSequence(mode) {
  return [
    {
      name: "both usage and context estimated",
      useFreeSpace: false,
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: mode.estimatedContextBasis,
        usageEstimate: true,
        contextEstimate: true,
      },
      expectedNote: `Estimate: item sizes are estimated and ${mode.estimatedContextReason}.`,
      obsolete: [],
    },
    {
      name: "usage-only estimation",
      useFreeSpace: false,
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: mode.reportedContextBasis,
        usageEstimate: true,
        contextEstimate: false,
      },
      expectedNote: "Estimate: item sizes are estimated.",
      obsolete: [new RegExp(mode.estimatedContextReason)],
    },
    {
      name: "context-only estimation",
      useFreeSpace: false,
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: mode.estimatedContextBasis,
        usageEstimate: false,
        contextEstimate: true,
      },
      expectedNote: `Estimate: ${mode.estimatedContextReason}.`,
      obsolete: [/item sizes are estimated/],
    },
    {
      name: "fully reported reading",
      useFreeSpace: mode.reportedContextBasis === "free-space",
      options: {
        estimate: false,
        usageBasis: "reported",
        contextBasis: mode.reportedContextBasis,
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedNote: null,
      obsolete: [
        /Estimate:/,
        /item sizes are estimated/,
        new RegExp(mode.estimatedContextReason),
      ],
    },
  ];
}

function expectedWarningText(display, level, note) {
  const spec = LEVEL_SPECS[level];
  return [display, spec.label, spec.message, note]
    .filter((part) => part !== null)
    .join(" ");
}

function assertWarningMatches({
  warning,
  display,
  level,
  note,
  confirm,
  obsolete = [],
}) {
  const spec = LEVEL_SPECS[level];
  assert.equal(warning.score, display);
  assert.equal(warning.level, level);
  assert.equal(warning.label, spec.label);
  assert.equal(warning.symbol, spec.symbol);
  assert.equal(warning.message, spec.message);
  assert.equal(warning.note, note);
  assert.equal(warning.confirm, confirm);

  const visibleText = scoreWarningText(warning);
  assert.equal(visibleText, expectedWarningText(display, level, note));
  for (const pattern of obsolete) {
    assert.doesNotMatch(visibleText, pattern);
  }
}

test("equal-display estimate handoffs keep level copy aligned at 25, 50, and 75 before dropping below each threshold", async (t) => {
  for (const threshold of THRESHOLDS) {
    for (const mode of BASIS_MODES) {
      await t.test(`${threshold.display} (${mode.label})`, () => {
        const sequence = buildEstimateSequence(mode);
        let previous = null;

        for (let i = 0; i < sequence.length; i += 1) {
          const step = sequence[i];
          const score = scoreAtRaw(threshold.rawValues[i], {
            useFreeSpace: step.useFreeSpace,
          });
          const options = { ...step.options, personPresent: true };
          const warning = describeScore(score, options);
          const expectedConfirm =
            threshold.level === "strong-warning" ? "click" : "none";

          assertWarningMatches({
            warning,
            display: threshold.display,
            level: threshold.level,
            note: step.expectedNote,
            confirm: expectedConfirm,
            obsolete: step.obsolete,
          });

          assert.equal(
            mayLoad(warning, false),
            threshold.level !== "strong-warning",
          );
          assert.equal(mayLoad(warning, true), true);

          const liveAnnouncement = announceScoreChange(
            previous?.warning ?? null,
            warning,
          );
          assert.equal(
            liveAnnouncement,
            `Load score ${expectedWarningText(threshold.display, threshold.level, step.expectedNote)}`,
          );

          if (previous !== null) {
            const change = describeWarningRoundedPlateauChange({
              previous: previous.score,
              current: score,
              previousOptions: previous.options,
              currentOptions: options,
            });
            const rendered = renderNodes([change.view]);
            assert.equal(change.currentWarning.score, threshold.display);
            assert.equal(change.currentWarning.symbol, warning.symbol);
            assert.match(
              rendered,
              new RegExp(
                `Displayed score stayed at ${threshold.display} \\(${LEVEL_SPECS[threshold.level].label}\\) while the load details changed\\.`,
              ),
            );
            assert.doesNotMatch(rendered, /Warning level changed/);
            assert.doesNotMatch(
              change.announcement ?? "",
              /Warning level changed/,
            );

            if (step.expectedNote === null) {
              assert.match(rendered, /Estimate details no longer apply\./);
              assert.match(
                change.announcement ?? "",
                /Estimate details no longer apply\./,
              );
              for (const pattern of step.obsolete.slice(1)) {
                assert.doesNotMatch(rendered, pattern);
                assert.doesNotMatch(change.announcement ?? "", pattern);
              }
            } else {
              assert.ok(rendered.includes(step.expectedNote));
              assert.ok(
                (change.announcement ?? "").includes(step.expectedNote),
              );
              for (const pattern of step.obsolete) {
                assert.doesNotMatch(rendered, pattern);
                assert.doesNotMatch(change.announcement ?? "", pattern);
              }
            }
          }

          previous = { score, options, warning };
        }

        const belowOptions = {
          ...sequence[sequence.length - 1].options,
          personPresent: true,
        };
        const belowScore = scoreAtRaw(threshold.belowRaw, {
          useFreeSpace: mode.reportedContextBasis === "free-space",
        });
        const belowWarning = describeScore(belowScore, belowOptions);

        assertWarningMatches({
          warning: belowWarning,
          display: threshold.belowDisplay,
          level: threshold.belowLevel,
          note: null,
          confirm: "none",
          obsolete: [/Estimate:/],
        });
        assert.equal(mayLoad(belowWarning, false), true);
        assert.equal(
          announceScoreChange(previous.warning, belowWarning),
          `Load score ${expectedWarningText(threshold.belowDisplay, threshold.belowLevel, null)}`,
        );

        const crossing = describeWarningRoundedPlateauChange({
          previous: previous.score,
          current: belowScore,
          previousOptions: previous.options,
          currentOptions: belowOptions,
        });
        const crossingView = renderNodes([crossing.view]);
        const fromLabel = LEVEL_SPECS[threshold.level].label;
        const toLabel = LEVEL_SPECS[threshold.belowLevel].label;
        assert.match(
          crossingView,
          new RegExp(
            `Warning level changed from ${fromLabel} to ${toLabel}; Load score ${threshold.belowDisplay} \\(${toLabel}\\)\\.`,
          ),
        );
        assert.match(
          crossing.announcement ?? "",
          new RegExp(
            `Warning level changed from ${fromLabel} to ${toLabel}; Load score ${threshold.belowDisplay} \\(${toLabel}\\)\\.`,
          ),
        );
      });
    }
  }
});

test("at 75 alternating presence toggles waiting versus click within the same tenth before dropping to 74.9", () => {
  const mode = BASIS_MODES[0];
  const sequence = buildEstimateSequence(mode);
  const rawValues = [74.95, 74.99, 75.0, 75.04];
  const presence = [false, true, false, true];
  let previous = null;

  for (let i = 0; i < sequence.length; i += 1) {
    const step = sequence[i];
    const personPresent = presence[i];
    const expectedConfirm = personPresent ? "click" : "waiting";
    const score = scoreAtRaw(rawValues[i], {
      useFreeSpace: step.useFreeSpace,
    });
    const options = { ...step.options, personPresent };
    const warning = describeScore(score, options);

    assertWarningMatches({
      warning,
      display: "75",
      level: "strong-warning",
      note: step.expectedNote,
      confirm: expectedConfirm,
      obsolete: step.obsolete,
    });
    assert.equal(mayLoad(warning, false), false);
    assert.equal(mayLoad(warning, true), personPresent);

    const announcement = announceScoreChange(
      previous?.warning ?? null,
      warning,
    );
    assert.equal(
      announcement,
      `Load score ${expectedWarningText("75", "strong-warning", step.expectedNote)}`,
    );

    if (previous !== null) {
      const change = describeWarningRoundedPlateauChange({
        previous: previous.score,
        current: score,
        previousOptions: previous.options,
        currentOptions: options,
      });
      const rendered = renderNodes([change.view]);
      assert.equal(change.currentWarning.score, "75");
      assert.equal(change.currentWarning.symbol, "!!");
      assert.equal(change.currentWarning.confirm, expectedConfirm);
      assert.match(
        rendered,
        /Displayed score stayed at 75 \(Strong warning\) while the load details changed\./,
      );
      assert.doesNotMatch(rendered, /Warning level changed/);
      assert.doesNotMatch(change.announcement ?? "", /Warning level changed/);
    }

    previous = { score, options, warning };
  }

  // Follow with a value rounding below 75 with personPresent=false and personPresent=true.
  const belowScore = scoreAtRaw(74.94);
  for (const personPresent of [false, true]) {
    const belowOptions = {
      ...sequence[sequence.length - 1].options,
      personPresent,
    };
    const belowWarning = describeScore(belowScore, belowOptions);

    assertWarningMatches({
      warning: belowWarning,
      display: "74.9",
      level: "slow-down",
      note: null,
      confirm: "none",
      obsolete: [/Estimate:/],
    });
    assert.equal(mayLoad(belowWarning, false), true);
    assert.equal(mayLoad(belowWarning, true), true);

    const crossing = describeWarningRoundedPlateauChange({
      previous: previous.score,
      current: belowScore,
      previousOptions: previous.options,
      currentOptions: belowOptions,
    });
    const crossingView = renderNodes([crossing.view]);
    assert.match(
      crossingView,
      /Warning level changed from Strong warning to Slow down; Load score 74\.9 \(Slow down\)\./,
    );
    assert.match(
      crossingView,
      new RegExp(SLOW_DOWN_MESSAGE.replaceAll(".", "\\.")),
    );
    assert.doesNotMatch(
      crossingView,
      /A confirmation click is required before loading\./,
    );
    assert.doesNotMatch(
      crossingView,
      /Loading is waiting for a person to confirm\./,
    );
    assert.match(
      crossing.announcement ?? "",
      /Warning level changed from Strong warning to Slow down; Load score 74\.9 \(Slow down\)\./,
    );
  }
});
