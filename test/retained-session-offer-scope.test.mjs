import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { retainedSessionOfferScope } from "../packages/picker/src/retained-session-offer-scope.ts";

const item = (id, name, tokens, kind = "tool") => ({
  id,
  kind,
  name,
  tokens,
});
const renderScope = (...args) =>
  renderNodes([retainedSessionOfferScope(...args)]);

test("filtered retained belt separates visible and additional items by identity", () => {
  const view = retainedSessionOfferScope(
    [item("a", "alpha", 100)],
    [item("a", "alpha", 100), item("b", "beta", 250)],
    { supported: true },
  );
  const html = renderNodes([view]);

  assert.match(html, /1 additional retained item outside the current view/);
  assert.match(html, /Visible retained items: about 100 tokens \(estimate\)/);
  assert.match(html, /Outside the current view: about 250 tokens \(estimate\)/);
  assert.match(html, /Start a new session/);
});

test("empty visible page reports all remaining retained items", () => {
  const html = renderScope([], [item("a", "alpha", 80)], {
    supported: false,
    reason: "Session start is unavailable.",
  });

  assert.match(html, /1 additional retained item outside the current view/);
  assert.match(html, /Visible retained items: no items/);
  assert.match(html, /Outside the current view: about 80 tokens/);
  assert.match(html, /Session start is unavailable\./);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
});

test("same-name tools are counted independently by identity", () => {
  const html = renderScope(
    [item("tool-1", "search", 30)],
    [item("tool-1", "search", 30), item("tool-2", "search", 40)],
    { supported: true },
  );

  assert.match(html, /1 additional retained item outside the current view/);
  assert.match(html, /tool: search \(2 of 2\)/);
});

test("a shared item rendered twice is counted once", () => {
  const html = renderScope(
    [item("shared", "shared", 90), item("shared", "shared", 90)],
    [item("shared", "shared", 90), item("elsewhere", "elsewhere", 10)],
    { supported: true },
  );

  assert.match(html, /1 additional retained item outside the current view/);
  assert.match(html, /Visible retained items: about 90 tokens/);
});

test("incomplete sizes keep visible and hidden estimates separate", () => {
  const html = renderScope(
    [item("a", "alpha", 100), item("b", "beta", null)],
    [item("a", "alpha", 100), item("b", "beta", null), item("c", "gamma", 50)],
    { supported: true },
  );

  assert.match(
    html,
    /Visible retained items: about 100 tokens known; 1 item size unavailable/,
  );
  assert.match(html, /Outside the current view: about 50 tokens \(estimate\)/);
});

test("visible subtotal uses the latest snapshot size when size is unavailable", () => {
  const html = renderScope(
    [item("a", "alpha", 100)],
    [item("a", "alpha", null)],
    { supported: true },
  );

  assert.match(
    html,
    /Visible retained items: no token sizes known; 1 item size unavailable/,
  );
  assert.match(html, /tool: alpha[\s\S]*?Token size unavailable/);
  assert.doesNotMatch(html, /Visible retained items: about 100 tokens/);
});

test("visible subtotal uses the latest snapshot size when a size becomes known", () => {
  const html = renderScope(
    [item("a", "alpha", null)],
    [item("a", "alpha", 100)],
    { supported: true },
  );

  assert.match(html, /Visible retained items: about 100 tokens \(estimate\)/);
  assert.match(html, /tool: alpha[\s\S]*?about 100 tokens/);
  assert.doesNotMatch(html, /Visible retained items: no token sizes known/);
});

test("items reloaded before the latest review are not counted as retained", () => {
  const html = renderScope(
    [item("reloaded", "alpha", 100)],
    [item("still-retained", "beta", 70)],
    { supported: true },
  );

  assert.match(html, /1 additional retained item outside the current view/);
  assert.match(html, /Visible retained items: no items/);
  assert.match(html, /Outside the current view: about 70 tokens/);
  assert.doesNotMatch(html, /alpha/);
});

test("clearing the filter restores the complete retained count", () => {
  const html = renderScope(
    [item("a", "alpha", 100), item("b", "beta", 200)],
    [item("a", "alpha", 100), item("b", "beta", 200)],
    { supported: true },
  );

  assert.match(html, /0 additional retained items outside the current view/);
  assert.match(html, /Visible retained items: about 300 tokens \(estimate\)/);
  assert.match(html, /Outside the current view: no items/);
});
