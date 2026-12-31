import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

function withFirstMatch(nodes, predicate, update) {
  let matched = false;
  const visit = (node) => {
    if (matched || typeof node === "string") return node;
    if (predicate(node)) {
      matched = true;
      return update(node);
    }
    return { ...node, children: node.children.map(visit) };
  };
  const body = nodes.map(visit);
  assert.equal(matched, true, "expected to alter a matching view node");
  return body;
}

const sampleWarning = {
  score: "25",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer with this much loaded.",
  note: null,
  confirm: "none",
};

const sampleSearchState = {
  state: "results",
  text: "lint",
  rows: [
    {
      id: "skill-1",
      kind: "skill",
      name: "Lint helper",
      description: "Checks formatting rules.",
      provider: "Example Org",
      sources: ["skills.sh"],
      trust: "verified",
      scores: [{ source: "skills.sh", label: "Stars", value: 42, max: 100 }],
    },
    {
      id: "belt-1",
      kind: "belt",
      name: "Frontend basics",
      provider: "Team",
      sources: ["local"],
      trust: "local",
      scores: [],
    },
  ],
  skipped: [{ source: "skillsmp", reason: "offline", message: "Offline." }],
};

const sampleLoadedSnapshot = {
  loaded: [
    { id: "skill-1", kind: "skill", name: "Lint helper", tokens: 400 },
    { id: "tool-1", kind: "tool", name: "JSON formatter", tokens: 250 },
  ],
  staying: [],
  warning: sampleWarning,
};

test("flags enabled native controls excluded from tab order with negative tabindex", () => {
  const cases = [
    ["button", el("button", { tabindex: "-1" }, "Save")],
    ["button", el("button", { tabindex: "-2" }, "Cancel")],
    ["button", el("button", { tabindex: " -1 " }, "Retry")],
    ["a", el("a", { href: "https://example.com", tabindex: "-1" }, "Continue")],
    [
      "a",
      el(
        "a",
        { href: "https://example.com", disabled: true, tabindex: "-1" },
        "Open",
      ),
    ],
    [
      "select",
      el(
        "select",
        { "aria-label": "Mode", tabindex: "-1" },
        el("option", { value: "a" }, "A"),
      ),
    ],
    ["input", el("input", { "aria-label": "Query", tabindex: "-1" })],
    [
      "input",
      el("input", { type: "search", "aria-label": "Search", tabindex: "-1" }),
    ],
    [
      "input",
      el("input", {
        type: "checkbox",
        "aria-label": "Select item",
        tabindex: "-1",
      }),
    ],
  ];

  for (const [tag, control] of cases) {
    const problems = accessibilityProblems(view(control));
    assert.deepEqual(
      problems.map(({ rule }) => rule),
      ["keyboard"],
      `expected keyboard problem for ${tag}`,
    );
    assert.match(problems[0].message, new RegExp(`Enabled ${tag}\\b`));
  }
});

test("allows hidden inputs, disabled controls, non-links, and programmatic focus targets with negative tabindex", () => {
  assert.deepEqual(
    accessibilityProblems(
      view(
        el("input", {
          type: "hidden",
          name: "action",
          value: "search",
          tabindex: "-1",
        }),
        el("input", {
          type: "HIDDEN",
          name: "token",
          value: "abc",
          tabindex: "-1",
        }),
        el("button", { disabled: true, tabindex: "-1" }, "Disabled button"),
        el("button", { disabled: "", tabindex: "-1" }, "Empty disabled attr"),
        el(
          "select",
          { "aria-label": "Disabled mode", disabled: true, tabindex: "-1" },
          el("option", { value: "a" }, "A"),
        ),
        el("input", {
          type: "text",
          "aria-label": "Disabled query",
          disabled: "disabled",
          tabindex: "-1",
        }),
        el(
          "fieldset",
          { disabled: true },
          el("legend", {}, "Locked section"),
          el("button", { tabindex: "-1" }, "Locked button"),
          el("input", {
            type: "text",
            "aria-label": "Locked input",
            tabindex: "-1",
          }),
        ),
        el("a", { tabindex: "-1" }, "Anchor without href"),
        el("h2", { id: "results-heading", tabindex: "-1" }, "Results"),
        el("h3", { tabindex: "-1" }, "Details"),
        el("div", { id: "focus-region", tabindex: "-1" }, "Status"),
        el("p", { tabindex: "-1" }, "Notice"),
        el("button", { tabindex: "0" }, "Focusable button"),
        el(
          "a",
          { href: "https://example.com", tabindex: "0" },
          "Focusable link",
        ),
        el("button", { tabindex: "" }, "Empty tabindex"),
        el("button", { tabindex: "abc" }, "Invalid tabindex"),
      ),
    ),
    [],
  );
});

test("flags enabled controls inside the first legend of a disabled fieldset", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "fieldset",
        { disabled: true },
        el("legend", {}, el("button", { tabindex: "-1" }, "Toggle section")),
        el("button", { tabindex: "-1" }, "Disabled child"),
      ),
    ),
  );
  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.match(problems[0].message, /Enabled button/);
});

test("keeps existing positive-tabindex findings without duplicate diagnostics", () => {
  const positiveProblems = accessibilityProblems(
    view(
      el("div", { tabindex: "2" }),
      el("button", { tabindex: "1" }, "First"),
      el("a", { href: "https://example.com", tabindex: "+3" }, "Second"),
    ),
  );
  assert.equal(positiveProblems.length, 3);
  for (const problem of positiveProblems) {
    assert.deepEqual(problem, {
      rule: "keyboard",
      message:
        "Avoid positive tabindex and button or link roles on other elements.",
    });
  }

  const buttonWithLinkRole = accessibilityProblems(
    view(el("button", { role: "link", tabindex: "-1" }, "Mismatch")),
  );
  assert.deepEqual(buttonWithLinkRole, [
    {
      rule: "keyboard",
      message:
        "Avoid positive tabindex and button or link roles on other elements.",
    },
  ]);

  const anchorWithoutHref = accessibilityProblems(
    view(el("a", { role: "link", tabindex: "-1" }, "Placeholder")),
  );
  assert.deepEqual(anchorWithoutHref, [
    {
      rule: "keyboard",
      message:
        "Avoid positive tabindex and button or link roles on other elements.",
    },
  ]);
});

test("accepts actual search view and detects negative tabindex injected into its actions", () => {
  const baseline = searchView(sampleSearchState);
  assert.deepEqual(accessibilityProblems(baseline), []);

  const mutations = [
    [
      "search input",
      (node) => node.tag === "input" && node.attrs.id === "search-text",
    ],
    [
      "search button",
      (node) => node.tag === "button" && node.children.includes("Search"),
    ],
    [
      "result checkbox",
      (node) => node.tag === "input" && node.attrs.type === "checkbox",
    ],
    [
      "view belt button",
      (node) => node.tag === "button" && node.attrs.id === "view-belt-1",
    ],
    [
      "pick items submit button",
      (node) => node.tag === "button" && node.attrs.id === "pick-items-submit",
    ],
  ];

  for (const [label, predicate] of mutations) {
    const altered = {
      ...baseline,
      body: withFirstMatch(baseline.body, predicate, (node) => ({
        ...node,
        attrs: { ...node.attrs, tabindex: "-1" },
      })),
    };
    const problems = accessibilityProblems(altered);
    assert.deepEqual(
      problems.map(({ rule }) => rule),
      ["keyboard"],
      `expected altered ${label} to fail keyboard check`,
    );
  }
  assert.deepEqual(accessibilityProblems(baseline), []);
});

test("accepts actual loaded items view and detects negative tabindex injected into its unload action", () => {
  const baseline = loadedItemsView(sampleLoadedSnapshot);
  assert.deepEqual(accessibilityProblems(baseline), []);

  const altered = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) => node.tag === "button",
      (node) => ({
        ...node,
        attrs: { ...node.attrs, tabindex: "-1" },
      }),
    ),
  };
  const problems = accessibilityProblems(altered);
  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.match(problems[0].message, /Enabled button/);
  assert.deepEqual(accessibilityProblems(baseline), []);
});
