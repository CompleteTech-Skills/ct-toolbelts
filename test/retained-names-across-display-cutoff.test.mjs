import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildRetainedItemSizeShareView } from "../packages/picker/src/retained-item-size-share.ts";

const sessionItem = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: "helper",
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const render = (items, topContributorsLimit) =>
  renderNodes(
    buildRetainedItemSizeShareView({
      items,
      loaded: [],
      newSession: { supported: true },
      topContributorsLimit,
    }).body,
  );

test("equal-token namesakes across the display cutoff both show their ids", () => {
  const html = render(
    [
      sessionItem("skill:a", 100),
      sessionItem("skill:b", 100),
      sessionItem("skill:unique", 40, { name: "unique" }),
    ],
    1,
  );

  assert.match(html, /helper \(skill:a\) — about 100 tokens/);
  assert.match(html, /skill: helper \(1 of 2\)/);
  assert.match(html, /skill: helper \(2 of 2\)/);
  assert.match(html, /<strong>skill: unique<\/strong>/);
});

test("a zero-token namesake still disambiguates the displayed contributor", () => {
  const html = render(
    [sessionItem("skill:positive", 100), sessionItem("skill:zero", 0)],
    3,
  );

  assert.match(html, /helper \(skill:positive\) — about 100 tokens/);
  assert.match(html, /skill: helper \(1 of 2\)/);
  assert.match(html, /skill: helper \(2 of 2\)/);
});

test("a one-item limit keeps namesake identity when their ranks trade on refresh", () => {
  const first = render(
    [sessionItem("skill:a", 120), sessionItem("skill:b", 80)],
    1,
  );
  const refreshed = render(
    [sessionItem("skill:a", 70), sessionItem("skill:b", 130)],
    1,
  );

  assert.match(first, /helper \(skill:a\) — about 120 tokens/);
  assert.match(refreshed, /helper \(skill:b\) — about 130 tokens/);
  assert.match(first, /skill: helper \(1 of 2\)/);
  assert.match(first, /skill: helper \(2 of 2\)/);
  assert.match(refreshed, /skill: helper \(1 of 2\)/);
  assert.match(refreshed, /skill: helper \(2 of 2\)/);
});

test("unique displayed names stay uncluttered", () => {
  const html = render(
    [
      sessionItem("skill:a", 100, { name: "alpha" }),
      sessionItem("skill:b", 80, { name: "beta" }),
    ],
    1,
  );

  assert.match(html, /alpha — about 100 tokens/);
  assert.doesNotMatch(html, /alpha \(skill:a\)/);
});
