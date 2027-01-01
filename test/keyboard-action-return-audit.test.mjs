import assert from "node:assert/strict";
import test from "node:test";
import { auditKeyboardActionReturn } from "../packages/picker/src/keyboard-action-return-audit.ts";
import { el, renderPage } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const item = (id, name) => ({
  id,
  kind: "skill",
  name,
  provider: null,
  sources: ["local"],
  trust: "local",
  scores: [],
});
const results = (...rows) =>
  searchView({ state: "results", text: "lint", rows, skipped: [] });
const destination = "result-item-0";

test("flags a stable checkbox ID that now selects a different reordered result", () => {
  const before = results(
    item("first", "First lint skill"),
    item("second", "Second lint skill"),
  );
  const after = results(
    item("second", "Second lint skill"),
    item("first", "First lint skill"),
  );
  const audit = auditKeyboardActionReturn(before, after, destination);

  assert.equal(audit.outcome, "action-changed");
  assert.equal(audit.oldControl?.label, "Select First lint skill");
  assert.equal(audit.newControl?.label, "Select Second lint skill");
  assert.equal(audit.oldControl?.position, 3);
  assert.equal(audit.newControl?.position, 3);
  assert.match(
    audit.message,
    /position 3 became "Select Second lint skill" at keyboard position 3/,
  );
  assert.match(renderPage(after), /id="result-item-0"/);
});

test("ignores edited descriptive text when the same item remains behind the control", () => {
  const before = results(item("stable-item", "Old descriptive name"));
  const after = results(item("stable-item", "New descriptive name"));
  const audit = auditKeyboardActionReturn(before, after, destination);

  assert.equal(audit.outcome, "same-action");
  assert.equal(audit.oldControl?.label, "Select Old descriptive name");
  assert.equal(audit.newControl?.label, "Select New descriptive name");
  assert.doesNotMatch(JSON.stringify(audit), /stable-item/);
});

test("reports the deliberate heading fallback when a fieldset disables the returning control", () => {
  const before = results(item("stable-item", "Stable skill"));
  const after = structuredClone(before);
  const formIndex = after.body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "pick-items-form",
  );
  const form = after.body[formIndex];
  const checkboxIndex = before.body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "search-results",
  );
  const list = after.body[checkboxIndex];
  const row = list.children[0];
  const wrap = (node) =>
    typeof node === "string"
      ? node
      : node.attrs.id === destination
        ? el("fieldset", { disabled: true }, node)
        : { ...node, children: node.children.map(wrap) };
  after.body[checkboxIndex] = { ...list, children: [wrap(row)] };
  after.body[formIndex] = form;

  const audit = auditKeyboardActionReturn(before, after, destination);
  assert.equal(audit.outcome, "heading-fallback");
  assert.equal(audit.focus.after, "disabled-fieldset");
  assert.deepEqual(audit.focus.destination, {
    kind: "heading",
    title: after.title,
    tabindex: -1,
  });
  assert.match(renderPage(after), /<h1 tabindex="-1">/);
});

test("reports a heading fallback when the result is absent after redraw", () => {
  const before = results(item("stable-item", "Stable skill"));
  const after = results();
  const audit = auditKeyboardActionReturn(before, after, destination);

  assert.equal(audit.outcome, "heading-fallback");
  assert.equal(audit.focus.after, "missing");
  assert.equal(audit.oldControl?.label, "Select Stable skill");
  assert.equal(audit.newControl, null);
});
