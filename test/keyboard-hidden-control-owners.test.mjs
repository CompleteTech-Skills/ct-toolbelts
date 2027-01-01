import assert from "node:assert/strict";
import test from "node:test";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { el, renderUpdate } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Actions", body, announcement: null });
const submit = (label, attrs = {}) =>
  el("button", { type: "submit", ...attrs }, label);
const hidden = (name, value, attrs = {}) =>
  el("input", { type: "hidden", name, value, ...attrs });

test("external hidden fields belong to their actual form", () => {
  const form = (id, value) => el("form", { id }, hidden("action", "choose"));
  const tree = view(
    form("first", "unused"),
    form("second", "unused"),
    hidden("result", "item-a", { form: "first" }),
    hidden("result", "item-b", { form: "second" }),
    submit("Select result", { form: "first" }),
    submit("Select result", { form: "second" }),
  );

  assert.match(renderUpdate(tree).main, /form="first"/);
  assert.equal(findKeyboardActionAmbiguities(tree).length, 1);
});

test("an explicit form owner reassigns a nested hidden input", () => {
  const tree = view(
    el(
      "form",
      { id: "outer" },
      hidden("result", "outer-value", { form: "other" }),
      submit("Select result"),
    ),
    el(
      "form",
      { id: "other" },
      hidden("result", "other-value"),
      submit("Select result"),
    ),
  );

  assert.equal(findKeyboardActionAmbiguities(tree).length, 1);
});

test("a bare form attribute leaves a nested hidden input without an owner", () => {
  const tree = view(
    el(
      "form",
      { id: "first" },
      hidden("result", "same", { form: true }),
      submit("Select result"),
    ),
    el("form", { id: "second" }, submit("Select result")),
    hidden("result", "same", { form: "second" }),
  );

  assert.match(
    renderUpdate(tree).main,
    /<input type="hidden" name="result" value="same" form>/,
  );
  assert.equal(findKeyboardActionAmbiguities(tree).length, 1);
});

test("an empty form attribute does not match a form with an empty id", () => {
  const tree = view(
    el("form", { id: "" }, submit("Go")),
    el("form", { id: "second" }, hidden("result", "item"), submit("Go")),
    hidden("result", "item", { form: "" }),
  );

  assert.equal(findKeyboardActionAmbiguities(tree).length, 1);
});

test("an empty form attribute leaves an external submitter ownerless", () => {
  const tree = view(
    el("form", { id: "" }, submit("Go")),
    submit("Go", { form: "", name: "action", value: "external" }),
  );

  assert.deepEqual(findKeyboardActionAmbiguities(tree), []);
});

test("disabled fieldsets exclude hidden controls except inside their first legend", () => {
  const form = (id, ignored) =>
    el(
      "form",
      { id },
      el(
        "fieldset",
        { disabled: true },
        el("legend", {}, hidden("result", "same")),
        el("legend", {}, hidden("result", ignored)),
      ),
      submit("Select result"),
    );
  const tree = view(
    form("first", "different-a"),
    form("second", "different-b"),
  );

  assert.deepEqual(findKeyboardActionAmbiguities(tree), []);
});

test("repeated values retain order while distinct field names remain order independent", () => {
  const form = (id, children) =>
    el("form", { id }, ...children, submit("Select result"));
  const tree = view(
    form("first", [
      hidden("tag", "red"),
      hidden("tag", "blue"),
      hidden("scope", "all"),
    ]),
    form("second", [
      hidden("scope", "all"),
      hidden("tag", "blue"),
      hidden("tag", "red"),
    ]),
  );

  assert.equal(findKeyboardActionAmbiguities(tree).length, 1);
});

test("equal targets with reordered distinct names do not create a false positive", () => {
  const form = (children) =>
    el("form", {}, ...children, submit("Select result"));
  assert.deepEqual(
    findKeyboardActionAmbiguities(
      view(
        form([hidden("result", "same"), hidden("scope", "all")]),
        form([hidden("scope", "all"), hidden("result", "same")]),
      ),
    ),
    [],
  );
});
