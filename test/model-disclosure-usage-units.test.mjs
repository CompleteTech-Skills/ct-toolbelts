import test from "node:test";
import assert from "node:assert/strict";
import { decisionModelView } from "../packages/picker/src/decision-model-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const base = {
  receiver: { id: "jev", name: "Jev", host: "jev.example" },
  on: false,
  allowPrivate: false,
  hosted: true,
  example: {
    job: "Find a useful skill",
    options: [{ kind: "skill", name: "search", description: "Search locally" }],
  },
  usage: null,
};

function html(overrides = {}) {
  return renderNodes(decisionModelView({ ...base, ...overrides }).body);
}

test("labels zero, sub-cent, one-cent and rounded estimates in USD", () => {
  const cases = [
    [0, "Estimated cost: $0.00 USD"],
    [0.0001, "Estimated cost: under $0.01 USD"],
    [0.009, "Estimated cost: under $0.01 USD"],
    [0.0099, "Estimated cost: under $0.01 USD"],
    [0.01, "Estimated cost: $0.01 USD"],
    [0.0101, "Estimated cost: $0.01 USD"],
    [0.0149, "Estimated cost: $0.01 USD"],
    [0.015, "Estimated cost: $0.02 USD"],
  ];
  for (const [estimatedCostUsd, expected] of cases) {
    const view = html({
      usage: { requests: 2, inputTokens: 1_234, estimatedCostUsd },
    });
    assert.ok(view.includes(expected), `${estimatedCostUsd}: ${view}`);
    assert.match(view, /Requests: 2/);
    assert.match(view, /Input tokens: 1234/);
  }
});

test("distinguishes unknown cost and no recorded usage", () => {
  assert.match(
    html({ usage: { requests: 3, inputTokens: 400, estimatedCostUsd: null } }),
    /Cost not known/,
  );
  assert.match(html(), /Not used yet/);
});

test("shows earlier usage while off and preserves the example and opt-in controls", () => {
  const view = html({
    usage: { requests: 7, inputTokens: 9_876, estimatedCostUsd: 0.002 },
  });
  assert.match(view, /Decision model: Off/);
  assert.match(view, /Example of what is sent/);
  assert.match(view, /Find a useful skill/);
  assert.match(view, /name="agree"/);
  assert.match(view, /name="private"/);
  assert.match(view, /Requests: 7/);
  assert.match(view, /Input tokens: 9876/);
  assert.match(view, /under \$0\.01 USD/);
});

test("shows the private data choice and off switch in both settings states", () => {
  const off = html();
  assert.match(off, /name="private"/);
  assert.match(off, />Turn on</);
  assert.doesNotMatch(off, /model-off/);

  const on = html({ on: true, allowPrivate: true });
  assert.match(on, /Also sending private skills and belts/);
  assert.match(on, /name="action" value="model-off"/);
  assert.match(on, />Turn off</);
  assert.doesNotMatch(on, /type="checkbox"/);
});
