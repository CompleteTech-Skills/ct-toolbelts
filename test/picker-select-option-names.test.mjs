import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { indexFilterView } from "../packages/picker/src/index-filters.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

test("index filters accept Any with an empty value and flag a blank type choice", () => {
  const filters = indexFilterView([], { kind: "tool" });
  assert.deepEqual(accessibilityProblems(filters), []);

  const form = filters.body[0];
  const selects = form.children.flatMap((child) =>
    child.tag === "label"
      ? child.children.filter((node) => node.tag === "select")
      : [],
  );
  assert.equal(selects.length, 3);
  for (const select of selects) {
    assert.deepEqual(select.children[0], el("option", { value: "" }, "Any"));
  }

  const kind = selects.find((select) => select.attrs.name === "kind");
  const tool = kind.children.find((option) => option.attrs.value === "tool");
  tool.children = [" \t "];
  assert.deepEqual(accessibilityProblems(filters), [
    {
      rule: "name",
      message: 'select 3 [name="kind"] option 3 needs a readable name.',
    },
  ]);
});

test("identical values and control names in separate forms keep independent option positions", () => {
  const form = (first, second) =>
    el(
      "form",
      {},
      el(
        "label",
        {},
        "Mode",
        el(
          "select",
          { name: "mode" },
          el("option", { value: "same" }, first),
          "\n",
          el("option", { value: "same" }, second),
        ),
      ),
    );
  const candidate = view(
    form("Basic", ""),
    form(" \n\t", ""),
    form("Basic", "Advanced"),
  );
  assert.deepEqual(accessibilityProblems(candidate), [
    {
      rule: "name",
      message: 'select 1 [name="mode"] option 2 needs a readable name.',
    },
    {
      rule: "name",
      message: 'select 2 [name="mode"] option 1 needs a readable name.',
    },
    {
      rule: "name",
      message: 'select 2 [name="mode"] option 2 needs a readable name.',
    },
  ]);
});

test("options accept text, label, aria-label or readable referenced text", () => {
  const candidate = view(
    el("label", { for: "sort" }, "Sort by"),
    el(
      "SELECT",
      { id: "sort" },
      el("option", {}, "  Date  "),
      el("OPTION", { LABEL: "Title" }),
      el("option", { "aria-label": "Author" }, "\n"),
      el("option", { "aria-labelledby": "blank size" }),
      el("option", {
        label: "  ",
        "aria-label": "\t",
        "aria-labelledby": "blank",
      }),
      el("option", { "aria-labelledby": "missing", value: "type" }),
    ),
    el("span", { id: "blank" }, " "),
    el("span", { id: "size" }, "Size"),
  );
  assert.deepEqual(accessibilityProblems(candidate), [
    { rule: "name", message: "select 1 #sort option 5 needs a readable name." },
    { rule: "name", message: "select 1 #sort option 6 needs a readable name." },
    {
      rule: "reference",
      message: 'aria-labelledby refers to missing id "missing".',
    },
  ]);
});

test("unavailable options keep their positions but need no selectable name", () => {
  const candidate = view(
    el(
      "select",
      { "aria-label": "Mode" },
      el("option", { disabled: true }),
      el("option", { hidden: true }),
      el("option", { value: "" }),
    ),
    el("select", { "aria-label": "Locked", disabled: true }, el("option", {})),
    el(
      "fieldset",
      { disabled: true },
      el("select", { "aria-label": "Locked group" }, el("option", {})),
    ),
    el(
      "div",
      { inert: true },
      el("select", { "aria-label": "Inactive" }, el("option", {})),
    ),
  );
  assert.deepEqual(accessibilityProblems(candidate), [
    {
      rule: "name",
      message: 'select 1 "Mode" option 3 needs a readable name.',
    },
  ]);
});

test("a missing option name preserves select label and keyboard findings", () => {
  const candidate = view(el("select", { tabindex: "-1" }, el("option", {})));
  assert.deepEqual(accessibilityProblems(candidate), [
    {
      rule: "label",
      message: "select needs a visible label or a non-empty aria-label.",
    },
    {
      rule: "keyboard",
      message: "Enabled select must not use negative tabindex.",
    },
    { rule: "name", message: "select 1 option 1 needs a readable name." },
  ]);
});
