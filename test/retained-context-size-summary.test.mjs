import assert from "node:assert/strict";
import test from "node:test";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";

const skill = {
  id: "guide",
  kind: "skill",
  name: "Guide",
  tokens: 120,
  loaded: false,
  inContext: true,
};
const tool = {
  ...skill,
  id: "lookup",
  kind: "tool",
  name: "Lookup",
  tokens: 35,
  definitionInContext: true,
};

test("the estimate includes only retained rows and keeps the confirmed session offer", () => {
  const staying = findRetained([
    tool,
    skill,
    {
      ...tool,
      id: "unused",
      name: "Unused",
      tokens: 500,
      definitionInContext: false,
    },
    { ...skill, id: "gone", name: "Gone", tokens: 60, inContext: false },
  ]);
  const html = renderNodes([retainedSection(staying, { supported: true })]);

  assert.match(
    html,
    /A new session would clear an estimated 155 tokens from these items\./,
  );
  assert.match(html, /skill: Guide<\/strong><p>about 120 tokens \(estimate\)/);
  assert.match(html, /tool: Lookup<\/strong><p>about 35 tokens \(estimate\)/);
  assert.doesNotMatch(html, /Unused|Gone/);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.match(html, /The new session starts without this conversation\./);
});

test("reloading a skill reduces the retained total without changing the displayed score", () => {
  const warning = {
    score: "12.5",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
    note: null,
    confirm: "none",
  };
  function display(loaded) {
    const guide = { ...skill, loaded };
    const staying = findRetained([guide, tool]);
    const view = loadedItemsView(
      { loaded: loaded ? [guide] : [], staying, warning },
      undefined,
      { supported: true },
    );
    return renderNodes(view.body);
  }

  const before = display(false);
  const after = display(true);
  assert.match(before, /clear an estimated 155 tokens/);
  assert.match(after, /clear an estimated 35 tokens/);
  assert.doesNotMatch(after, /155 tokens/);
  assert.match(after, /Unload Guide/);
  for (const html of [before, after]) {
    assert.match(html, /Good<\/strong> 12\.5<\/p>/);
    assert.match(html, /still count in the load score/);
  }
});

test("zero retained tokens still show the manual instructions until the last row leaves", () => {
  const manual = {
    supported: false,
    reason: "Session control is unavailable.",
  };
  const emptySkill = { ...skill, tokens: 0 };
  const html = renderNodes([
    retainedSection(findRetained([emptySkill]), manual),
  ]);

  assert.match(html, /clear an estimated 0 tokens/);
  assert.match(html, /about 0 tokens \(estimate\)/);
  assert.match(html, /Session control is unavailable\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<form|<button|value="new-session"/);

  const none = findRetained([{ ...emptySkill, loaded: true }]);
  assert.equal(retainedSection(none, manual), null);
});
