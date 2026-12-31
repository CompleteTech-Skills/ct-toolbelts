import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { importReviewWrappedIdentitiesView } from "../packages/picker/src/import-review-wrapped-identities.ts";
import { indexFilterView } from "../packages/picker/src/index-filters.ts";
import {
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

// Manual check with these views and /picker.css at 320 CSS pixels wide
// (also try a 1280 px window at 400% zoom). Read the whole table, label and
// button without scrolling the page sideways. Tab and Shift+Tab through the
// forms. Check each focus outline on all sides, including at fieldset edges.
// Use Space on the checkbox, arrows on the select and Enter on a button.
// Select all and copy each read-only path and fingerprint. Compare the full
// values below. These tests check markup and CSS, not browser layout.
function renderExample(view) {
  const page = renderPage(view);
  const { main } = renderUpdate(view);
  assert.match(
    page,
    /<meta name="viewport" content="width=device-width, initial-scale=1">/,
  );
  assert.match(page, /<link rel="stylesheet" href="\/picker\.css">/);
  assert.ok(page.includes(`<main id="main">${main}</main>`));
  return main;
}

const repo = `github.com/example-org/${"documentation".repeat(6)}`;
const path = `skills/${"documentation".repeat(12)}/check-links`;
const fingerprint = `sha256:${"0123456789abcdef".repeat(4)}`;

test("import table and selectable fields keep complete identifiers", () => {
  const skill = {
    kind: "skill",
    name: "check-links",
    repo,
    path,
    commit: "a".repeat(40),
  };
  const tool = { name: "read_page", fingerprint };
  const server = {
    kind: "tool",
    server: "docs",
    url: "https://docs.example.org/tools",
    tools: [tool],
  };
  const belt = {
    format_version: 1,
    name: "check-docs",
    version: "1.0.0",
    items: [skill, server],
  };
  const preview = {
    status: "preview",
    belt,
    text: JSON.stringify(belt),
    description: null,
    rows: [
      { ...skill, provider: "example-org" },
      {
        kind: "tool",
        server: server.server,
        address: server.url,
        tool: tool.name,
        fingerprint,
      },
    ],
  };
  const table = renderExample(importReviewView(preview));
  assert.match(table, /<table>/);
  assert.ok(table.includes(`<dd>${repo}</dd>`));
  assert.ok(table.includes(`<dd>${path}</dd>`));
  assert.ok(table.includes(`<code>${fingerprint}</code>`));

  const stacked = renderExample(
    importReviewWrappedIdentitiesView(preview, { inputSize: 64 }),
  );
  for (const value of [path, fingerprint]) {
    const input = stacked
      .match(/<input\b[^>]*>/g)
      .find((tag) => tag.includes(`value="${value}"`));
    assert.match(input, /\breadonly\b/);
    assert.doesNotMatch(input, /\bdisabled\b/);
  }
});

test("score fieldset retains the full entry and long submit label", () => {
  const label = `Preview these score settings before applying them to ${repo}`;
  const decimal = `0.${"123456789".repeat(7)}`;
  const main = renderExample(
    scoreSettingsView(DEFAULT_SCORE_SETTINGS, [], { multiplier: [decimal] }, [
      { value: "preview", label },
    ]),
  );
  assert.match(
    main,
    /<fieldset\b[^>]*><legend>[^<]+<\/legend>.*name="multiplier".*<\/fieldset>/s,
  );
  assert.ok(main.includes(`value="${decimal}"`));
  assert.ok(main.includes(`value="preview">${label}</button>`));
});

test("search and filters retain long query, checkbox label and option text", () => {
  const name = "documentation".repeat(8);
  const main = renderExample(
    searchView({
      state: "results",
      text: path,
      skipped: [],
      rows: [
        {
          id: "docs",
          kind: "tool",
          name,
          provider: repo,
          sources: ["sample"],
          trust: "Unknown",
          scores: [],
        },
      ],
    }),
  );
  assert.ok(main.includes(`value="${path}"`));
  assert.ok(main.includes(`<label for="result-item-0">Select ${name}</label>`));
  const filters = renderExample(indexFilterView([], { task: name }));
  assert.match(filters, /<select name="task">/);
  assert.ok(filters.includes(`>${name} (no longer available)</option>`));
});

// Read the picker's flat, comma-separated rules in source order.
function declarations(selector) {
  const result = {};
  const css = PICKER_STYLE.replace(/\/\*.*?\*\//gs, "");
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const targets = selectors.trim().split(/\s*,\s*/);
    if (!targets.includes(selector)) continue;
    for (const [, property, value] of body.matchAll(
      /([\w-]+)\s*:\s*([^;]+)/g,
    )) {
      result[property] = value.trim();
    }
  }
  return result;
}

test("shipped styles allow long text to wrap without clipping or shortening values", () => {
  assert.equal(declarations("body")["overflow-wrap"], "anywhere");
  assert.equal(declarations("pre")["white-space"], "pre-wrap");
  assert.equal(declarations("button")["white-space"], "normal");
  assert.equal(declarations("button")["overflow-wrap"], "anywhere");
  assert.doesNotMatch(
    PICKER_STYLE,
    /overflow(?:-[xy])?\s*:\s*(?:hidden|clip)|white-space\s*:\s*nowrap|text-overflow\s*:\s*ellipsis|user-select\s*:\s*none/i,
  );
});

test("fieldsets can shrink and controls leave space for the keyboard outline", () => {
  assert.equal(declarations("fieldset")["min-width"], "0");
  assert.equal(declarations("legend")["max-width"], "100%");
  const focus = declarations(":focus-visible");
  assert.equal(focus.outline, "3px solid #0b4fa8");
  assert.equal(focus["outline-offset"], "2px");
  assert.equal(focus["scroll-margin"], "5px");
  for (const tag of ["button", "input", "select"]) {
    const css = declarations(tag);
    assert.equal(css["box-sizing"], "border-box", tag);
    assert.equal(css["min-width"], "0", tag);
    assert.equal(css.margin, "5px", tag);
    assert.equal(css["max-width"], "calc(100% - 10px)", tag);
  }
});
