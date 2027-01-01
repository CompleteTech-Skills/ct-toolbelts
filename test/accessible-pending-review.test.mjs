import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  createPendingSelectionReturn,
} from "../packages/picker/src/pending-selection-return.ts";

function makeFixtureReader(initialEntries) {
  let entries = initialEntries.map((entry) => ({ ...entry }));
  return {
    setEntries(nextEntries) {
      entries = nextEntries.map((entry) => ({ ...entry }));
    },
    reader: {
      async list() {
        return entries.map((entry) => ({ ...entry }));
      },
    },
  };
}

function elements(nodes, predicate, result = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) result.push(node);
    elements(node.children, predicate, result);
  }
  return result;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertKeyboardView(view, expectedButtonNames, step) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: accessibility helpers`,
  );

  const buttons = elements(
    view.body,
    (node) => node.tag.toLowerCase() === "button",
  );
  assert.deepEqual(
    buttons.map(textOf),
    expectedButtonNames,
    `${step}: native buttons follow logical reading and tab order`,
  );
  for (const button of buttons) {
    assert.equal(
      button.attrs.tabindex,
      undefined,
      `${step}: native button stays in tab order`,
    );
    assert.ok(textOf(button).trim(), `${step}: button has an accessible name`);
  }

  const formControls = elements(view.body, (node) =>
    ["input", "select"].includes(node.tag.toLowerCase()),
  );
  for (const control of formControls) {
    const type = String(control.attrs.type ?? "").toLowerCase();
    if (type === "hidden") continue;
    const id = control.attrs.id;
    assert.ok(
      typeof control.attrs["aria-label"] === "string" ||
        (typeof id === "string" &&
          elements(
            view.body,
            (node) => node.tag.toLowerCase() === "label",
          ).some((label) => label.attrs.for === id && textOf(label))),
      `${step}: visible control has a label target`,
    );
  }
}

const sameNameFirst = {
  kind: "approval",
  itemId: "skill:writer-v1",
  itemName: "Writer Skill",
  version: "1.2.0",
  operation: "download",
  reason: "First version needs review",
  id: "request-first",
  askedAt: "2026-12-30T10:00:00.000Z",
  status: "waiting",
  answeredAt: null,
};

const sameNameSecond = {
  ...sameNameFirst,
  itemId: "skill:writer-v2",
  version: "1.3.0",
  operation: "load",
  reason: "Updated version needs review",
  id: "request-second",
  askedAt: "2026-12-30T10:05:00.000Z",
};

test("pending review stays keyboard-identifiable across open, return, removal, and empty queue", async () => {
  const fixture = makeFixtureReader([sameNameFirst, sameNameSecond]);
  const controller = createPendingSelectionReturn(fixture.reader);
  const openNames = [
    "Open review for download approval of Writer Skill 1.2.0",
    "Open review for load approval of Writer Skill 1.3.0",
    "Close without answering",
  ];

  const list = await controller.open();
  assert.equal(list.status, "list");
  assertKeyboardView(list.view, openNames, "two requests");
  const listText = renderNodes(list.view.body);
  assert.match(listText, /Unanswered requests: 2/);
  assert.ok(listText.indexOf("1.2.0") < listText.indexOf("1.3.0"));
  assert.match(
    list.view.announcement,
    /2 unanswered requests waiting for review\./,
  );

  // Native submit buttons are the tab stops; submit each in rendered order.
  const first = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [sameNameFirst.id],
  });
  assert.equal(first.status, "detail");
  assertKeyboardView(first.view, ["Back to pending requests"], "first detail");
  assert.match(renderNodes(first.view.body), /Writer Skill \(1\.2\.0\)/);

  const returned = await controller.select({
    action: [BACK_TO_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "list");
  assertKeyboardView(returned.view, openNames, "returned list");
  assert.match(
    returned.view.announcement,
    /2 unanswered requests waiting for review\./,
  );

  const second = await controller.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [sameNameSecond.id],
  });
  assert.equal(second.status, "detail");
  assertKeyboardView(
    second.view,
    ["Back to pending requests"],
    "second detail",
  );
  assert.match(renderNodes(second.view.body), /Writer Skill \(1\.3\.0\)/);

  fixture.setEntries([sameNameSecond]);
  const oneRemaining = await controller.returnToList();
  assert.equal(oneRemaining.status, "list");
  assertKeyboardView(
    oneRemaining.view,
    [
      "Open review for load approval of Writer Skill 1.3.0",
      "Close without answering",
    ],
    "one request",
  );
  assert.match(renderNodes(oneRemaining.view.body), /Unanswered requests: 1/);
  assert.match(
    oneRemaining.view.announcement,
    /1 unanswered request waiting for review\./,
  );
  assert.doesNotMatch(renderNodes(oneRemaining.view.body), /1\.2\.0/);

  fixture.setEntries([]);
  const empty = await controller.returnToList();
  assert.equal(empty.status, "list");
  assertKeyboardView(empty.view, [], "empty queue");
  assert.match(
    renderNodes(empty.view.body),
    /There are no unanswered requests waiting for your review\./,
  );
  assert.match(empty.view.announcement, /No unanswered requests waiting\./);
});
