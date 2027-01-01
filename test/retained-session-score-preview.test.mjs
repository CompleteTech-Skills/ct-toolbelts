import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { buildRetainedSessionScorePreview } from "../packages/picker/src/retained-session-score-preview.ts";

const supported = { supported: true };
const manual = { supported: false, reason: "Use the <Session> menu." };
const skill = {
  id: "guide",
  kind: "skill",
  name: "guide",
  tokens: 900,
  loaded: false,
  inContext: true,
};
const tool = {
  id: "lookup",
  kind: "tool",
  name: "lookup",
  tokens: 500,
  loaded: false,
  inContext: true,
  definitionInContext: true,
};
const active = { ...skill, id: "active", loaded: true, tokens: 200 };
const hidden = { ...tool, id: "hidden", definitionInContext: false };
const cleared = { ...skill, id: "cleared", inContext: false };

test("no retained text means no comparison, announcement or session offer", () => {
  for (const items of [[], [active, hidden, cleared]]) {
    for (const newSession of [supported, manual]) {
      const view = buildRetainedSessionScorePreview({
        snapshot: { items, totalContext: 10000 },
        newSession,
      });
      assert.equal(view.retainedTokens, 0);
      assert.deepEqual(view.withoutRetained, view.currentScore);
      assert.deepEqual(view.body, []);
      assert.equal(view.announcement, null);
    }
  }
});

test("a retained skill and tool explain the level change without adding actions", () => {
  const items = [tool, active, hidden, skill, cleared];
  const snapshot = { items, totalContext: 10000 };
  const before = structuredClone(snapshot);
  const view = buildRetainedSessionScorePreview({
    snapshot,
    newSession: supported,
  });

  assert.deepEqual(snapshot, before);
  assert.equal(view.retainedTokens, 1400);
  assert.deepEqual(view.currentScore, calculateLoadScore(snapshot));
  assert.deepEqual(
    view.withoutRetained,
    calculateLoadScore({
      items: [active],
      totalContext: 10000,
    }),
  );
  const [preview, retained] = view.body;
  assert.deepEqual(retained, retainedSection(findRetained(items), supported));
  const text = renderNodes([preview]);
  assert.doesNotMatch(text, /<form|<input|<button|<a /);
  for (const copy of [text, view.announcement]) {
    assert.match(copy, /2 unloaded items.*estimated 1400 tokens/i);
    assert.match(copy, /another unload cannot/i);
    assert.match(copy, /current load score is 41\.5 \(Warning\)/i);
    assert.match(
      copy,
      /illustration.*without.*current capacity.*5\.5 \(Good\)/i,
    );
    assert.match(copy, /new session may have different capacity and pins/i);
  }
  const html = renderNodes(view.body);
  assert.equal(html.match(/Unloaded, still in context/g)?.length, 2);
  assert.equal(html.match(/<form/g)?.length, 1);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.match(view.announcement, /skill guide, tool lookup/);
});

test("retained decimal token estimates match the scorer's decimal total", () => {
  const snapshot = {
    items: [
      { ...skill, tokens: 47.7 },
      { ...tool, tokens: 0.2 },
    ],
    totalContext: 1000,
  };
  const view = buildRetainedSessionScorePreview({
    snapshot,
    newSession: supported,
  });
  const text = renderNodes([view.body[0]]);

  assert.equal(view.retainedTokens, 47.9);
  assert.equal(view.retainedTokens, view.currentScore.tokensUsed);
  assert.match(text, /estimated 47\.9 tokens/);
  assert.match(view.announcement, /estimated 47\.9 tokens/);
  assert.doesNotMatch(text, /47\.900000000000006/);
  assert.doesNotMatch(view.announcement, /47\.900000000000006/);
});

test("excluding measured items keeps the original capacity and unlisted residents", () => {
  const snapshot = {
    freeContext: 400,
    totalContext: 10000,
    residentCount: 1,
    residentTokens: 100,
    multiplier: 2,
    items: [
      { ...skill, resident: true, residentTokens: 250 },
      { ...tool, resident: true, tokens: 200 },
      { ...hidden, resident: true, residentTokens: 50 },
      { ...active, tokens: 40 },
    ],
  };
  const view = buildRetainedSessionScorePreview({
    snapshot,
    newSession: supported,
  });
  assert.equal(view.retainedTokens, 1100);
  assert.deepEqual(view.currentScore, calculateLoadScore(snapshot));
  assert.equal(view.currentScore.contextCapacity, 1000);
  assert.equal(view.withoutRetained.contextCapacity, 1000);
  assert.equal(view.withoutRetained.itemCount, 2);
  assert.equal(view.withoutRetained.tokensUsed, 140);
  assert.equal(view.withoutRetained.display, "15");
  assert.match(
    renderNodes(view.body),
    /current capacity of 1000 tokens.*15 \(Good\)/i,
  );
});

test("one observation supplies the list and both scores when all measured text is retained", () => {
  let reads = 0;
  const item = {
    ...skill,
    resident: true,
    get tokens() {
      return ++reads;
    },
  };
  const view = buildRetainedSessionScorePreview({
    snapshot: { items: [item], freeContext: 0 },
    newSession: supported,
  });
  assert.equal(reads, 1);
  assert.equal(view.retainedTokens, 1);
  assert.equal(view.currentScore.display, "250.5");
  assert.equal(view.withoutRetained.contextCapacity, 1);
  assert.equal(view.withoutRetained.display, "0");
  assert.match(
    renderNodes(view.body),
    /250\.5 \(Strong warning\).*current capacity of 1 token\b.*0 \(Good\)/,
  );
});

test("unknown and zero capacity keep estimates and manual guidance without inventing scores", () => {
  for (const [context, reason] of [
    [{}, /capacity is unknown/i],
    [{ freeContext: 0, totalContext: 10000 }, /no context space remains/i],
  ]) {
    const items = [{ ...skill, tokens: 1 }];
    const view = buildRetainedSessionScorePreview({
      snapshot: { items, ...context },
      newSession: manual,
    });
    assert.equal(view.currentScore.level, null);
    assert.equal(view.withoutRetained.level, null);
    assert.deepEqual(
      view.body[1],
      retainedSection(findRetained(items), manual),
    );
    const html = renderNodes(view.body);
    for (const copy of [html, view.announcement]) {
      assert.match(copy, /1 unloaded item\b.*estimated 1 token\b/i);
      assert.match(copy, reason);
      assert.doesNotMatch(copy, /Good|Warning|score is 0|NaN|Infinity/);
    }
    assert.match(
      html,
      /Use the &lt;Session&gt; menu.*Start a new session in your agent/,
    );
    assert.doesNotMatch(html, /<form|<button|<Session>/);
  }
});

test("a zero-token retained item still counts and both levels follow rounded scores and preferences", () => {
  const view = buildRetainedSessionScorePreview({
    snapshot: {
      items: [
        { ...active, tokens: 89 },
        { ...skill, tokens: 0 },
      ],
      totalContext: 1000,
    },
    settings: { warning: 5, slowDown: 5.5, strongWarning: 10, multiplier: 1 },
    newSession: manual,
  });
  const html = renderNodes(view.body);
  assert.match(html, /1 unloaded item\b.*estimated 0 tokens/);
  assert.match(html, /5\.5 \(Slow down\).*5 \(Warning\)/);
  assert.doesNotMatch(html, /<form|<button/);
});

test("both scores read an own multiplier getter only once, even when non-enumerable", () => {
  const preferences = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 2,
  };
  const retained = { ...skill, tokens: 100 };
  const resident = { ...active, resident: true, tokens: 50 };
  const fresh = {
    id: "new",
    name: "new",
    kind: "skill",
    loaded: true,
    tokens: 25,
  };
  const snapshot = { items: [resident, fresh, retained], freeContext: 950 };
  for (const enumerable of [false, true]) {
    let reads = 0;
    const settings = Object.defineProperty({ ...preferences }, "multiplier", {
      enumerable,
      get() {
        return ++reads === 1 ? preferences.multiplier : 5;
      },
    });
    const view = buildRetainedSessionScorePreview({
      snapshot,
      settings,
      newSession: supported,
    });
    assert.equal(reads, 1);
    assert.deepEqual(
      view.currentScore,
      scoreWithSettings(snapshot, preferences),
    );
    assert.deepEqual(
      view.withoutRetained,
      scoreWithSettings({ ...snapshot, items: [resident, fresh] }, preferences),
    );
    assert.equal(view.currentScore.itemCount, 3);
    assert.equal(view.currentScore.tokensUsed, 175);
    assert.equal(view.currentScore.display, "19");
    assert.equal(view.withoutRetained.itemCount, 2);
    assert.equal(view.withoutRetained.tokensUsed, 75);
    assert.equal(view.withoutRetained.display, "8.5");
  }
});

test("the preview rejects the same invalid settings as the core scorer", () => {
  const snapshot = { items: [skill], totalContext: 1000 };
  const values = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 2,
  };
  for (const settings of [
    Object.assign([], values),
    Object.create(values),
    { ...values, extra: 1 },
  ]) {
    assert.throws(() => scoreWithSettings(snapshot, settings), RangeError);
    assert.throws(
      () =>
        buildRetainedSessionScorePreview({
          snapshot,
          settings,
          newSession: supported,
        }),
      RangeError,
    );
  }
});

test("ambiguous identities and conflicting scoring options fail before rendering", () => {
  for (const options of [
    { snapshot: { items: [skill, { ...skill, loaded: true }] } },
    { snapshot: { items: [skill, { ...hidden, tokens: -1 }] } },
    {
      snapshot: { items: [skill], multiplier: 2 },
      settings: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    },
  ]) {
    assert.throws(
      () =>
        buildRetainedSessionScorePreview({ ...options, newSession: supported }),
      RangeError,
    );
  }
});
