import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildTaskCompletionPreview,
  taskCompletionPreviewView,
} from "../packages/picker/src/filter-task-completion-preview.ts";
import {
  applyIndexFilters,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { auditPickerSubmitActions } from "../packages/picker/src/picker-submit-action-audit.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(id, name, objects, options = {}) {
  return checkIndexEntry({
    id,
    name,
    kind: {
      value: options.kind ?? "skill",
      origin: options.kindOrigin ?? "stated",
    },
    category: {
      value: options.category ?? "documents-and-files",
      origin: "stated",
    },
    ...(objects.length && {
      tasks: {
        value: objects.map((object) => ({
          verb: options.verb ?? "convert",
          object,
        })),
        origin: options.origin ?? "stated",
      },
    }),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// HTML normalizes raw newlines before decoding character references and
// replaces NUL in quoted attributes with the replacement character.
function renderedAttributes(control) {
  const html = renderNodes([control]).replace(/\r\n?/g, "\n");
  const tag = html.slice(0, html.indexOf(">"));
  const attrs = {};
  for (const [, name, value] of tag.matchAll(/ ([\w-]+)="([^"]*)"/g)) {
    attrs[name] = value
      .replaceAll("\0", "\uFFFD")
      .replaceAll("&#13;", "\r")
      .replaceAll("&#39;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  }
  return attrs;
}

// Submit the rendered hidden fields and only the activated button.
function submissions(view, entries) {
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(auditPickerSubmitActions(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  const [form] = elements(view.body, "form");
  const fields = elements(form.children, "input").map(renderedAttributes);
  const buttons = elements(form.children, "button");
  assert.equal(buttons.length, order.keyboardOrder.length);
  return buttons.map((button, index) => {
    const submitter = renderedAttributes(button);
    assert.equal(submitter.type, "submit");
    const data = new FormData();
    for (const { name, value } of [...fields, submitter]) {
      data.append(name, value);
    }
    const values = {};
    const body = new URLSearchParams(data).toString();
    for (const [name, value] of new URLSearchParams(body)) {
      (values[name] ??= []).push(value);
    }
    assert.deepEqual(values.action, ["filter-index"]);
    const parsed = readIndexFilters(values);
    assert.equal(parsed.ok, true);
    const matches = applyIndexFilters(entries, parsed.filters);
    const count = new Set(matches.map((match) => match.id)).size;
    const label = order.keyboardOrder[index].label;
    const resultText = `${count} ${count === 1 ? "result" : "results"}`;
    const shownCount = /\b\d+ results?\b/;
    assert.equal(label.match(shownCount)?.[0], resultText);
    assert.equal(
      renderNodes(button.children).match(shownCount)?.[0],
      resultText,
    );
    assert.ok(label.includes(matches[0].name));
    assert.ok(
      label.includes(
        matches[0].tasks.origin === "stated"
          ? "task stated by the source"
          : "task worked out by Tool Belts",
      ),
    );
    return { filters: parsed.filters, label };
  });
}

test("a prefix offers exact alternatives under the current category and type", () => {
  const entries = [
    entry("other-kind", "Other type", ["a PDF to text", "a PDF to audio"], {
      kind: "tool",
    }),
    entry(
      "other-category",
      "Other category",
      ["a PDF to text", "a PDF to slides"],
      { category: "other" },
    ),
    entry(
      "first",
      "Converter",
      ["a PDF", "a PDF to text", "a PDF to text", "a PDF to TEXT", "an image"],
      { origin: "worked-out" },
    ),
    entry("second", "Converter", ["a PDF to text", "a PDF to HTML"]),
    entry("missing", "No tasks", []),
  ];
  const scope = { category: "documents-and-files", kind: "skill" };
  const filters = Object.freeze({ ...scope, task: "convert a PDF" });
  const before = structuredClone(entries);
  const prefix = "CONVERT a p";
  const choices = buildTaskCompletionPreview(entries, filters, prefix);
  assert.deepEqual(
    choices.map(({ value, count, example }) => [
      value,
      count,
      example.id,
      example.taskOrigin,
    ]),
    [
      ["convert a PDF", 1, "first", "worked-out"],
      ["convert a PDF to text", 2, "first", "worked-out"],
      ["convert a PDF to HTML", 1, "second", "stated"],
    ],
  );

  const view = taskCompletionPreviewView(entries, filters, prefix);
  const submitted = submissions(view, entries);
  assert.deepEqual(
    submitted.map(({ filters }) => filters),
    choices.map(({ value }) => ({ ...scope, task: value })),
  );
  for (const { label, filters } of submitted) {
    assert.ok(label.includes(filters.task));
    assert.ok(label.includes("skill"));
  }
  assert.deepEqual(entries, before);
});

test("a large index keeps all 140,000 task choices through the final button", () => {
  const entries = Array.from({ length: 10_000 }, (_, i) =>
    entry(
      `converter-${i}`,
      `Converter ${i}`,
      Array.from({ length: 14 }, (_, j) => `document ${i} to format ${j}`),
    ),
  );
  const view = taskCompletionPreviewView(entries, {}, "convert document ");
  assert.equal(view.announcement, "140000 matching tasks");
  const form = view.body.find((node) => node.tag === "form");
  const list = form.children.find((node) => node.tag === "ul");
  assert.equal(list.children.length, 140_000);
  const [last] = elements([list.children.at(-1)], "button");
  assert.equal(
    renderedAttributes(last).value,
    "convert document 9999 to format 13",
  );
  assert.match(
    renderNodes(last.children),
    /Choice 140000\..*1 result.*Converter 9999/,
  );
});

test("examples attribute the type and task separately in visible and keyboard labels", () => {
  const common = "a document from the research archive to ";
  const entries = [
    entry("one", "First", [common + "PDF", common + "P\0DF"], {
      kind: "tool",
      kindOrigin: "worked-out",
    }),
    entry("two", "Second", [common + "text"], { origin: "worked-out" }),
  ];
  const view = taskCompletionPreviewView(entries, {}, "convert " + common);
  const submitted = submissions(view, entries);
  const buttons = elements(view.body, "button");
  const details = [
    "First (tool), type worked out by Tool Belts and task stated by the source",
    "Second (skill), type stated by the source and task worked out by Tool Belts",
  ];
  for (const [index, expected] of details.entries()) {
    assert.ok(renderNodes(buttons[index].children).includes(expected));
    assert.ok(submitted[index].label.includes(expected));
  }
  const unavailable = elements(view.body, "li").find((item) =>
    renderNodes(item.children).includes("Unavailable."),
  );
  assert.ok(renderNodes(unavailable.children).includes(details[0]));
});

test("distinct IDs count once per task and same-name examples remain distinguishable", () => {
  const first = entry("red", "Twin", ["a file", "a file to CSV"]);
  const second = entry("blue", "Twin", ["a file", "a file to JSON"]);
  const entries = [first, structuredClone(first), second];
  const view = taskCompletionPreviewView(entries, {}, "convert a file");
  const [both, csv, json] = submissions(view, entries);
  assert.match(both.label, /2 results/);
  assert.deepEqual(csv.filters, { task: "convert a file to CSV" });
  assert.deepEqual(json.filters, { task: "convert a file to JSON" });
  assert.match(csv.label, /Twin \(skill, item 1\)/);
  assert.match(json.label, /Twin \(skill, item 2\)/);
});

test("examples with identical UTF-8 names get distinct item numbers in both labels", () => {
  const common = "a document from the research archive to ";
  const entries = [
    entry("one", "Doc\uD800", [common + "PDF"]),
    entry("two", "Doc\uFFFD", [common + "text"]),
  ];
  const view = taskCompletionPreviewView(entries, {}, "convert " + common);
  const buttons = elements(view.body, "button");
  assert.equal(buttons.length, 2);
  for (const [index, button] of buttons.entries()) {
    const expected = `Doc\uFFFD (skill, item ${index + 1})`;
    const visible = Buffer.from(renderNodes(button.children)).toString("utf8");
    assert.ok(visible.includes(expected));
    assert.ok(button.attrs["aria-label"].includes(expected));
  }
});

test("a NUL-only example name stays visible in both labels and unavailable tasks", () => {
  const common = "a document from the research archive to ";
  const entries = [entry("one", "\0", [common + "PDF", common + "P\0DF"])];
  const view = taskCompletionPreviewView(entries, {}, "convert " + common);
  const [button] = elements(view.body, "button");
  const expected = "For example, \uFFFD (skill)";
  assert.ok(renderNodes(button.children).includes(expected));
  assert.ok(button.attrs["aria-label"].includes(expected));
  const [, unavailable] = elements(view.body, "li");
  assert.ok(renderNodes(unavailable.children).includes(expected));
});

test("invisible example names have a visible fallback in every task label", () => {
  const common = "a document from the research archive to ";
  for (const name of [
    "\u200B",
    " \u200D\t\u2060\uFE0F ",
    "\u2800",
    " \u2800\u200D\u2800 ",
  ]) {
    const entries = [entry("one", name, [common + "PDF", common + "P\0DF"])];
    const view = taskCompletionPreviewView(entries, {}, "convert " + common);
    const [button] = elements(view.body, "button");
    const [, unavailable] = elements(view.body, "li");
    const expected = "For example, Unnamed item (skill)";
    assert.ok(renderNodes(button.children).includes(expected));
    assert.ok(renderedAttributes(button)["aria-label"].includes(expected));
    assert.ok(renderNodes(unavailable.children).includes(expected));
  }
});

test("lookalike examples keep their item numbers across buttons and unavailable rows", () => {
  const common = "a document from the research archive to ";
  for (const [name, variant] of [
    ["Doc", "Do\u200Bc"],
    ["Unnamed item", "\u200B"],
    ["Unnamed item", "\u2800"],
  ]) {
    const entries = [
      entry("one", name, [common + "PDF"]),
      entry("two", variant, [common + "text", common + "te\0xt"]),
    ];
    const view = taskCompletionPreviewView(entries, {}, "convert " + common);
    const buttons = elements(view.body, "button");
    const { keyboardOrder } = checkKeyboardReadingOrder(view);
    const first = name + " (skill, item 1)";
    const second = name + " (skill, item 2)";
    for (const [index, expected] of [first, second].entries()) {
      assert.ok(renderNodes(buttons[index].children).includes(expected));
      assert.ok(keyboardOrder[index].label.includes(expected));
    }
    const unavailable = elements(view.body, "li")[2];
    assert.ok(renderNodes(unavailable.children).includes(second));
  }
});

test("shortening a long shared prefix keeps the suffix, full keyboard label and exact submitted value", () => {
  const common =
    "a collection of research notes & annotations from the archive ";
  const objects = [common + "to <text>", common + "to HTML"];
  const entries = [entry("archive", "A & B", objects, { kind: "tool" })];
  const view = taskCompletionPreviewView(
    entries,
    { kind: "tool", task: "old task" },
    "convert " + common,
  );
  const submitted = submissions(view, entries);
  assert.deepEqual(
    submitted.map(({ filters }) => filters),
    objects.map((object) => ({ kind: "tool", task: "convert " + object })),
  );
  for (const { label, filters } of submitted)
    assert.ok(label.includes(filters.task));
  const buttons = elements(view.body, "button");
  for (const [index, button] of buttons.entries()) {
    const ordinal = `Choice ${index + 1}. `;
    assert.ok(button.children.join("").startsWith(ordinal));
    assert.ok(submitted[index].label.startsWith(ordinal));
  }
  assert.match(buttons[0].children.join(""), /….*to <text>/);
  assert.match(buttons[1].children.join(""), /….*to HTML/);
  assert.doesNotMatch(renderNodes(view.body), /<text>|A & B/);
});

test("shortening keeps the combining slash on the equals sign in a formula", () => {
  const common = "the archived formulas containing x =";
  const prefix = "find " + common;
  const entries = [
    entry("formulas", "Formulas", [common + "\u0338 y", common + " y"], {
      verb: "find",
    }),
  ];
  const view = taskCompletionPreviewView(entries, {}, prefix);
  const [unequal, equal] = elements(view.body, "button");
  assert.match(
    renderNodes(unequal.children),
    /^Choice 1\. find the archived formulas containing x =\u0338 y —/,
  );
  assert.match(renderNodes(equal.children), /^Choice 2\. … y —/);
  const submitted = submissions(view, entries);
  assert.deepEqual(
    submitted.map(({ filters }) => filters.task),
    [prefix + "\u0338 y", prefix + " y"],
  );
  for (const { label, filters } of submitted)
    assert.ok(label.includes(filters.task));
});

test("a long prefix ending after an emoji joiner keeps the whole emoji visible", () => {
  const common = "a collection of archived notes about 👩\u200D";
  const object = common + "🔬";
  const entries = [entry("notes", "Notes", [object])];
  const view = taskCompletionPreviewView(entries, {}, "convert " + common);
  const [button] = elements(view.body, "button");
  assert.ok(renderNodes(button.children).includes("convert " + object));
});

test("case-equivalent choices retain the active spelling without merging different spacing", () => {
  const entries = [
    entry("one", "One", ["a file", "a FILE"]),
    entry("two", "Two", ["a  file"]),
  ];
  const task = "CONVERT A File";
  const view = taskCompletionPreviewView(entries, { task });
  assert.deepEqual(
    submissions(view, entries).map(({ filters }) => filters),
    [{ task }, { task: "convert a  file" }],
  );
});

test("two tasks on the same example remain distinct when spoken spacing collapses", () => {
  const entries = [entry("shared", "Shared", ["a file", "a  file"])];
  const view = taskCompletionPreviewView(entries, {}, "convert a");
  const choices = submissions(view, entries);
  assert.deepEqual(
    choices.map(({ filters }) => filters.task),
    ["convert a file", "convert a  file"],
  );
  assert.notEqual(choices[0].label, choices[1].label);
});

test("a task ending in a choice number cannot duplicate another button", () => {
  const objects = ["a file", "a  file", "a file, choice 1"];
  const entries = [
    entry("shared", "Shared", objects),
    entry("a", "A", [objects[0]]),
    entry("b", "B", [objects[2]]),
  ];
  const view = taskCompletionPreviewView(entries, {}, "convert a");
  const choices = submissions(view, entries);
  const visible = elements(view.body, "button").map((button) =>
    button.children.join("").replace(/\s+/g, " "),
  );
  assert.equal(new Set(visible).size, 3);
  assert.equal(new Set(choices.map(({ label }) => label)).size, 3);
  assert.deepEqual(
    choices.map(({ filters }) =>
      applyIndexFilters(entries, filters).map(({ id }) => id),
    ),
    [["shared", "a"], ["shared"], ["shared", "b"]],
  );
});

test("typing past Greek sigma keeps all matches under their exact task keys", () => {
  const entries = [
    entry("one", "One", ["ΑΣΤΕΡΙ"]),
    entry("two", "Two", ["αστερι"]),
    entry("three", "Three", ["αςτερι"]),
  ];
  for (const prefix of ["Α", "ΑΣ", "ΑΣΤ", "ασ", "αΣ"]) {
    const choices = buildTaskCompletionPreview(
      entries,
      {},
      "convert " + prefix,
    );
    assert.deepEqual(
      choices.map(({ value, count }) => [value, count]),
      [
        ["convert ΑΣΤΕΡΙ", 2],
        ["convert αςτερι", 1],
      ],
      prefix,
    );
  }
});

test("shortened choices preserve line endings in both the rendered label and submitted task", () => {
  const common = "the archived notes\r\nfrom the research collection to ";
  const object = common + "PDF\rwith &#13; annotations";
  const entries = [entry("notes", "Notes", [object])];
  const view = taskCompletionPreviewView(entries, {}, "convert " + common);
  const [button] = elements(view.body, "button");
  const task = "convert " + object;
  assert.ok(renderedAttributes(button)["aria-label"].includes(task));
  assert.equal(submissions(view, entries)[0].filters.task, task);
});

test("rendered task buttons preserve CRLF, CR, LF and literal references through submission", () => {
  const objects = [
    "a PDF\r\nto text",
    "a PDF\rto text",
    "a PDF\nto text",
    "a PDF&#13;to text",
  ];
  for (const object of objects) {
    const entries = [entry("pdf", "PDF", [object])];
    const view = taskCompletionPreviewView(entries, {}, "convert a PDF");
    const [submitted] = submissions(view, entries);
    assert.equal(submitted.filters.task, "convert " + object);
  }
});

for (const [name, character] of [
  ["a lone high surrogate", "\uD800"],
  ["a lone low surrogate", "\uDC00"],
  ["NUL", "\0"],
]) {
  test(
    "a task containing " + name + " explains why it cannot be submitted",
    () => {
      const entries = [
        entry("one", "Converter", ["a" + character + "b"], { kind: "tool" }),
      ];
      const view = taskCompletionPreviewView(entries, {});
      assert.deepEqual(elements(view.body, "button"), []);
      assert.deepEqual(elements(view.body, "form"), []);
      assert.deepEqual(accessibilityProblems(view), []);
      assert.match(view.announcement, /1 unavailable/i);
      const html = renderNodes(view.body);
      assert.ok(!html.includes(character));
      assert.match(html, /unavailable.*cannot be submitted exactly/i);
      assert.match(html, /1 result.*Converter.*task stated by the source/);
    },
  );
}

test("only exact choices submit alongside tasks that would turn into the same text", () => {
  const entries = [
    entry("invalid", "Unavailable example", ["a\0b", "a\uD800b"]),
    entry("replacement", "Literal replacement", ["a\uFFFDb"]),
    entry("pair", "Surrogate pair", ["a\uD83D\uDCC4b"]),
  ];
  const view = taskCompletionPreviewView(
    entries,
    { task: "CONVERT A\0B" },
    "convert a",
  );
  assert.deepEqual(
    submissions(view, entries).map(({ filters }) => filters.task),
    ["convert a\uFFFDb", "convert a\uD83D\uDCC4b"],
  );
  assert.match(view.announcement, /4 matching tasks.*2 unavailable/i);
});

test("a long prefix ending inside a surrogate pair keeps the complete task visible", () => {
  const common = "a".repeat(42);
  const task = "convert " + common + "📄";
  const entries = [entry("one", "One", [common + "📄"])];
  const view = taskCompletionPreviewView(entries, {}, task.slice(0, -1));
  assert.ok(renderNodes(view.body).isWellFormed());
  assert.ok(elements(view.body, "button")[0].children.join("").includes(task));
  assert.equal(submissions(view, entries)[0].filters.task, task);
});

test("a refreshed scope or unmatched prefix leaves no stale choice", () => {
  const entries = [entry("one", "One", ["a PDF"])];
  assert.equal(buildTaskCompletionPreview(entries, {}, "convert").length, 1);
  for (const [filters, prefix] of [
    [{}, "PDF"],
    [{ kind: "belt" }, "convert"],
    [{ category: "other" }, "convert"],
  ]) {
    const view = taskCompletionPreviewView(entries, filters, prefix);
    assert.deepEqual(accessibilityProblems(view), []);
    assert.match(view.announcement, /No matching tasks/);
    assert.deepEqual(elements(view.body, "form"), []);
    assert.doesNotMatch(renderNodes(view.body), /One/);
  }
});
