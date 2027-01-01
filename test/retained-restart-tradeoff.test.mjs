import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { buildRetainedRestartTradeoffView } from "../packages/picker/src/retained-restart-tradeoff.ts";

const supported = { supported: true };
const manual = { supported: false, reason: "Use the <Session> menu." };
const guide = { id: "guide-a", kind: "skill", name: "guide", tokens: 30 };
const lookup = { id: "lookup-a", kind: "tool", name: "lookup", tokens: 10 };
const kept = (row) => ({ ...row, loaded: false, inContext: true });
const active = (row) => ({ ...kept(row), loaded: true });
const review = (items, newSession = supported) =>
  buildRetainedRestartTradeoffView({ items, newSession });

test("separates loaded and unloaded namesakes and offers one new session", () => {
  const other = { ...guide, id: "guide-b" };
  const items = [
    active(lookup),
    kept(guide),
    active(other),
    kept({ ...lookup, id: "lookup-b", tokens: 5 }),
  ];
  const original = structuredClone(items);
  const view = review(items);
  assert.deepEqual(view.active, [other, lookup]);
  assert.deepEqual(view.retained, findRetained(items));
  assert.deepEqual(items, original);
  assert.deepEqual(review(items.toReversed()), view);

  const [loaded, retained] = view.body;
  assert.deepEqual(retained, retainedSection(findRetained(items), supported));
  const loadedHtml = renderNodes([loaded]);
  assert.match(loadedHtml, /Active in this session/);
  assert.match(loadedHtml, /skill: guide.*30 tokens.*tool: lookup.*10 tokens/);
  assert.doesNotMatch(loadedHtml, /<form|<button|Unloaded/);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /Still in the conversation.*35 tokens.*skill: guide.*tool: lookup/,
  );
  assert.equal(html.match(/<form/g)?.length, 1);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.doesNotMatch(html, /guide-a|guide-b|value="unload"/);
  for (const text of [html, view.announcement]) {
    assert.match(text, /cannot tell.*available in a new session/i);
    assert.doesNotMatch(text, /will (?:reload|return|be available)/i);
  }
});

test("hidden definitions and cleared text do not trigger an offer or hide loaded work", () => {
  const hidden = { ...kept(lookup), definitionInContext: false };
  const cleared = { ...kept(guide), inContext: false };
  for (const support of [supported, manual]) {
    for (const items of [
      [],
      [hidden, cleared],
      [active(hidden), active(cleared)],
    ]) {
      const view = review(items, support);
      assert.deepEqual(view.active, items[0]?.loaded ? [guide, lookup] : []);
      assert.deepEqual(view.retained, []);
      const html = renderNodes(view.body);
      assert.doesNotMatch(
        html,
        /<form|<button|Start a new session|Session.*menu|Unloaded, still in context/,
      );
      if (!items[0]?.loaded) assert.doesNotMatch(html, /guide|lookup/);
    }
  }
});

test("zero-token rows stay visible and an unsupported restart explains the manual option", () => {
  const items = [
    active({ ...guide, name: "A & B", tokens: 0 }),
    kept({ ...lookup, tokens: 0 }),
  ];
  const view = review(items, manual);
  assert.equal(view.active.length, 1);
  assert.equal(view.retained.length, 1);
  const html = renderNodes(view.body);
  assert.match(html, /A &amp; B.*0 tokens.*lookup.*0 tokens/);
  assert.match(
    html,
    /Use the &lt;Session&gt; menu.*Start a new session in your agent/,
  );
  assert.doesNotMatch(html, /<form|<button|<Session>/);
  assert.match(view.announcement, /Use the <Session> menu/);
  assert.match(renderNodes(review(items).body), /value="new-session"/);
});

test("refresh moves an identity back to active and drops the last offer", () => {
  const row = kept(guide);
  const before = review([row]);
  assert.deepEqual(before.active, []);
  assert.deepEqual(before.retained, [guide]);
  assert.match(renderNodes(before.body), /Start a new session/);

  row.loaded = true;
  row.tokens = 42;
  const after = review([row]);
  assert.deepEqual(after.active, [{ ...guide, tokens: 42 }]);
  assert.deepEqual(after.retained, []);
  assert.match(
    renderNodes(after.body),
    /Active in this session.*guide.*42 tokens/,
  );
  assert.doesNotMatch(
    renderNodes(after.body),
    /<form|Start a new session|30 tokens/,
  );
  assert.doesNotMatch(
    after.announcement,
    /Still in the conversation|Start a new session/i,
  );
  assert.deepEqual(before.retained, [guide]);
});

test("validates the entire snapshot before showing either group", () => {
  assert.throws(() => review([active(guide), kept(guide)]), RangeError);
  assert.throws(() => review([active({ ...lookup, tokens: NaN })]), RangeError);
  assert.throws(
    () => review([{ ...kept(guide), inContext: false, tokens: -1 }]),
    RangeError,
  );
});
