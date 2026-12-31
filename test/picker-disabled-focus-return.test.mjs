import assert from "node:assert/strict";
import test from "node:test";
import { checkDisabledFocusReturn } from "../packages/picker/src/picker-disabled-focus-return.ts";
import { el, renderPage } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const loading = searchView({ state: "loading", text: "lint" });
const results = searchView({
  state: "results",
  text: "lint",
  rows: [
    {
      id: "lint",
      kind: "skill",
      name: "Lint",
      provider: null,
      sources: ["local"],
      trust: "local",
      scores: [],
    },
  ],
  skipped: [],
});

const submitId = "pick-items-submit";
const form = results.body.find((node) => node.attrs?.id === "pick-items-form");
const submit = form.children.find((node) => node.attrs?.id === submitId);

function replaceSubmit(replacement) {
  const updated = {
    ...form,
    children: form.children.map((node) =>
      node === submit ? replacement : node,
    ),
  };
  return {
    ...results,
    title: "Updated results",
    body: results.body.map((node) => (node === form ? updated : node)),
  };
}

test("the search field survives while the selection action disappears", () => {
  assert.deepEqual(checkDisabledFocusReturn(results, loading, "search-text"), {
    focusedId: "search-text",
    before: "focusable",
    after: "focusable",
    lookupFoundUnavailable: false,
    destination: { kind: "match", id: "search-text" },
  });
  assert.deepEqual(checkDisabledFocusReturn(results, loading, submitId), {
    focusedId: submitId,
    before: "focusable",
    after: "missing",
    lookupFoundUnavailable: false,
    destination: { kind: "heading", title: loading.title, tabindex: -1 },
  });
});

test("a disabled match needs the updated page heading until the button is restored", () => {
  const disabled = replaceSubmit({
    ...submit,
    attrs: { ...submit.attrs, disabled: "", tabindex: "0" },
  });
  assert.match(renderPage(disabled), /<h1 tabindex="-1">Updated results<\/h1>/);
  const original = structuredClone(disabled);
  assert.deepEqual(checkDisabledFocusReturn(results, disabled, submitId), {
    focusedId: submitId,
    before: "focusable",
    after: "disabled",
    lookupFoundUnavailable: true,
    destination: { kind: "heading", title: disabled.title, tabindex: -1 },
  });
  assert.deepEqual(checkDisabledFocusReturn(disabled, results, submitId), {
    focusedId: submitId,
    before: "disabled",
    after: "focusable",
    lookupFoundUnavailable: false,
    destination: { kind: "match", id: submitId },
  });
  assert.deepEqual(disabled, original);
});

const locked = (...children) => el("fieldset", { disabled: true }, ...children);
const legend = (...children) => el("legend", {}, ...children);

test("a fieldset needs tabindex for focus and loses focus inside a disabled fieldset", () => {
  const id = "settings";
  const settings = el("fieldset", { id, tabindex: "-1" }, legend("Settings"));
  const before = replaceSubmit(settings);
  const after = replaceSubmit(locked(settings));
  assert.deepEqual(checkDisabledFocusReturn(before, after, id), {
    focusedId: id,
    before: "focusable",
    after: "disabled-fieldset",
    lookupFoundUnavailable: true,
    destination: { kind: "heading", title: after.title, tabindex: -1 },
  });

  const plain = replaceSubmit(el("fieldset", { id }, legend("Settings")));
  assert.equal(
    checkDisabledFocusReturn(before, plain, id).after,
    "not-focusable",
  );
});

test("only the first direct legend exempts its descendants from that fieldset", () => {
  const inside = legend(el("span", {}, submit));
  const exempt = replaceSubmit(locked("Selection", inside));
  assert.equal(
    checkDisabledFocusReturn(results, exempt, submitId).after,
    "focusable",
  );

  for (const replacement of [
    locked(submit),
    locked(legend("Selection"), inside),
    locked(el("div", {}, inside)),
    locked(locked(inside)),
    locked(legend(locked(submit))),
  ]) {
    const updated = replaceSubmit(replacement);
    assert.deepEqual(checkDisabledFocusReturn(results, updated, submitId), {
      focusedId: submitId,
      before: "focusable",
      after: "disabled-fieldset",
      lookupFoundUnavailable: true,
      destination: { kind: "heading", title: updated.title, tabindex: -1 },
    });
  }
});

test("a first legend does not enable a directly disabled control", () => {
  for (const tag of ["input", "select", "button"]) {
    const control = el(tag, { id: submitId, disabled: "false" });
    const updated = replaceSubmit(locked(legend(control)));
    assert.equal(
      checkDisabledFocusReturn(results, updated, submitId).after,
      "disabled",
    );
  }
});

test("a heading with negative tabindex can receive programmatic focus inside a disabled fieldset", () => {
  const heading = el("h2", { id: submitId, tabindex: "-1" }, "Selection");
  const updated = replaceSubmit(locked(heading));
  const report = checkDisabledFocusReturn(results, updated, submitId);
  assert.equal(report.after, "focusable");
  assert.deepEqual(report.destination, { kind: "match", id: submitId });
});

test("lookup stops at the first exact ID even when that node cannot take focus", () => {
  for (const replacement of [
    el("h2", { id: submitId }, "Selection"),
    el("input", { id: submitId, type: "hidden", tabindex: "0" }),
    el("div", { hidden: true }, submit),
    el("div", { inert: "" }, submit),
    el("div", { "aria-hidden": "true" }, submit),
  ]) {
    const updated = replaceSubmit(el("div", {}, replacement, submit));
    const report = checkDisabledFocusReturn(results, updated, submitId);
    assert.equal(report.lookupFoundUnavailable, true);
    assert.equal(report.destination.kind, "heading");
  }
  for (const id of ["", submitId.toUpperCase()]) {
    const report = checkDisabledFocusReturn(results, results, id);
    assert.equal(report.before, "missing");
    assert.equal(report.after, "missing");
    assert.equal(report.lookupFoundUnavailable, false);
  }
});
