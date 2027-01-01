import test from "node:test";
import assert from "node:assert/strict";
import {
  pickerLabelInNameAudit,
  pickerLabelInNameProblems,
} from "../packages/picker/src/picker-label-in-name.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

const sampleWarning = {
  level: "medium",
  symbol: "!",
  label: "Medium load",
  score: 42,
  message: "Review selected items before loading.",
  note: null,
  confirm: "click",
};

test("representative search and belt views have no label-in-name mismatches", () => {
  const search = searchView({
    state: "results",
    text: "checks",
    rows: [
      {
        id: "belt-1",
        kind: "belt",
        name: "Site checks",
        description: "Check a small website before release.",
        provider: "example",
        sources: ["local"],
        trust: "reviewed",
        scores: [{ source: "local", label: "Match", value: 9, max: 10 }],
      },
      {
        id: "skill-1",
        kind: "skill",
        name: "Link audit",
        provider: "example",
        sources: ["local"],
        trust: "reviewed",
        scores: [],
      },
    ],
    skipped: [],
  });

  const belt = beltView({
    requestId: "req-1",
    name: "Site checks",
    description: "Check a small website before release.",
    items: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Link audit",
        provider: "example",
        trust: "reviewed",
        tokens: 300,
      },
    ],
    warning: sampleWarning,
  });

  const searchAudit = pickerLabelInNameAudit(search.body);
  assert.deepEqual(searchAudit.problems, []);
  assert.deepEqual(
    searchAudit.controls.map((control) => control.visibleText),
    ["Search", "View belt: Site checks", "Choose selected"],
  );

  const beltAudit = pickerLabelInNameAudit(belt.body);
  assert.deepEqual(beltAudit.problems, []);
  assert.deepEqual(
    beltAudit.controls.map((control) => control.visibleText),
    ["Update score", "Load"],
  );
});

test("allows repeated visible labels distinguished in order by aria-labelledby", () => {
  const view = [
    el("span", { id: "row-1" }, "alpha"),
    el("span", { id: "row-2" }, "beta"),
    el("span", { id: "action" }, "Open"),
    el("button", { id: "open-1", "aria-labelledby": "action row-1" }, "Open"),
    el("button", { id: "open-2", "aria-labelledby": "action row-2" }, "Open"),
  ];

  const audit = pickerLabelInNameAudit(view);
  assert.deepEqual(audit.problems, []);
  assert.deepEqual(
    audit.controls.map(({ location, visibleText, accessibleName, source }) => ({
      location,
      visibleText,
      accessibleName,
      source,
    })),
    [
      {
        location: "button#open-1 at view/button#open-1",
        visibleText: "Open",
        accessibleName: "Open alpha",
        source: "aria-labelledby",
      },
      {
        location: "button#open-2 at view/button#open-2",
        visibleText: "Open",
        accessibleName: "Open beta",
        source: "aria-labelledby",
      },
    ],
  );
});

test("accepts matching numeric suffix and reports mismatched numeric suffix", () => {
  const view = [
    el("button", { id: "ok-suffix", "aria-label": "View 2" }, "View"),
    el("button", { id: "bad-suffix", "aria-label": "View 2" }, "View 1"),
  ];

  const problems = pickerLabelInNameProblems(view);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].rule, "label-in-name");
  assert.equal(
    problems[0].location,
    "button#bad-suffix at view/button#bad-suffix",
  );
  assert.equal(problems[0].visibleText, "View 1");
  assert.equal(problems[0].accessibleName, "View 2");
  assert.equal(problems[0].source, "aria-label");
  assert.match(problems[0].message, /button#bad-suffix/);
  assert.match(problems[0].message, /"View 1"/);
  assert.match(problems[0].message, /"View 2"/);
});

test("allows longer accessible label ignoring case and repeated whitespace", () => {
  const view = [
    el(
      "button",
      {
        id: "load",
        "aria-label": "  load   belt for site checks (2 items) ",
      },
      el("span", {}, "Load\n"),
      "  belt",
    ),
    el(
      "a",
      {
        href: "https://example.com/docs",
        "aria-label": "Read documentation in a new tab",
      },
      "Read ",
      el("strong", {}, "documentation"),
    ),
  ];

  assert.deepEqual(pickerLabelInNameProblems(view), []);
});

test("reports conflicting replacement labels on buttons and links", () => {
  const view = [
    el("span", { id: "alt-verb" }, "Archive"),
    el("span", { id: "alt-target" }, "entry"),
    el("button", { id: "remove-btn", "aria-label": "Delete" }, "Remove item"),
    el(
      "a",
      {
        href: "https://example.com/item",
        "aria-label": "Ignored when labelledby resolves",
        "aria-labelledby": "alt-verb alt-target",
      },
      "Open details",
    ),
  ];

  const problems = pickerLabelInNameProblems(view);
  assert.equal(problems.length, 2);
  assert.deepEqual(
    problems.map(({ tag, visibleText, accessibleName, source }) => ({
      tag,
      visibleText,
      accessibleName,
      source,
    })),
    [
      {
        tag: "button",
        visibleText: "Remove item",
        accessibleName: "Delete",
        source: "aria-label",
      },
      {
        tag: "a",
        visibleText: "Open details",
        accessibleName: "Archive entry",
        source: "aria-labelledby",
      },
    ],
  );
  assert.match(problems[0].message, /button#remove-btn/);
  assert.match(problems[1].message, /a at view\/a\[4\]/);
});

test("ignores decorative hidden spans and hidden elements inside controls and labels", () => {
  const view = [
    el(
      "span",
      { id: "target-label" },
      el("span", { "aria-hidden": "true" }, "★ "),
      "Save ",
      el("span", { hidden: true }, "draft "),
      el("em", {}, "changes"),
    ),
    el(
      "button",
      { id: "save-btn", "aria-labelledby": "target-label" },
      el("span", { "aria-hidden": "true" }, "→ "),
      el("strong", {}, "Save"),
      el("span", { style: "display: none" }, " ignored"),
    ),
  ];

  const audit = pickerLabelInNameAudit(view);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.controls.length, 1);
  assert.equal(audit.controls[0].visibleText, "Save");
  assert.equal(audit.controls[0].accessibleName, "Save changes");
});

test("skips controls whose visible text or accessible name cannot be determined", () => {
  const view = [
    el("span", { id: "dup" }, "First"),
    el("span", { id: "dup" }, "Second"),
    el("span", { id: "hidden-ref", hidden: true }, "Hidden"),
    el(
      "div",
      { "aria-hidden": "true" },
      el("span", { id: "hidden-ancestor-ref" }, "Hidden parent"),
      el("button", { "aria-label": "Wrong" }, "Hidden control"),
    ),
    el("button", { hidden: true, "aria-label": "Wrong" }, "Also hidden"),
    el(
      "button",
      { "aria-label": "Only icon" },
      el("span", { "aria-hidden": "true" }, "×"),
    ),
    el("button", { "aria-labelledby": "" }, "Empty labelledby"),
    el("button", { "aria-labelledby": "missing-id" }, "Missing ref"),
    el("button", { "aria-labelledby": "dup" }, "Ambiguous ref"),
    el("button", { "aria-labelledby": "hidden-ref" }, "Hidden ref"),
    el(
      "button",
      { "aria-labelledby": "hidden-ancestor-ref" },
      "Hidden ancestor ref",
    ),
    el("input", { type: "text", "aria-label": "Other" }, "Ignored tag"),
  ];

  const audit = pickerLabelInNameAudit(view);
  assert.deepEqual(audit.controls, []);
  assert.deepEqual(audit.problems, []);
});

test("a self-reference contributes the button's aria-label once", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { id: "b", "aria-labelledby": "b file", "aria-label": "Delete" },
      "Remove",
    ),
    el("span", { id: "file" }, "Draft"),
  ]);

  assert.equal(audit.problems.length, 1);
  assert.equal(audit.problems[0].source, "aria-labelledby");
  assert.equal(audit.problems[0].visibleText, "Remove");
  assert.equal(audit.problems[0].accessibleName, "Delete Draft");
});

test("referenced headings use nonblank aria-labels and fall back to content", () => {
  const audit = pickerLabelInNameAudit([
    el("h2", { id: "verb", "aria-label": "  Move \n to  " }, "Save"),
    el("h3", { id: "place", "aria-label": " \t" }, "Trash"),
    el("button", { "aria-labelledby": "verb place" }, "Save"),
  ]);

  assert.equal(audit.problems.length, 1);
  assert.equal(audit.problems[0].accessibleName, "Move to Trash");
});

test("skips a control if any referenced label is empty", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "blank" }, " \n "),
    el("span", { id: "empty" }),
    el("span", { id: "other" }, "Edit"),
    el("button", { "aria-labelledby": "blank other" }, "Save"),
    el("button", { "aria-labelledby": "other empty" }, "Save"),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("skips repeated references to the same label within one control", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "a" }, "Save"),
    el("button", { "aria-labelledby": "a a" }, "Save Save"),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("visible line breaks separate words in controls and referenced labels", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Save changes" },
      "Save",
      el("br", {}),
      "changes",
    ),
    el("span", { id: "label" }, "View", el("BR", {}), "details"),
    el("button", { "aria-labelledby": "label" }, "View details"),
    el(
      "button",
      { "aria-label": "Undo" },
      "Un",
      el("br", { hidden: true }),
      el("strong", {}, "do"),
    ),
  ]);

  assert.deepEqual(audit.problems, []);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["Save changes", "Save changes"],
      ["View details", "View details"],
      ["Undo", "Undo"],
    ],
  );
});

test("only anchors with a string href are audited as links", () => {
  const audit = pickerLabelInNameAudit([
    el("a", { "aria-label": "Other" }, "Placeholder"),
    el("a", { href: true, "aria-label": "Other" }, "Invalid"),
    el(
      "a",
      { href: "https://example.com/docs", "aria-label": "Other" },
      "Docs",
    ),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Docs"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Docs"],
  );
});

test("referenced content uses named descendants instead of their displayed words", () => {
  const audit = pickerLabelInNameAudit([
    el("div", { id: "label" }, el("h2", { "aria-label": "Delete" }, "Save")),
    el("button", { "aria-labelledby": "label" }, "Save"),
    el(
      "div",
      { id: "details" },
      el("section", {}, el("h3", { "aria-label": "  Open  file " }, "Close")),
      el("p", { "aria-label": " " }, "details"),
    ),
    el("button", { "aria-labelledby": "details" }, "Open file details"),
  ]);

  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete", "Open file details"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [["Save", "Delete"]],
  );
});

test("a labelled section supplies the same heading directly and inside a referenced wrapper", () => {
  const section = el(
    "section",
    { id: "section", "aria-labelledby": "verb" },
    el("h2", { id: "verb" }, "Delete"),
  );
  for (const target of [section, el("div", { id: "box" }, section)]) {
    const audit = pickerLabelInNameAudit([
      target,
      el("button", { "aria-labelledby": target.attrs.id }, "Save"),
    ]);
    assert.equal(audit.controls.length, 1);
    assert.deepEqual(
      audit.problems.map(({ visibleText, accessibleName, source }) => [
        visibleText,
        accessibleName,
        source,
      ]),
      [["Save", "Delete", "aria-labelledby"]],
    );
  }
});

test("labelled descendants of a reference use their own label or content without chaining IDs", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "other" }, "Save"),
    el(
      "div",
      { id: "box" },
      el(
        "h2",
        { "aria-labelledby": "other", "aria-label": "  Delete " },
        "Save",
      ),
      el("section", { "aria-labelledby": "other" }, el("strong", {}, "draft")),
    ),
    el("button", { "aria-labelledby": "box" }, "Delete draft"),
    el(
      "a",
      { href: "https://example.com" },
      el("h2", { "aria-labelledby": "box" }, "Save"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete draft", "Delete draft"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText, source }) => [visibleText, source]),
    [["Save", "text"]],
  );
});

test("invalid or cyclic descendant references still prevent a partial name", () => {
  for (const ids of [
    "",
    "missing",
    "dup",
    "verb verb",
    "verb hidden",
    "empty",
    "main",
    "box",
    "action",
  ]) {
    const audit = pickerLabelInNameAudit([
      el("span", { id: "verb" }, "Move"),
      el("span", { id: "dup" }, "Move"),
      el("span", { id: "dup" }, "Copy"),
      el("span", { id: "hidden", hidden: true }, "Copy"),
      el("span", { id: "empty" }, " "),
      el("span", { id: "main" }, "Edit"),
      el(
        "div",
        { id: "box" },
        "File",
        el("h2", { "aria-labelledby": ids }, "Delete"),
      ),
      el("button", { id: "action", "aria-labelledby": "box" }, "Save"),
    ]);
    assert.deepEqual(audit, { controls: [], problems: [] }, ids);
  }

  const cycle = pickerLabelInNameAudit([
    el(
      "a",
      { id: "link", href: "https://example.com" },
      el("h2", { "aria-labelledby": "box" }, "Save"),
    ),
    el(
      "div",
      { id: "box" },
      el("section", { "aria-labelledby": "link" }, "Delete"),
    ),
  ]);
  assert.deepEqual(cycle, { controls: [], problems: [] });
});

test("names from control content also distinguish displayed and spoken text", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "a",
      { href: "https://example.com" },
      el("h2", { "aria-label": "Delete" }, "Save"),
    ),
  ]);

  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName, source }) => [
      visibleText,
      accessibleName,
      source,
    ]),
    [["Save", "Delete", "text"]],
  );
});

test("a link uses its heading's local references only when all resolve", () => {
  const link = (ids, attrs = {}) =>
    el(
      "a",
      { href: "https://example.com" },
      el("h2", { "aria-labelledby": ids, ...attrs }, "Save"),
    );
  const audit = pickerLabelInNameAudit([
    el("span", { id: "verb" }, "Delete"),
    el("span", { id: "item" }, "draft"),
    el("span", { id: "hidden", hidden: true }, "file"),
    link("verb"),
    link("missing", { "aria-label": "Save" }),
    link("verb missing"),
    link("verb verb"),
    link("verb hidden"),
    link("verb item", { "aria-label": "Save" }),
  ]);

  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete", "Delete draft"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName, source }) => [
      visibleText,
      accessibleName,
      source,
    ]),
    [
      ["Save", "Delete", "text"],
      ["Save", "Delete draft", "text"],
    ],
  );
});

test("descendant references stop after one hop, including self-references", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "other" }, "Ignored"),
    el("h2", { id: "action", "aria-labelledby": "other" }, "Move"),
    el(
      "button",
      {},
      el(
        "strong",
        {},
        el("span", { role: "img", "aria-labelledby": "action" }),
      ),
      " file",
    ),
    el(
      "a",
      { href: "https://example.com" },
      el(
        "h2",
        { id: "self", "aria-labelledby": "self", "aria-label": "Delete" },
        "Save",
      ),
    ),
    el(
      "a",
      { href: "https://example.com", id: "parent" },
      el("h2", { "aria-labelledby": "parent" }, "Save"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["file", "Move file"],
      ["Save", "Delete"],
    ],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Delete"],
  );
});

test("a partial name is not used when a descendant's contribution is unknown", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "div",
      { id: "label" },
      "File ",
      el("h2", { "aria-labelledby": "missing" }, "Save"),
    ),
    el("button", { "aria-labelledby": "label" }, "Save"),
    el("button", {}, "Open ", el("span", { role: "img" }, "icon")),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("a nested link that may be named by title prevents a partial name", () => {
  const icon = el("span", { "aria-hidden": "true" }, "★");
  const action = (id, attrs, child) =>
    el(
      "div",
      { id },
      "Save ",
      el("a", { href: "https://example.com", ...attrs }, child),
    );
  const audit = pickerLabelInNameAudit([
    action("unknown", { title: "draft" }, icon),
    el("button", { "aria-labelledby": "unknown" }, "Save draft"),
    action("empty", { title: "draft", "aria-label": " " }, " \t"),
    el("button", { "aria-labelledby": "empty" }, "Save"),
    action("named", { title: "other", "aria-label": "draft" }, icon),
    el("button", { "aria-labelledby": "named" }, "Save draft"),
    action("blank", { title: " \n" }, icon),
    el("button", { "aria-labelledby": "blank" }, "Save"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Save draft", "Save"],
  );
  assert.deepEqual(audit.problems, []);
});

test("a title is only a fallback when computing a name from control content", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "a",
      { href: "https://example.com" },
      "Save ",
      el("h2", { title: "draft" }),
    ),
    el(
      "a",
      { href: "https://example.com" },
      "Save ",
      el("h2", { title: "other" }, "draft"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Save draft"],
  );
  assert.deepEqual(audit.problems, []);
});

test("block boundaries separate words but inline fragments stay joined", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "a",
      { href: "https://example.com", "aria-label": "View details" },
      el("div", {}, "View"),
      el("DIV", {}, "details"),
    ),
    el("div", { id: "label" }, "View", el("p", {}, "file"), "details"),
    el("button", { "aria-labelledby": "label" }, "View file details"),
    el("span", { id: "inline" }, el("em", {}, "Un"), el("strong", {}, "do")),
    el(
      "button",
      { "aria-labelledby": "inline" },
      el("span", {}, "Un"),
      el("div", { hidden: true }, "skip"),
      el("b", {}, "do"),
    ),
  ]);

  assert.deepEqual(audit.problems, []);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["View details", "View details"],
      ["View file details", "View file details"],
      ["Undo", "Undo"],
    ],
  );
});

test("standalone pictograms and image roles do not supply visible labels", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Search" }, "🔍"),
    el(
      "button",
      { "aria-label": "Close" },
      el("span", { role: "img", "aria-label": "Close" }, "✖"),
    ),
    el(
      "a",
      { href: "https://example.com", "aria-label": "Developer" },
      el("span", {}, "👩🏽‍💻"),
    ),
    el(
      "button",
      { "aria-label": "Close" },
      el("span", { role: "IMG", "aria-label": "Close" }, "X"),
    ),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("image roles leave real text and numeric labels auditable", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      {},
      el("span", { role: "img", "aria-label": "Star" }, "icon"),
      " Save",
    ),
    el(
      "a",
      { href: "https://example.com", "aria-label": "View details" },
      "View",
      el("div", { role: "img", "aria-label": "Preview" }, "X"),
      "details",
    ),
    el("button", { "aria-label": "Page 3" }, "2"),
    el("a", { href: "https://example.com", "aria-label": "Other" }, "検索"),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["Save", "Star Save"],
      ["View details", "View details"],
      ["2", "Page 3"],
      ["検索", "Other"],
    ],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["2", "検索"],
  );
});

test("inert controls and controls named by inert or hidden input targets are skipped", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { inert: true, "aria-label": "Delete" }, "Save"),
    el(
      "div",
      { inert: "" },
      el("button", { "aria-label": "Delete" }, "Save"),
      el("span", { id: "inside" }, "Delete"),
    ),
    el("span", { id: "inert", inert: true, "aria-label": "Delete" }, "Save"),
    el("INPUT", { id: "hidden", type: "Hidden", "aria-label": "Delete" }),
    el("button", { "aria-labelledby": "inside" }, "Save"),
    el("button", { "aria-labelledby": "inert" }, "Save"),
    el("button", { "aria-labelledby": "hidden" }, "Save"),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("inert descendants remain visible but contribute nothing to names", () => {
  const audit = pickerLabelInNameAudit([
    el("div", { id: "label" }, "Save", el("span", { inert: true }, " changes")),
    el(
      "button",
      { "aria-labelledby": "label" },
      "Save",
      el("span", { inert: true }, " draft"),
    ),
    el(
      "button",
      { "aria-label": "Save" },
      "Save",
      el("span", { inert: "" }, el("strong", {}, " draft")),
    ),
    el(
      "a",
      { href: "https://example.com" },
      "Page ",
      el("span", { inert: true }, "2", el("span", { hidden: true }, "3")),
    ),
  ]);

  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName, source }) => [
      visibleText,
      accessibleName,
      source,
    ]),
    [
      ["Save draft", "Save", "aria-labelledby"],
      ["Save draft", "Save", "aria-label"],
      ["Page 2", "Page", "text"],
    ],
  );
});

test("aria-hidden words remain visible but contribute nothing to names", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Save" },
      "Save",
      el("span", { "aria-hidden": "true" }, " draft"),
    ),
    el(
      "a",
      { href: "https://example.com" },
      "Page ",
      el("span", { "aria-hidden": "TRUE" }, el("strong", {}, "2")),
    ),
    el(
      "span",
      { id: "label" },
      "Open",
      el("span", { "aria-hidden": "true" }, " file"),
    ),
    el("button", { "aria-labelledby": "label" }, "Open file"),
  ]);

  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName, source }) => [
      visibleText,
      accessibleName,
      source,
    ]),
    [
      ["Save draft", "Save", "aria-label"],
      ["Page 2", "Page", "text"],
      ["Open file", "Open", "aria-labelledby"],
    ],
  );
});

test("aria-hidden decorations preserve visible spacing and line breaks", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Save draft" },
      "Save",
      el("span", { "aria-hidden": "true" }, " → "),
      "draft",
    ),
    el(
      "button",
      { "aria-label": "Read more" },
      "Read",
      el("br", { "aria-hidden": "true" }),
      "more",
    ),
    el(
      "button",
      { "aria-label": "Page 2" },
      "Page",
      el("span", { "aria-hidden": "true" }, " → 2"),
    ),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Save draft", "Read more", "Page 2"],
  );
  assert.deepEqual(audit.problems, []);
});

test("skips names that depend on a selection instead of reading every option", () => {
  const select = el(
    "select",
    { id: "choice" },
    el("option", {}, "copy"),
    el("option", { selected: true }, "draft"),
  );
  const audit = pickerLabelInNameAudit([
    el("div", { id: "label" }, "Save ", select),
    el("button", { "aria-labelledby": "label" }, "Save draft"),
    el("button", { "aria-labelledby": "choice" }, "draft"),
    el("button", { "aria-labelledby": "label", "aria-label": "Save" }, "Save"),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("direct option references cannot establish a native label or visibility", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "select",
      { "aria-label": "Action" },
      el("option", { id: "verb", label: "Delete", selected: true }, "Save"),
      el("OPTION", { id: "other" }, "Archive"),
    ),
    el("button", { "aria-labelledby": "verb" }, "Save"),
    el("button", { "aria-labelledby": "verb" }, "Delete"),
    el("span", { id: "item" }, "file"),
    el(
      "a",
      { href: "https://example.com", "aria-labelledby": "other item" },
      "Archive file",
    ),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("embedded values cannot supply partial names or visible labels", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "div",
      { id: "label" },
      "Page ",
      el("input", { value: "2", "aria-label": "Number" }),
    ),
    el("button", { "aria-labelledby": "label" }, "Page 2"),
    el(
      "button",
      {},
      "Page ",
      el("span", { role: "spinbutton", "aria-valuenow": "2" }, "Number"),
    ),
    el(
      "button",
      { "aria-label": "Save draft" },
      "Save ",
      el(
        "SELECT",
        {},
        el("option", {}, "copy"),
        el("option", { selected: true }, "draft"),
      ),
    ),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("keycap icons are skipped while plain digits remain auditable", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "One" }, "1️⃣"),
    el(
      "a",
      { href: "https://example.com", "aria-label": "Keys" },
      "#️⃣ *️⃣ 2\u20e3 🔍",
    ),
    el("button", { "aria-label": "One" }, "1"),
    el(
      "button",
      { "aria-label": "Page" },
      "Page ",
      el("span", { "aria-hidden": "true" }, "1️⃣"),
    ),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["1", "Page"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["1"],
  );
});

test("bare and empty aria-labelledby both prevent fallback to aria-label", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-labelledby": true, "aria-label": "Delete" }, "Save"),
    el("button", { "aria-labelledby": "", "aria-label": "Delete" }, "Save"),
    el("button", { "aria-label": "Delete" }, "Keep"),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Keep"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Keep"],
  );
});

test("aria-labelledby splits only on ASCII whitespace and preserves nonbreaking spaces in IDs", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "file\u00a0name" }, "Delete"),
    el("span", { id: "file" }, "Save"),
    el("span", { id: "name" }, "draft"),
    el("span", { id: "\u00a0file\u00a0" }, "Rename"),
    el("button", { "aria-labelledby": "file\u00a0name" }, "Save"),
    el("button", { "aria-labelledby": " \tfile\n\f\rname " }, "Save"),
    el("button", { "aria-labelledby": "\u00a0file\u00a0" }, "Save"),
  ]);

  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete", "Save draft", "Rename"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Delete", "Rename"],
  );
});

test("initially closed popovers hide controls and referenced labels", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "div",
      { popover: true },
      el("button", { "aria-label": "Delete" }, "Save"),
      el("span", { id: "inside" }, "Delete"),
    ),
    el("button", { "aria-labelledby": "inside" }, "Save"),
    el("span", { id: "label", popover: "manual" }, "Delete"),
    el("button", { "aria-labelledby": "label" }, "Save"),
    el("button", { popover: "", "aria-label": "Delete" }, "Save"),
  ]);

  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("closed popovers contribute no text to visible controls or labels", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "span",
      { id: "label" },
      "Save",
      el("span", { popover: "auto" }, " file"),
    ),
    el(
      "button",
      { "aria-labelledby": "label" },
      "Save",
      el("span", { popover: "hint" }, " draft"),
    ),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [["Save", "Save"]],
  );
  assert.deepEqual(audit.problems, []);
});

test("aria-hidden icons in adjacent children leave visible digits intact", () => {
  const suffix = el(
    "span",
    { "aria-hidden": "true" },
    el("span", {}, "→"),
    el("strong", {}, "2"),
  );
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Page 2" }, "Page ", suffix),
    el("button", { "aria-label": "Page 3" }, "Page ", suffix),
  ]);

  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Page 2", "Page 2"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Page 3"],
  );
});

test("joined and split aria-hidden icons give identical page labels", () => {
  const pages = (...children) =>
    ["Page 2", "Page 3"].map((name) =>
      el(
        "button",
        { "aria-label": name },
        "Page ",
        el("span", { "aria-hidden": "true" }, ...children),
      ),
    );
  const joined = pages("→2");
  const split = pages("→", "2");
  assert.equal(renderNodes(joined), renderNodes(split));
  const audit = pickerLabelInNameAudit(joined);
  assert.deepEqual(audit, pickerLabelInNameAudit(split));
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Page 2", "Page 2"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Page 3"],
  );
});

test("aria-hidden icon sequences can span fragments next to visible words", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Save" },
      el("span", { "aria-hidden": "true" }, "1", "\ufe0f", "\u20e3Save👩🏽‍💻"),
    ),
    el(
      "button",
      { "aria-label": "Open" },
      el("span", { "aria-hidden": "true" }, "→検索2★"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Save", "検索2"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["検索2"],
  );
});

test("native button labels prevent content fallback in controls and references", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { id: "explicit", "aria-label": " " }, "Save"),
    el("label", { for: "explicit" }, "Delete"),
    el("button", { "aria-labelledby": "explicit" }, "Save"),
    el(
      "label",
      {},
      "Delete ",
      el("input", { type: "hidden" }),
      el("span", {}, el("button", { id: "wrapped" }, "Save")),
    ),
    el("button", { "aria-labelledby": "wrapped" }, "Save"),
    el("label", {}, "Delete ", el("button", {}, "Save")),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("a natively labelled descendant makes a referenced name indeterminate", () => {
  const audit = pickerLabelInNameAudit([
    el("label", { for: "b" }, "Delete"),
    el("div", { id: "group" }, "Action ", el("button", { id: "b" }, "Save")),
    el("button", { "aria-labelledby": "group" }, "Action Save"),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("ARIA names take precedence over native labels and unrelated buttons still use content", () => {
  const audit = pickerLabelInNameAudit([
    el("label", { for: "a" }, "Delete"),
    el("button", { id: "a", "aria-label": "Archive" }, "Save"),
    el("button", { "aria-labelledby": "a" }, "Save"),
    el(
      "label",
      {},
      "Delete ",
      el("button", { "aria-labelledby": "verb" }, "Save"),
    ),
    el("span", { id: "verb" }, "Move"),
    el("button", { id: "other" }, "Keep"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Archive", "Archive", "Move", "Keep"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Archive", "Archive", "Move"],
  );
});

test("canonical Unicode equivalents match in either direction while different accents still matter", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Café" }, "Cafe\u0301"),
    el("span", { id: "label" }, "Visit CAFE\u0301 today"),
    el(
      "a",
      { href: "https://example.com", "aria-labelledby": "label" },
      "Café",
    ),
    el("button", { "aria-label": "Cafe" }, "Cafe\u0301"),
  ]);
  assert.equal(audit.controls.length, 3);
  assert.deepEqual(
    audit.problems.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [["Cafe\u0301", "Cafe"]],
  );
});

test("aria-hidden currency and math symbols stay with the words and digits they modify", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Pay 2" },
      "Pay ",
      el("span", { "aria-hidden": "true" }, "$", "2"),
    ),
    el(
      "button",
      { "aria-label": "C" },
      el("span", { "aria-hidden": "true" }, "C++"),
    ),
  ]);
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Pay $2", "C++"],
  );
});

test("a wrapping label applies only where a reused button is wrapped", () => {
  const button = el("button", {}, "Save");
  const audit = pickerLabelInNameAudit([
    el("label", {}, "Delete ", button),
    button,
  ]);
  assert.deepEqual(
    audit.controls.map(({ location }) => location),
    ["button at view/button[2]"],
  );
});

test("inline markup does not turn parts of words and amounts into decorations", () => {
  const hidden = (...children) =>
    el("span", { "aria-hidden": "true" }, ...children);
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "C" }, "C", hidden("++")),
    el("button", { "aria-label": "C" }, hidden("C", hidden("+"), "+")),
    el(
      "button",
      { "aria-label": "Pay 2" },
      "Pay ",
      hidden("$"),
      el("b", {}, "2"),
    ),
    el("button", { "aria-label": "3" }, el("em", {}, "3"), hidden("€")),
    el("button", { "aria-label": "Save" }, hidden("+"), el("br", {}), "Save"),
    el("button", { "aria-label": "★Save★" }, "★", hidden("→"), "Save★"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["C++", "C++", "Pay $2", "3€", "Save", "★Save★"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["C++", "C++", "Pay $2", "3€"],
  );
});

test("multiplication signs between digits survive decoration filtering", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "24" },
      el("span", { "aria-hidden": "true" }, "2×4"),
    ),
    el(
      "button",
      { "aria-label": "24" },
      "2",
      el("span", { "aria-hidden": "true" }, "×"),
      el("strong", {}, "4"),
    ),
    el(
      "button",
      { "aria-label": "Close" },
      el("span", { "aria-hidden": "true" }, "×"),
      "Close",
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["2×4", "2×4", "Close"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["2×4", "2×4"],
  );
});

test("direct and nested fieldset references use only the first legend", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "fieldset",
      { id: "group" },
      el("legend", {}, "Delete"),
      el("p", {}, "Save"),
    ),
    el("button", { "aria-labelledby": "group" }, "Save"),
    el(
      "div",
      { id: "container" },
      "Action",
      el(
        "fieldset",
        {},
        el("LEGEND", {}, el("h2", { "aria-label": "Move" }, "Save")),
        el("legend", {}, "Save"),
        el("p", {}, "Save"),
      ),
    ),
    el("button", { "aria-labelledby": "container" }, "Save"),
    el(
      "fieldset",
      { id: "named", "aria-label": "Save" },
      el("legend", {}, "Delete"),
    ),
    el("button", { "aria-labelledby": "named" }, "Save"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete", "Action Move", "Save"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Delete", "Action Move"],
  );
});

test("an indeterminate legend cannot be replaced by other fieldset content", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "fieldset",
      { id: "hidden" },
      el("legend", { hidden: true }, "Delete"),
      el("legend", {}, "Keep"),
    ),
    el("button", { "aria-labelledby": "hidden" }, "Save"),
    el(
      "div",
      { id: "outer" },
      "Action",
      el(
        "fieldset",
        {},
        el("legend", { "aria-labelledby": "missing" }, "Delete"),
        el("p", {}, "Keep"),
      ),
    ),
    el("button", { "aria-labelledby": "outer" }, "Save"),
    el("fieldset", { id: "missing-legend" }, el("p", {}, "Keep")),
    el("button", { "aria-labelledby": "missing-legend" }, "Save"),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("IDs already used by the picker page make a reference ambiguous", () => {
  const audit = pickerLabelInNameAudit([
    el("span", { id: "main" }, "Delete"),
    el("span", { id: "announcement" }, "Archive"),
    el("span", { id: "item" }, "item"),
    el("button", { "aria-labelledby": "main" }, "Save"),
    el("button", { "aria-labelledby": "announcement" }, "Save"),
    el(
      "button",
      { "aria-labelledby": "item main", "aria-label": "Delete" },
      "Save",
    ),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("a filename suffix cannot change how Greek sigma matches", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "ΠΙΝΑΚΑΣ.csv" }, "ΠΙΝΑΚΑΣ"),
    el("button", { "aria-label": "ΠΙΝΑΚΑΣ.csv" }, "πινακας"),
    el("button", { "aria-label": "πινακασ.csv" }, "ΠΙΝΑΚΑΣ"),
    el("button", { "aria-label": "ΠΙΝΑΚΑ.csv" }, "ΠΙΝΑΚΑΣ"),
  ]);
  assert.equal(audit.controls.length, 4);
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["ΠΙΝΑΚΑ.csv"],
  );
});

test("case-insensitive comparisons treat punctuation as literal text", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "ΠΙΝΑΚΑΣ [A]+.CSV" }, "πινακασ [A]+.csv"),
    el("button", { "aria-label": "File AAAxcsv" }, "file [A]+.csv"),
    el("button", { "aria-label": "Save" }, "Save ("),
  ]);
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["file [A]+.csv", "Save ("],
  );
});

test("image role fallbacks preserve icon-only controls and named images", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Close" },
      el("span", { role: "img presentation", "aria-label": "Close" }, "X"),
    ),
    el(
      "button",
      {},
      el(
        "span",
        { role: "unknown\tIMG  presentation", "aria-label": "Star" },
        "X",
      ),
      " Save",
    ),
    el(
      "button",
      { "aria-label": "Save" },
      el("span", { role: "presentation img" }, "Delete"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["Save", "Star Save"],
      ["Delete", "Save"],
    ],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Delete"],
  );
});

test("only the first recognized role determines whether a value is required", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Page 2" },
      "Page ",
      el(
        "span",
        { role: "spinbutton presentation", "aria-valuenow": "2" },
        "Number",
      ),
    ),
    el(
      "div",
      { id: "page" },
      "Page ",
      el(
        "span",
        { role: "unknown spinbutton img", "aria-valuenow": "2" },
        "Number",
      ),
    ),
    el("button", { "aria-labelledby": "page" }, "Page 2"),
    el(
      "button",
      { "aria-label": "Page 2" },
      "Page ",
      el("span", { role: "note spinbutton" }, "Number"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Page Number"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Page Number"],
  );
});

test("complete flag emoji tag sequences are icons alone or next to words", () => {
  const flag = String.fromCodePoint(0x1f3f4);
  const tags = String.fromCodePoint(
    0xe0067,
    0xe0062,
    0xe0065,
    0xe006e,
    0xe0067,
    0xe007f,
  );
  const england = flag + tags;
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "England" }, england),
    el(
      "button",
      { "aria-label": "England" },
      el("span", { "aria-hidden": "true" }, flag),
      tags,
    ),
    el(
      "button",
      { "aria-label": "Save" },
      el("span", { "aria-hidden": "true" }, england),
      "Save",
    ),
    el(
      "button",
      { "aria-label": "Open" },
      el("span", { "aria-hidden": "true" }, england, "Open"),
    ),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Save", "Open"],
  );
  assert.deepEqual(audit.problems, []);
});

test("numeric operators, comparisons, units and currency survive aria-hidden boundaries", () => {
  for (const [before, symbol, after, expected, missing] of [
    ["Size 2 ", "×", " 4", "Size 2 × 4", "Size 2 4"],
    ["Size 2", "×", "\u00a04", "Size 2× 4", "Size 2 4"],
    ["Size 2 ", "×", "4", "Size 2 ×4", "Size 2 4"],
    ["Size 2", "×", "4", "Size 2×4", "Size 24"],
    ["Size 2", "×", "½", "Size 2×½", "Size 2½"],
    ["Size ½", "×", "2", "Size ½×2", "Size ½2"],
    ["Size ⅔ ", "÷", " ¼", "Size ⅔ ÷ ¼", "Size ⅔ ¼"],
    ["Sum ٢\u00a0", "+", " ٤", "Sum ٢ + ٤", "Sum ٢ ٤"],
    ["Change ", "−", " 2", "Change − 2", "Change 2"],
    ["Change ", "−", " .5", "Change − .5", "Change .5"],
    ["Change ", "±", " ,25", "Change ± ,25", "Change ,25"],
    ["Score ", "≥", " ٫٥", "Score ≥ ٫٥", "Score ٫٥"],
    ["Price ", "≤ − $", " .5", "Price ≤ − $ .5", "Price $ .5"],
    ["Weight ¾", "㎏", "", "Weight ¾㎏", "Weight ¾"],
    ["Change ", "−", " $5", "Change − $5", "Change $5"],
    ["Change ", "+", "\u00a0€\u00a0٥", "Change + € ٥", "Change € ٥"],
    ["Change ", "±£", " 5", "Change ±£ 5", "Change £ 5"],
    ["Change ", "€", " −5", "Change € −5", "Change −5"],
    ["Change ", "＋", " ￥ ５", "Change ＋ ￥ ５", "Change ￥ ５"],
    ["Score ", "≥", " 75", "Score ≥ 75", "Score 75"],
    ["Score ", "≤", "\u00a0٧٥", "Score ≤ ٧٥", "Score ٧٥"],
    ["Score ", ">", " 10", "Score > 10", "Score 10"],
    ["Score ", "≈", " 5", "Score ≈ 5", "Score 5"],
    ["Score ", ">=", " −5", "Score >= −5", "Score −5"],
    ["Score ", "＜", " 10", "Score ＜ 10", "Score 10"],
    ["Price ", "≤", " $5", "Price ≤ $5", "Price $5"],
    ["Price ", "≤ − $", " 5", "Price ≤ − $ 5", "Price ≤ $ 5"],
    ["Price ", "≤ $ −", " 5", "Price ≤ $ − 5", "Price $ − 5"],
    ["Set 20", "°", "C", "Set 20°C", "Set 20C"],
    ["Set 32 ", "℉", "", "Set 32 ℉", "Set 32"],
    ["Weight 3", "㎏", "", "Weight 3㎏", "Weight 3"],
    ["Pay 3\u00a0", "€", "", "Pay 3 €", "Pay 3"],
    ["Pay 3", "€", "", "Pay 3€", "Pay 3"],
    ["Pay ", "$", " 3", "Pay $ 3", "Pay 3"],
    ["Pay ", "$", "3", "Pay $3", "Pay 3"],
  ]) {
    const audit = pickerLabelInNameAudit(
      [expected, missing].map((name) =>
        el(
          "button",
          { "aria-label": name },
          before,
          el("span", { "aria-hidden": "true" }, symbol),
          el("strong", {}, after),
        ),
      ),
    );
    assert.deepEqual(
      audit.controls.map(({ visibleText }) => visibleText),
      [expected, expected],
    );
    assert.deepEqual(
      audit.problems.map(({ accessibleName }) => accessibleName),
      [missing],
    );
  }
});

test("a leading decimal separator needs a digit for the preceding sign to count", () => {
  const link = (suffix, name) =>
    el(
      "a",
      { href: "https://example.com", "aria-label": name },
      "Change ",
      el("span", { "aria-hidden": "true" }, "−"),
      " ",
      suffix,
    );
  const audit = pickerLabelInNameAudit([
    link("．５", "Change − ．５"),
    link("．５", "Change ．５"),
    link(".txt", "Change .txt"),
    link(", 5", "Change , 5"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Change − ．５", "Change − ．５", "Change .txt", "Change , 5"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Change ．５"],
  );
});

test("menu icons and navigation chevrons alone do not supply visible labels", () => {
  for (const icon of ["…", "•••", "...", "···", ..."‹›«»❬❭❮❯❰❱"]) {
    const audit = pickerLabelInNameAudit([
      el(
        "button",
        { "aria-label": "More options" },
        el("span", { "aria-hidden": "true" }, icon),
      ),
      el(
        "a",
        { href: "https://example.com", "aria-label": "More options" },
        icon,
      ),
    ]);
    assert.deepEqual(audit, { controls: [], problems: [] });
  }
});

test("hidden chevrons beside words are decorative but punctuation within text remains", () => {
  const hidden = (text) => el("span", { "aria-hidden": "true" }, text);
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Next page" }, "Next page ", hidden("❯")),
    el("button", { "aria-label": "Next page" }, "Next page ", hidden("›")),
    el(
      "a",
      { href: "https://example.com", "aria-label": "Previous page" },
      hidden("«"),
      " Previous page",
    ),
    el("button", { "aria-label": "AB" }, "A", hidden("›"), "B"),
    el("button", { "aria-label": "Go" }, hidden("«Go»")),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Next page", "Next page", "Previous page", "A›B", "«Go»"],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["A›B", "«Go»"],
  );
});

test("only standalone hidden menu glyphs are removed from mixed labels", () => {
  const hidden = (text) => el("span", { "aria-hidden": "true" }, text);
  const audit = pickerLabelInNameAudit([
    el(
      "button",
      { "aria-label": "Options" },
      hidden("•••"),
      " Options ",
      hidden("…"),
    ),
    el("button", { "aria-label": "Open" }, "Open", hidden("…")),
    el("button", { "aria-label": "AB" }, "A", hidden("•"), "B"),
    el("button", { "aria-label": "Save" }, "Save..."),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText }) => visibleText),
    ["Options", "Open…", "A•B", "Save..."],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Open…", "A•B", "Save..."],
  );
});

test("zero-width breaks and direction marks do not split labels or names", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Download" }, "Down\u200bload"),
    el(
      "button",
      { "aria-label": "Save" },
      el("span", { "aria-hidden": "true" }, "\u200e"),
      "Save",
    ),
    el("button", { "aria-label": "Sa\u200fve" }, "Save"),
    el("span", { id: "file" }, "Re\u200bname"),
    el(
      "a",
      { href: "https://example.com", "aria-labelledby": "file" },
      "\u2067Rename\u2069",
    ),
    el(
      "button",
      { "aria-label": "Pay 3" },
      "Pay 3\u200e ",
      el("span", { "aria-hidden": "true" }, "€"),
    ),
    el("button", { "aria-label": "Cafe" }, "Cafe\u0301"),
    el("button", { "aria-label": "Team" }, "Team 👩🏽‍💻"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["Download", "Download"],
      ["Save", "Save"],
      ["Save", "Save"],
      ["Rename", "Rename"],
      ["Pay 3 €", "Pay 3"],
      ["Cafe\u0301", "Cafe"],
      ["Team 👩🏽‍💻", "Team"],
    ],
  );
  assert.deepEqual(
    audit.problems.map(({ visibleText }) => visibleText),
    ["Pay 3 €", "Cafe\u0301", "Team 👩🏽‍💻"],
  );
});

test("nonprinting marks cannot supply visible text or a referenced name", () => {
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "Save" }, "\u200b"),
    el("button", { "aria-label": "Search" }, "\u200c"),
    el("button", { "aria-label": "Save" }, " \u200c \t\u200d\ufe0f "),
    el("button", { "aria-label": "Save" }, "\u200e"),
    el("button", { "aria-label": "Save" }, "\u061c\u200f\u2060\ufeff\u00ad"),
    el("button", { "aria-label": "Search" }, "\u200f🔍"),
    el("button", { "aria-label": "Search" }, "\u200c🔍"),
    el("button", { "aria-label": "Search" }, "\u034f🔍"),
    el("span", { id: "blank" }, "\u200b\u200e"),
    el("button", { "aria-labelledby": "blank" }, "Open"),
    el("span", { id: "joiner" }, "\u200c"),
    el("button", { "aria-labelledby": "joiner" }, "Save"),
    el("span", { id: "action" }, "Delete"),
    el("span", { id: "format" }, "\u200d \u034f\ufe0f"),
    el("button", { "aria-labelledby": "action format" }, "Save"),
    el(
      "div",
      { id: "group" },
      "Action",
      el("fieldset", {}, el("legend", {}, "\u200c")),
    ),
    el("button", { "aria-labelledby": "group" }, "Save"),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("formatting alone cannot override content but joiners within labels survive", () => {
  const word = "می\u200cروم";
  const audit = pickerLabelInNameAudit([
    el("button", { "aria-label": "\u200c" }, "Save"),
    el("span", { id: "label" }, "می", el("span", {}, "\u200c"), "روم"),
    el("button", { "aria-labelledby": "label" }, "می", "\u200c", "روم"),
    el("button", { "aria-label": "Team 👩‍💻" }, "Team 👩", "\u200d", "💻"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ visibleText, accessibleName }) => [
      visibleText,
      accessibleName,
    ]),
    [
      ["Save", "Save"],
      [word, word],
      ["Team 👩‍💻", "Team 👩‍💻"],
    ],
  );
  assert.deepEqual(audit.problems, []);
});

test("content names that depend on aria-owns are indeterminate", () => {
  const audit = pickerLabelInNameAudit([
    el("h2", { id: "name", "aria-owns": "tail" }, "Save "),
    el("span", { id: "tail" }, "draft"),
    el("button", { "aria-labelledby": "name" }, "Save draft"),
    el(
      "div",
      { id: "group" },
      "Action",
      el("h3", { "aria-owns": "file" }, "Open"),
    ),
    el("span", { id: "file" }, "file"),
    el("button", { "aria-labelledby": "group" }, "Open file"),
    el("button", { "aria-owns": "extra" }, "View"),
    el("span", { id: "extra" }, "details"),
    el(
      "a",
      { href: "https://example.com" },
      el("span", { "aria-owns": "suffix" }, "Read"),
    ),
    el("span", { id: "suffix" }, "more"),
  ]);
  assert.deepEqual(audit, { controls: [], problems: [] });
});

test("explicit names take precedence over owned content", () => {
  const audit = pickerLabelInNameAudit([
    el(
      "h2",
      { id: "name", "aria-owns": "tail", "aria-label": "Delete" },
      "Save",
    ),
    el("span", { id: "tail" }, "draft"),
    el("button", { "aria-labelledby": "name" }, "Save"),
    el("button", { "aria-owns": "file", "aria-label": "Open file" }, "Open"),
    el("span", { id: "file" }, "file"),
    el("button", { "aria-owns": " \t" }, "Keep"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["Delete", "Open file", "Keep"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Delete"],
  );
});

test("a name cannot rely on a child owned by another element", () => {
  const audit = pickerLabelInNameAudit([
    el("div", { role: "group", "aria-owns": "suffix" }),
    el("h2", { id: "name" }, "Save ", el("span", { id: "suffix" }, "draft")),
    el("button", { "aria-labelledby": "name" }, "Save draft"),
    el("button", { "aria-labelledby": "suffix" }, "draft"),
    el("div", { hidden: true, "aria-owns": "detail" }),
    el("h2", { id: "action" }, "Open ", el("span", { id: "detail" }, "file")),
    el("button", { "aria-labelledby": "action" }, "Save"),
  ]);
  assert.deepEqual(
    audit.controls.map(({ accessibleName }) => accessibleName),
    ["draft", "Open file"],
  );
  assert.deepEqual(
    audit.problems.map(({ accessibleName }) => accessibleName),
    ["Open file"],
  );
});
