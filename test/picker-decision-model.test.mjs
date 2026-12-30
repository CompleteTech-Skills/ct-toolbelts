import test from "node:test";
import assert from "node:assert/strict";
import {
  decisionModelView,
  isTurnOffRequest,
  readModelConsent,
} from "../packages/picker/src/decision-model-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const base = {
  receiver: { id: "jev", name: "Jev", host: "jev.example" },
  on: false,
  allowPrivate: false,
  hosted: true,
  example: {
    job: "Find a useful skill",
    options: [
      { kind: "skill", name: "search", description: "Search locally" },
      { kind: "belt", name: "build", description: "Build a project" },
      { kind: "tool", name: "lookup" },
    ],
  },
  usage: null,
};

test("shows the example before the opt-in form with both boxes unticked", () => {
  const html = renderNodes(decisionModelView(base).body);
  assert.ok(html.indexOf("Example of what is sent") < html.indexOf("<form"));
  assert.match(
    html,
    /<input type="checkbox" name="agree" value="yes" required>/,
  );
  assert.match(html, /<input type="checkbox" name="private" value="yes">/);
  assert.doesNotMatch(html, /\bchecked\b/);
  assert.match(html, /Find a useful skill/);
  assert.match(html, /skill: search — Search locally/);
  assert.match(html, /belt: build — Build a project/);
  assert.match(html, /tool: lookup/);
  assert.match(
    html,
    /The job description and the short list leave this computer\./,
  );
  assert.match(
    html,
    /File contents, keys and the conversation are never added\./,
  );
  assert.match(
    html,
    /The model only suggests\. It never approves, trusts or overrides anything\./,
  );
  assert.match(html, /name="receiver" value="jev"/);
  assert.match(html, /name="host" value="jev.example"/);
  assert.match(html, />Turn on</);
});

test("shows local model wording and escapes hostile example and receiver text", () => {
  const view = {
    ...base,
    receiver: {
      id: 'x" onfocus="bad',
      name: "<script>bad</script>",
      host: "local&host",
    },
    hosted: false,
    example: {
      job: "<img src=x onerror=bad>",
      options: [
        { kind: "skill", name: "<script>", description: "& dangerous" },
      ],
    },
  };
  const html = renderNodes(decisionModelView(view).body);
  assert.match(html, /The model runs on this computer\./);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=bad&gt;/);
  assert.match(html, /&amp; dangerous/);
  assert.doesNotMatch(html, /<script>|<img\b/);
  assert.match(html, /value="x&quot; onfocus=&quot;bad"/);
});

test("on view has a one-click off form and reports private status", () => {
  const html = renderNodes(
    decisionModelView({
      ...base,
      on: true,
      allowPrivate: true,
      usage: { requests: 3, inputTokens: 200, estimatedCostUsd: 1.25 },
    }).body,
  );
  assert.match(html, /Decision model: On/);
  assert.match(html, /Also sending private skills and belts/);
  assert.match(html, /Estimated cost: \$1\.25/);
  assert.match(html, /name="action" value="model-off"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.match(html, />Turn off</);
  assert.doesNotMatch(html, /type="checkbox"/);
  assert.match(html, /Changing this means turning off and on again\./);
});

test("shows off state and usage cost wording", () => {
  const unknown = renderNodes(
    decisionModelView({
      ...base,
      usage: { requests: 1, inputTokens: 20, estimatedCostUsd: null },
    }).body,
  );
  assert.match(unknown, /Decision model: Off/);
  assert.match(unknown, /Cost not known/);
  const notUsed = renderNodes(decisionModelView(base).body);
  assert.match(notUsed, /Not used yet/);
});

test("announcement includes state and supplied problem", () => {
  assert.equal(
    decisionModelView(base, "Consent required").announcement,
    "Decision model is off. Consent required",
  );
  assert.equal(
    decisionModelView({ ...base, on: true }).announcement,
    "Decision model is on",
  );
});

test("consent requires exact agreement and matching receiver and host", () => {
  const receiver = { id: "jev", host: "jev.example" };
  const bound = { receiver: ["jev"], host: ["jev.example"] };
  assert.deepEqual(readModelConsent({ ...bound, agree: ["yes"] }, receiver), {
    ok: true,
    allowPrivate: false,
  });
  assert.deepEqual(
    readModelConsent({ ...bound, agree: ["yes"], private: ["yes"] }, receiver),
    { ok: true, allowPrivate: true },
  );
  assert.equal(
    readModelConsent({ ...bound, agree: ["yes"] }, { ...receiver, id: "other" })
      .ok,
    false,
  );
  assert.equal(
    readModelConsent(
      { ...bound, agree: ["yes"] },
      { ...receiver, host: "other.example" },
    ).ok,
    false,
  );
  assert.equal(readModelConsent(bound, receiver).ok, false);
  assert.equal(
    readModelConsent({ ...bound, agree: ["yes", "yes"] }, receiver).ok,
    false,
  );
  assert.equal(
    readModelConsent({ ...bound, agree: ["yes"], private: ["no"] }, receiver)
      .ok,
    false,
  );
  assert.equal(
    readModelConsent(
      { ...bound, agree: ["yes"], private: ["yes", "yes"] },
      receiver,
    ).ok,
    false,
  );
});

test("off request requires exactly the confirmation value", () => {
  assert.equal(
    isTurnOffRequest({ action: ["model-off"], confirm: ["yes"] }),
    true,
  );
  assert.equal(
    isTurnOffRequest({ action: ["model-on"], confirm: ["yes"] }),
    false,
  );
  assert.equal(isTurnOffRequest({ action: ["model-off"] }), false);
  assert.equal(
    isTurnOffRequest({ action: ["model-off"], confirm: ["yes", "yes"] }),
    false,
  );
});

test("rejects negative and non-finite usage values", () => {
  for (const usage of [
    { requests: -1, inputTokens: 0, estimatedCostUsd: 0 },
    { requests: 0, inputTokens: Infinity, estimatedCostUsd: 0 },
    { requests: 0, inputTokens: 0, estimatedCostUsd: -0.01 },
    { requests: NaN, inputTokens: 0, estimatedCostUsd: null },
  ]) {
    assert.throws(() => decisionModelView({ ...base, usage }), RangeError);
  }
});
