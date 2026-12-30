import test from "node:test";
import assert from "node:assert/strict";
import {
  accessibilityProblems,
  announceResults,
  announceScoreChange,
  contrastRatio,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import {
  el,
  PICKER_COLOURS,
  PICKER_STYLE,
} from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const rules = (candidate) =>
  accessibilityProblems(candidate).map(({ rule }) => rule);

test("checks accessible names on buttons and links", () => {
  assert.deepEqual(rules(view(el("button", {}))), ["name"]);
  assert.deepEqual(
    rules(
      view(
        el("button", { "aria-label": "Save" }),
        el("a", { href: "https://example.com" }, "Continue"),
      ),
    ),
    [],
  );
});

test("checks labels for inputs and selects while allowing hidden inputs", () => {
  assert.deepEqual(
    rules(view(el("input", { id: "choice" }), el("select", {}))),
    ["label", "label"],
  );
  assert.deepEqual(
    rules(
      view(
        el("label", { for: "choice" }, "Choice", el("input", { id: "choice" })),
        el("label", {}, "Mode", el("select", {})),
        el("input", { type: "hidden" }),
        el("input", { "aria-label": "Search" }),
      ),
    ),
    [],
  );
  assert.deepEqual(
    rules(
      view(
        el("input", { id: "first", "aria-label": "First" }),
        el("label", { for: "first" }, "First", el("input", { id: "second" })),
      ),
    ),
    ["label"],
  );
});

test("checks keyboard order and native roles", () => {
  assert.deepEqual(
    rules(
      view(
        el("div", { tabindex: "2" }),
        el("span", { role: "button" }),
        el("span", { role: "link" }),
      ),
    ),
    ["keyboard", "keyboard", "keyboard"],
  );
  assert.deepEqual(
    rules(
      view(
        el("button", { tabindex: "0" }, "Save"),
        el("a", { href: "https://example.com" }, "Continue"),
      ),
    ),
    [],
  );
  assert.deepEqual(rules(view(el("a", { role: "link" }, "Continue"))), [
    "keyboard",
  ]);
});

test("checks heading order", () => {
  assert.deepEqual(
    rules(
      view(
        el("h2", {}, "Section"),
        el("h3", {}, "Detail"),
        el("h2", {}, "Next"),
      ),
    ),
    [],
  );
  assert.deepEqual(
    rules(
      view(
        el("h1", {}, "Unexpected"),
        el("h2", {}, "Section"),
        el("h4", {}, "Skipped"),
      ),
    ),
    ["heading", "heading"],
  );
});

test("checks duplicate ids", () => {
  assert.deepEqual(
    rules(
      view(el("p", { id: "one" }, "First"), el("p", { id: "two" }, "Second")),
    ),
    [],
  );
  assert.deepEqual(
    rules(view(el("p", { id: "same" }), el("span", { id: "same" }))),
    ["duplicate-id"],
  );
  assert.deepEqual(
    rules(view(el("p", { id: "main" }), el("p", { id: "announcement" }))),
    ["duplicate-id", "duplicate-id"],
  );
});

test("checks named radio groups have a fieldset legend", () => {
  assert.deepEqual(
    rules(
      view(
        el("input", { type: "radio", name: "size", "aria-label": "Small" }),
        el("input", { type: "radio", name: "size", "aria-label": "Large" }),
      ),
    ),
    ["group"],
  );
  assert.deepEqual(
    rules(
      view(
        el(
          "fieldset",
          {},
          el("legend", {}, "Size"),
          el(
            "label",
            {},
            "Small",
            el("input", { type: "radio", name: "size" }),
          ),
          el(
            "label",
            {},
            "Large",
            el("input", { type: "radio", name: "size" }),
          ),
        ),
      ),
    ),
    [],
  );
  const radioForm = (label) =>
    el(
      "form",
      {},
      el(
        "fieldset",
        {},
        el("legend", {}, label),
        el("label", {}, "Yes", el("input", { type: "radio", name: "choice" })),
        el("label", {}, "No", el("input", { type: "radio", name: "choice" })),
      ),
    );
  assert.deepEqual(rules(view(radioForm("First"), radioForm("Second"))), []);
});

test("checks for, aria-describedby, and aria-labelledby references", () => {
  assert.deepEqual(
    rules(
      view(
        el("label", { for: "missing" }, "Name"),
        el("p", { "aria-describedby": "gone" }),
        el("p", { "aria-labelledby": "also-gone" }),
      ),
    ),
    ["reference", "reference", "reference"],
  );
  assert.deepEqual(
    rules(
      view(
        el("label", { for: "field" }, "Name"),
        el("input", { id: "field", "aria-describedby": "help" }),
        el("span", { id: "help" }, "Help"),
        el("p", { id: "title" }, "Title"),
        el("div", { "aria-labelledby": "title help" }),
      ),
    ),
    [],
  );
});

test("calculates WCAG contrast without rounding and validates hex input", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(meetsContrast("#777777", "#ffffff", "text"), false);
  assert.equal(meetsContrast("#777777", "#ffffff", "control"), true);
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      colour.name,
    );
  }
  assert.throws(() => contrastRatio("#fff", "#ffffff"), TypeError);
  assert.throws(() => contrastRatio("white", "#ffffff"), TypeError);
});

test("picker styles keep a visible focus outline", () => {
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline\s*:/s);
  assert.doesNotMatch(PICKER_STYLE, /outline\s*:\s*none\b/i);
});

test("announces zero, one, and many results with matching plurals", () => {
  assert.equal(announceResults(0, 0), "0 results found; 0 items skipped.");
  assert.equal(announceResults(1, 1), "1 result found; 1 item skipped.");
  assert.equal(announceResults(3, 2), "3 results found; 2 items skipped.");
});

test("announces meaningful score changes and stays silent when unchanged", () => {
  const warning = {
    score: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    note: null,
    confirm: "none",
  };
  assert.equal(announceScoreChange(warning, { ...warning }), null);
  assert.equal(
    announceScoreChange(null, warning),
    "Load score 25 Warning Results may suffer with this much loaded.",
  );
  assert.match(
    announceScoreChange(warning, {
      ...warning,
      note: "Estimate: the agent did not report its context size.",
    }),
    /Estimate: the agent did not report its context size\./,
  );
  assert.match(
    announceScoreChange(warning, { ...warning, score: "50" }),
    /^Load score 50 Warning/,
  );
});
