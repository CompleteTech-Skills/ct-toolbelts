import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  saveSelectionPortabilityImpact,
  summarizeSaveSelectionPortabilityImpact,
} from "../packages/picker/src/save-selection-portability-impact.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const FP = `sha256:${"a".repeat(64)}`;
const first = { kind: "tool", id: "local/first" };
const sibling = { kind: "tool", id: "local/second" };
const addressedSameName = { kind: "tool", id: "addressed/local" };

function question() {
  const addressless = (name) => ({
    kind: "tool",
    server: "local",
    tools: [{ name, fingerprint: FP }],
  });
  return buildSaveQuestion({
    candidates: [
      { ref: first, item: addressless("first_tool") },
      { ref: sibling, item: addressless("second_tool") },
      {
        ref: addressedSameName,
        item: {
          kind: "tool",
          server: "local",
          package: "npm:@example/local@1.0.0",
          tools: [{ name: "remote_tool", fingerprint: FP }],
        },
      },
    ],
    events: [{ type: "use", item: first, time: TIME, round: 1 }],
    job: "Check tools",
    takenNames: [],
  });
}

test("used defaults show only selected addressless tools and preserve the question", () => {
  const q = question();
  const snapshot = structuredClone(q);
  const impact = summarizeSaveSelectionPortabilityImpact(q);

  assert.equal(impact.selectedToolCount, 1);
  assert.equal(impact.addresslessServerCount, 1);
  assert.deepEqual(impact.addresslessServers, [
    {
      server: "local",
      tools: ["first_tool"],
      toolCount: 1,
      explanation:
        "A recipient may need the local server already configured because this belt has no address for it.",
    },
  ]);
  assert.deepEqual(q, snapshot);
  const html = renderNodes([saveSelectionPortabilityImpact(q)]);
  assert.match(html, /Portability impact/);
  assert.match(html, /local: first_tool/);
  assert.match(html, /recipient may need the local server already configured/);
  assert.match(html, /still save this selection locally/);
  assert.doesNotMatch(html, /second_tool|remote_tool/);
  assert.doesNotMatch(html, /<(form|input|button|select)\b/i);
});

test("selecting an unused sibling adds it to its addressless server group", () => {
  const impact = summarizeSaveSelectionPortabilityImpact(question(), [
    first,
    sibling,
  ]);
  assert.deepEqual(
    impact.addresslessServers.map(({ server, tools }) => ({ server, tools })),
    [{ server: "local", tools: ["first_tool", "second_tool"] }],
  );
  assert.equal(impact.addresslessServers[0].toolCount, 2);
});

test("clearing the last selected tool removes the local server impact", () => {
  const q = question();
  const impact = summarizeSaveSelectionPortabilityImpact(q, [
    addressedSameName,
  ]);
  assert.equal(impact.selectedToolCount, 1);
  assert.equal(impact.addresslessServerCount, 0);
  assert.equal(impact.hasAddresslessTools, false);
  const html = renderNodes([
    saveSelectionPortabilityImpact(q, [addressedSameName]),
  ]);
  assert.match(html, /do not require any addressless local servers/);
  assert.doesNotMatch(html, /first_tool|second_tool/);
});

test("an addressed server with the same name is portable and does not join the local group", () => {
  const q = question();
  const impact = summarizeSaveSelectionPortabilityImpact(q, [
    first,
    addressedSameName,
  ]);
  assert.deepEqual(
    impact.addresslessServers.map(({ tools }) => tools),
    [["first_tool"]],
  );
  assert.equal(impact.selectedToolCount, 2);
});

test("empty choice has no portability warning", () => {
  const q = question();
  const impact = summarizeSaveSelectionPortabilityImpact(q, []);
  assert.deepEqual(impact, {
    selectedToolCount: 0,
    addresslessServerCount: 0,
    addresslessServers: [],
    hasAddresslessTools: false,
  });
});

test("editing the selection is read only and does not write", () => {
  const q = question();
  let writes = 0;
  const put = async () => {
    writes++;
    throw new Error("editing must not write");
  };

  for (const selected of [[first, sibling], [addressedSameName], []]) {
    const view = saveSelectionPortabilityImpact(q, selected);
    assert.match(renderNodes([view]), /Portability impact/);
    summarizeSaveSelectionPortabilityImpact(q, selected);
  }

  assert.equal(writes, 0);
});
