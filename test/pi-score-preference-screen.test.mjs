import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createPiScorePreferenceScreen } from "../packages/adapters/pi/src/pi-score-preference-screen.ts";

const defaults = { ...DEFAULT_SCORE_SETTINGS };

function chooseRow(screen, index) {
  screen.handleInput("\t");
  for (let step = 0; step < index; step++) screen.handleInput("\x1b[B");
  screen.handleInput(" ");
}

function typeQuery(screen, value) {
  screen.handleInput("\x1b[Z");
  for (let index = 0; index < 100; index++) screen.handleInput("\x7f");
  screen.handleInput(value);
  screen.handleInput("\r");
}

function activate(screen, index, fromAction = false) {
  const tabs = fromAction ? 3 : 2;
  for (let step = 0; step < tabs; step++) screen.handleInput("\t");
  for (let step = 0; step < index; step++) screen.handleInput("\x1b[B");
  screen.handleInput("\r");
}

test("edits decimal values and submits only a validated proposal", () => {
  const outcomes = [];
  const screen = createPiScorePreferenceScreen(defaults, (outcome) =>
    outcomes.push(outcome),
  );
  chooseRow(screen, 0);
  typeQuery(screen, "24.5");
  activate(screen, 1);
  assert.deepEqual(outcomes, [
    { type: "submit", settings: { ...defaults, warning: 24.5 } },
  ]);
});

test("submits an unchanged small multiplier as a plain decimal", () => {
  const outcomes = [];
  const initial = { ...defaults, multiplier: 0.0000001 };
  const screen = createPiScorePreferenceScreen(initial, (outcome) =>
    outcomes.push(outcome),
  );

  assert.match(screen.render(80).join(" "), /Multiplier: 0\.0000001/);
  activate(screen, 1);

  assert.deepEqual(outcomes, [{ type: "submit", settings: initial }]);
});

test("equal thresholds stay visible with parser corrections; correcting preserves other fields", () => {
  const outcomes = [];
  const screen = createPiScorePreferenceScreen(defaults, (outcome) =>
    outcomes.push(outcome),
  );
  chooseRow(screen, 0);
  typeQuery(screen, "50");
  assert.match(
    screen.render(80).join(" "),
    /Warning limit must be lower than slow down limit/,
  );
  assert.match(screen.render(80).join(" "), /Warning limit: 50/);
  chooseRow(screen, 0);
  typeQuery(screen, "40");
  activate(screen, 1);
  assert.deepEqual(outcomes[0], {
    type: "submit",
    settings: { ...defaults, warning: 40 },
  });
});

test("restores defaults and cancels without submitting", () => {
  const outcomes = [];
  const screen = createPiScorePreferenceScreen(
    { ...defaults, warning: 20 },
    (outcome) => outcomes.push(outcome),
  );
  activate(screen, 0);
  assert.match(screen.render(80).join(" "), /Warning limit: 25/);
  screen.handleInput("\x1b");
  assert.deepEqual(outcomes, [{ type: "close" }]);
});

test("renders at narrow widths and retains invalid decimal input for correction", () => {
  const screen = createPiScorePreferenceScreen(defaults, () => {});
  chooseRow(screen, 3);
  typeQuery(screen, "1e3");
  activate(screen, 1);
  assert.match(
    screen.render(12).join(""),
    /Multiplier must be a plain decimal number/,
  );
  assert.match(screen.render(80).join(" "), /Multiplier: 1e3/);
});
