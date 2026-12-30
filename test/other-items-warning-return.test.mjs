import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createWarningConfirmationReview } from "../packages/picker/src/warning-confirmation-review.ts";

const proposal = {
  proposalId: "warning-return-1",
  items: [
    { id: "selected-tool", kind: "tool", name: "Shared display name" },
    { id: "selected-skill", kind: "skill", name: "Selected skill" },
    { id: "managed-tool", kind: "tool", name: "Tool Belts item" },
  ],
};

const options = { estimate: false, personPresent: true };
const score = calculateLoadScore({
  items: [
    { kind: "tool", tokens: 12_400, loaded: true },
    { kind: "skill", tokens: 2_600, loaded: true },
    { kind: "tool", tokens: 700, loaded: true },
  ],
  totalContext: 20_000,
});

const loadedSnapshot = {
  loaded: [
    {
      id: "selected-tool",
      kind: "tool",
      name: "Shared display name",
      tokens: 12_400,
    },
    {
      id: "selected-skill",
      kind: "skill",
      name: "Selected skill",
      tokens: 2_600,
    },
    { id: "managed-tool", kind: "tool", name: "Tool Belts item", tokens: 700 },
  ],
  staying: [],
};

const reports = [
  { supported: false, reason: "synthetic adapter report unavailable" },
  {
    supported: true,
    items: [
      { kind: "tool", name: "Shared display name", tokens: 900 },
      { kind: "skill", name: "Outside skill", tokens: 300 },
      { kind: "tool", name: "Tool Belts item", tokens: 700 },
    ],
  },
  { supported: true, items: [] },
];

function formDetails(view) {
  const forms = [];
  function visit(node) {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const values = {};
      for (const child of node.children) {
        if (typeof child !== "string" && child.tag === "input") {
          values[child.attrs.name] = child.attrs.value;
        }
      }
      forms.push(values);
    }
    for (const child of node.children) visit(child);
  }
  for (const node of view.body) visit(node);
  return forms;
}

function inventorySectionHtml(view) {
  const section = view.body.find(
    (node) =>
      typeof node !== "string" &&
      node.tag === "section" &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "h2" &&
          child.children[0] === "Not loaded by Tool Belts",
      ),
  );
  assert.ok(section);
  return renderNodes([section]);
}

test("warning return keeps the proposal review and unload choices stable as inventory arrives", () => {
  const review = createWarningConfirmationReview({ proposal, score, options });
  const views = reports.map((report) =>
    loadedItemsWithOtherView(
      { ...loadedSnapshot, warning: review.warning },
      report,
    ),
  );
  const rendered = views.map((view) => renderNodes(view.body));
  const forms = views.map(formDetails);
  const warningReviewHtml = renderNodes(review.view.body);

  assert.equal(review.warning.level, "strong-warning");
  assert.equal(review.warning.confirm, "click");
  assert.match(warningReviewHtml, /Strong warning/);
  assert.match(
    warningReviewHtml,
    new RegExp(`<dd>${review.warning.score}</dd>`),
  );
  assert.deepEqual(forms[0], forms[1]);
  assert.deepEqual(forms[1], forms[2]);
  assert.equal(forms[0].length, 3);
  assert.deepEqual(
    forms[0].map((form) => form.action),
    ["unload", "unload", "unload"],
  );
  assert.deepEqual(
    forms[0].map((form) => form.item),
    ["selected-tool", "selected-skill", "managed-tool"],
  );

  for (const html of rendered) {
    assert.match(html, /Strong warning/);
    assert.match(html, new RegExp(`\\b${review.warning.score}\\b`));
    assert.match(html, /Unload Shared display name/);
    assert.match(html, /Unload Selected skill/);
    assert.match(html, /Unload Tool Belts item/);
  }

  assert.match(
    inventorySectionHtml(views[0]),
    /synthetic adapter report unavailable/,
  );
  assert.match(inventorySectionHtml(views[1]), /1 item: about 300 tokens/);
  assert.match(inventorySectionHtml(views[1]), /skill Outside skill/);
  assert.doesNotMatch(
    inventorySectionHtml(views[1]),
    /tool Shared display name/,
  );
  assert.doesNotMatch(inventorySectionHtml(views[1]), /Tool Belts item/);
  assert.match(inventorySectionHtml(views[2]), /None reported/);

  for (const view of views) {
    assert.deepEqual(view.body[0], views[0].body[0]);
  }
});
