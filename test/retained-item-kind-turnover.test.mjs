import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { compareRetained } from "../packages/picker/src/retained-session-before-after.ts";

const sessionItem = (id, kind, tokens, overrides = {}) => ({
  id,
  kind,
  name: "shared-name",
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("retained skill and same-name tool turn over by ID across session snapshots", () => {
  const newSession = { supported: true };
  const skillId = "session-a:skill:shared-name";
  const toolId = "session-a:tool:shared-name";
  const unseenToolId = "session-a:tool:unseen-definition";

  const firstSnapshot = [
    sessionItem(skillId, "skill", 640),
    sessionItem(toolId, "tool", 240, { loaded: true }),
    sessionItem(unseenToolId, "tool", 900, {
      definitionInContext: false,
    }),
  ];
  const firstRetained = findRetained(firstSnapshot);
  assert.deepEqual(
    firstRetained.map(({ id, kind, tokens }) => [id, kind, tokens]),
    [[skillId, "skill", 640]],
  );

  const firstSection = retainedSection(firstRetained, newSession);
  assert.ok(firstSection);
  const firstHtml = renderNodes([firstSection]);
  assert.match(firstHtml, /skill: shared-name/);
  assert.match(firstHtml, /about 640 tokens \(estimate\)/);
  assert.equal(countOccurrences(firstHtml, 'value="new-session"'), 1);
  assert.equal(
    retainedAnnouncement(firstRetained),
    "Still in the conversation: skill shared-name. These unloaded items still use context and count in the load score.",
  );

  const secondSnapshot = [
    sessionItem(skillId, "skill", 640),
    sessionItem(toolId, "tool", 240),
    sessionItem(unseenToolId, "tool", 900, {
      definitionInContext: false,
    }),
  ];
  const secondRetained = findRetained(secondSnapshot);
  assert.deepEqual(
    secondRetained.map(({ id, kind, tokens }) => [id, kind, tokens]),
    [
      [skillId, "skill", 640],
      [toolId, "tool", 240],
    ],
  );
  const turnover = compareRetained(
    firstRetained,
    secondRetained,
    secondSnapshot,
  );
  assert.deepEqual(
    turnover.added.map(({ id }) => id),
    [toolId],
  );
  assert.deepEqual(turnover.departed, []);

  const secondSection = retainedSection(secondRetained, newSession);
  assert.ok(secondSection);
  const secondHtml = renderNodes([secondSection]);
  assert.match(secondHtml, /skill: shared-name/);
  assert.match(secondHtml, /tool: shared-name/);
  assert.match(secondHtml, /about 640 tokens \(estimate\)/);
  assert.match(secondHtml, /about 240 tokens \(estimate\)/);
  assert.equal(countOccurrences(secondHtml, 'value="new-session"'), 1);
  assert.equal(
    retainedAnnouncement(secondRetained),
    "Still in the conversation: skill shared-name, tool shared-name. These unloaded items still use context and count in the load score.",
  );

  const thirdSnapshot = [
    sessionItem(skillId, "skill", 640, { inContext: false }),
    sessionItem(toolId, "tool", 240),
    sessionItem(unseenToolId, "tool", 900, {
      definitionInContext: false,
    }),
  ];
  const thirdRetained = findRetained(thirdSnapshot);
  assert.deepEqual(
    thirdRetained.map(({ id, kind, tokens }) => [id, kind, tokens]),
    [[toolId, "tool", 240]],
  );
  const skillCleared = compareRetained(
    secondRetained,
    thirdRetained,
    thirdSnapshot,
  );
  assert.deepEqual(
    skillCleared.stayed.map(({ id }) => id),
    [toolId],
  );
  assert.deepEqual(
    skillCleared.departed.map(({ item, reason }) => [item.id, reason]),
    [[skillId, "left-context"]],
  );

  const thirdSection = retainedSection(thirdRetained, newSession);
  assert.ok(thirdSection);
  const thirdHtml = renderNodes([thirdSection]);
  assert.match(thirdHtml, /tool: shared-name/);
  assert.doesNotMatch(thirdHtml, /skill: shared-name/);
  assert.match(thirdHtml, /about 240 tokens \(estimate\)/);
  assert.equal(countOccurrences(thirdHtml, 'value="new-session"'), 1);
  assert.equal(
    retainedAnnouncement(thirdRetained),
    "Still in the conversation: tool shared-name. These unloaded items still use context and count in the load score.",
  );

  const emptySnapshot = [
    sessionItem(skillId, "skill", 640, { inContext: false }),
    sessionItem(toolId, "tool", 240, { inContext: false }),
    sessionItem(unseenToolId, "tool", 900, {
      definitionInContext: false,
    }),
  ];
  const emptyRetained = findRetained(emptySnapshot);
  assert.deepEqual(emptyRetained, []);
  assert.equal(retainedSection(emptyRetained, newSession), null);
  assert.equal(retainedAnnouncement(emptyRetained), null);
});
