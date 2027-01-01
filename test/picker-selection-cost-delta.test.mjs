import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { pickerSelectionCostDelta } from "../packages/picker/src/picker-selection-cost-delta.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const measurement = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};

function select(state, items, measured = measurement) {
  return changeContext(state, { type: "load", items }, measured);
}

function preview(state) {
  return {
    score: calculateLoadScore(toLoadScoreInput(state)),
    estimate: state.available.estimate,
    contextBasis: state.available.basis,
    contextEstimate: state.available.estimate,
    personPresent: true,
  };
}

function render(current, projected) {
  const fragment = pickerSelectionCostDelta({ current, projected });
  const html = renderNodes([fragment]);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|select|a)\b|name="(?:action|confirmed)"/i,
  );
  return html;
}

const start = startContext(measurement);
const skill = { id: "review", kind: "skill", tokens: 400 };
const tool = { id: "inspect", kind: "tool", tokens: 200 };
const extra = { id: "check", kind: "tool", tokens: 400 };

test("a belt shares a loaded skill and tool and adds only its new member", () => {
  const loaded = select(start, [skill, tool]);
  const belt = [skill, tool, extra];
  const html = render(preview(loaded), preview(select(loaded, belt)));
  assert.match(html, /Current load score is 16 \(Good\)/);
  assert.match(html, /Projected load score is 26\.5 \(Warning\)/);
  assert.match(html, /Results may suffer with this much loaded\./);
  assert.doesNotMatch(html, /Estimate|confirm/i);
});

test("adding one tool rounds up to 75 and deselecting it clears the strong warning", () => {
  const loaded = select(start, [{ ...skill, tokens: 2940 }]);
  const current = preview(loaded);
  const added = preview(select(loaded, [{ ...tool, tokens: 18 }]));
  assert.ok(added.score.rawScore < 75);
  const html = render(current, added);
  assert.match(html, /Current load score is 74 \(Slow down\)/);
  assert.match(html, /Projected load score is 75 \(Strong warning\)/);
  assert.match(
    html,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(html, /Confirm with a click before loading\./);

  const cleared = render(current, preview(select(loaded, [])));
  assert.match(cleared, /Projected load score is 74 \(Slow down\)/);
  assert.match(cleared, /Hey bro, slow down/);
  assert.doesNotMatch(cleared, /Strong warning|confirm|Waiting/i);
});

test("equal rounded scores keep the projected warning, estimate and waiting instruction", () => {
  const loaded = select(start, [{ ...skill, tokens: 2978 }]);
  const current = preview(loaded);
  const projected = {
    ...preview(select(loaded, [{ ...skill, tokens: 2979 }])),
    estimate: true,
    usageEstimate: true,
    personPresent: false,
  };
  assert.notEqual(current.score.rawScore, projected.score.rawScore);
  const html = render(current, projected);
  assert.match(html, /Current load score is 75 \(Strong warning\)/);
  assert.match(
    html,
    /Projected load score is 75 \(Strong warning\).*Hey bro, slow down/,
  );
  assert.match(html, /Estimate: item sizes are estimated\./);
  assert.match(html, /Waiting for a person to confirm before loading/);
  assert.doesNotMatch(html, /Confirm with a click/);
});

test("the supplied level can change at the same displayed number", () => {
  const state = select(start, [skill, tool]);
  const projected = {
    ...preview(state),
    score: scoreWithSettings(toLoadScoreInput(state), {
      ...DEFAULT_SCORE_SETTINGS,
      warning: 16,
    }),
  };
  const html = render(preview(state), projected);
  assert.match(html, /Current load score is 16 \(Good\)/);
  assert.match(html, /Projected load score is 16 \(Warning\)/);
  assert.match(html, /Results may suffer/);
});

test("an estimated current score and missing projected measurement stay distinct", () => {
  const missing = {
    ...measurement,
    report: { totalWindow: null, freeSpace: null },
  };
  const current = preview(
    select(start, [skill], { ...missing, userSetting: 10_000 }),
  );
  const unknown = preview(select(start, [skill, tool], missing));
  const html = render(current, unknown);
  assert.match(
    html,
    /Current load score is 10\.5 \(Good\).*Estimate: context size uses your setting\./,
  );
  assert.match(html, /Projected load score is unknown/);
  assert.match(html, /The context size is not known, so there is no score\./);
  assert.doesNotMatch(html, /NaN|Infinity|confirm/i);

  const recovered = render(unknown, preview(start));
  assert.match(recovered, /Current load score is unknown/);
  assert.match(recovered, /Projected load score is 0 \(Good\)/);
});

test("the picker renderer escapes supplied display text", () => {
  const current = preview(start);
  const score = { ...current.score, display: "<example> & more" };
  const html = render(current, { ...current, score });
  assert.match(html, /&lt;example&gt; &amp; more/);
  assert.doesNotMatch(html, /<example>/);
});
