import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  loadedItemsView,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { pickerAccessibleNameReferenceProblems } from "../packages/picker/src/picker-accessible-name-references.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { auditPickerVisibleLabels } from "../packages/picker/src/picker-visible-label-audit.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const href = "https://example.com/guide";

test("allows distinguishing context around the full label across inline markup", () => {
  const picker = view(
    el(
      "button",
      { "aria-label": "  Result 2, UNLOAD\t  tool  Atlas " },
      "Un",
      el("strong", {}, "load ", el("em", {}, "tool")),
      "\r\nAtlas",
    ),
    el(
      "a",
      { href, "aria-label": "Read guide in a new window" },
      "Read",
      el("br", {}),
      "guide",
      el("span", { "aria-hidden": "true" }, " ↗"),
      el("span", { hidden: true }, "Opens separately"),
    ),
  );
  assert.deepEqual(auditPickerVisibleLabels(picker), []);
});

test("reports reordered and interrupted labels with the control and both texts", () => {
  const picker = view(
    el(
      "section",
      {},
      el(
        "button",
        { id: "save", "aria-label": "  Belt\nSave " },
        el("strong", {}, "Save\t"),
        el("span", {}, "belt"),
      ),
      el(
        "A",
        { href, "ARIA-LABEL": "Read the guide" },
        "Read ",
        el("em", {}, "guide"),
      ),
    ),
  );
  const before = structuredClone(picker);
  assert.deepEqual(auditPickerVisibleLabels(picker), [
    {
      rule: "label-in-name",
      control: "button#save",
      source: "aria-label",
      visibleText: "Save belt",
      accessibleName: "Belt Save",
    },
    {
      rule: "label-in-name",
      control: "a at body[0].children[1]",
      source: "aria-label",
      visibleText: "Read guide",
      accessibleName: "Read the guide",
    },
  ]);
  assert.deepEqual(picker, before);
});

test("uses aria-labelledby in reference order ahead of aria-label, including forward references", () => {
  const picker = view(
    el(
      "button",
      { "aria-labelledby": " verb\titem\ncontext ", "aria-label": "Other" },
      "View belt",
    ),
    el(
      "a",
      {
        id: "open",
        href,
        "aria-labelledby": "item verb",
        "aria-label": "View belt",
      },
      "View belt",
    ),
    el("span", { id: "context" }, "Atlas"),
    el(
      "span",
      { id: "item" },
      el("em", {}, "be"),
      "lt",
      el("span", { hidden: true }, " draft"),
    ),
    el("span", { id: "verb" }, el("strong", {}, " View  ")),
  );
  assert.deepEqual(auditPickerVisibleLabels(picker), [
    {
      rule: "label-in-name",
      control: "a#open",
      source: "aria-labelledby",
      visibleText: "View belt",
      accessibleName: "belt View",
    },
  ]);
});

test("leaves missing, ambiguous and unsupported references to the existing checks", () => {
  const picker = view(
    el("span", { id: "verb" }, "Choose"),
    el("span", { id: "copy" }, "First"),
    el("span", { id: "copy" }, "Second"),
    el("div", { hidden: true }, el("span", { id: "hidden" }, "Other")),
    el("button", { "aria-labelledby": "verb missing" }, "Choose selected"),
    el("a", { href, "aria-labelledby": "copy" }, "Read guide"),
    el("button", { "aria-labelledby": "hidden" }, "Save"),
  );
  assert.deepEqual(auditPickerVisibleLabels(picker), []);
  assert.ok(
    accessibilityProblems(picker).some(
      ({ rule, message }) =>
        rule === "reference" && message.includes('"missing"'),
    ),
  );
  const problems = pickerAccessibleNameReferenceProblems(picker.body);
  assert.ok(
    problems.some(({ message }) => message.includes('ambiguous id "copy"')),
  );
  assert.ok(problems.some(({ rule }) => rule === "unsupported"));
});

test("limits comparisons to visible buttons and links with text and an explicit name", () => {
  const picker = view(
    el("button", {}, "Search"),
    el("button", { "aria-label": "  " }, "Search"),
    el(
      "button",
      { "aria-label": "Close" },
      " ",
      el("span", { hidden: true }, "Dismiss"),
    ),
    el("button", { hidden: true, "aria-label": "Archive" }, "Save"),
    el(
      "div",
      { hidden: true },
      el("a", { href, "aria-label": "Open" }, "Details"),
    ),
    el("a", { "aria-label": "Placeholder" }, "Details"),
    el("a", { href, "aria-describedby": "hint" }, "Details"),
    el("p", { id: "hint", "aria-label": "Help" }, "More information"),
    el("select", { "aria-label": "Mode" }, el("option", {}, "All")),
  );
  assert.deepEqual(auditPickerVisibleLabels(picker), []);
});

function withButtonName(picker, id, attrs) {
  const copy = structuredClone(picker);
  function visit(nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "button" && node.attrs.id === id) {
        Object.assign(node.attrs, attrs);
        return true;
      }
      if (visit(node.children)) return true;
    }
    return false;
  }
  assert.ok(visit(copy.body), `Expected a button with id ${id}`);
  return copy;
}

test("checks a real search result when its name loses the visible action", () => {
  const picker = searchView({
    state: "results",
    text: "atlas",
    rows: [
      {
        id: "atlas",
        kind: "belt",
        name: "Atlas",
        provider: null,
        sources: ["local"],
        trust: "unknown",
        scores: [],
      },
    ],
    skipped: [],
  });
  assert.deepEqual(auditPickerVisibleLabels(picker), []);
  const changed = withButtonName(picker, "view-belt-0", {
    "aria-labelledby": "result-name-0",
  });
  assert.deepEqual(auditPickerVisibleLabels(changed), [
    {
      rule: "label-in-name",
      control: "button#view-belt-0",
      source: "aria-labelledby",
      visibleText: "View belt: Atlas",
      accessibleName: "Atlas",
    },
  ]);
});

test("distinguishes real unload buttons for a skill and tool with the same name", () => {
  const picker = loadedItemsView({
    loaded: [
      { id: "one", kind: "tool", name: "Atlas", tokens: 10 },
      { id: "two", kind: "skill", name: "Atlas", tokens: 20 },
    ],
    staying: [],
    warning: {
      score: "5",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
      confirm: "none",
    },
  });
  assert.deepEqual(auditPickerVisibleLabels(picker), []);
  const id = unloadControlId("one");
  const named = withButtonName(picker, id, {
    "aria-label": "Unload tool Atlas from this session",
  });
  assert.deepEqual(auditPickerVisibleLabels(named), []);
  const changed = withButtonName(named, id, {
    "aria-label": "Unload skill Atlas",
  });
  assert.deepEqual(auditPickerVisibleLabels(changed), [
    {
      rule: "label-in-name",
      control: `button#${id}`,
      source: "aria-label",
      visibleText: "Unload tool Atlas",
      accessibleName: "Unload skill Atlas",
    },
  ]);
});
