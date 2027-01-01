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

test("flags keyboard-reachable native controls with aria-hidden on themselves", () => {
  const cases = [
    [
      "button",
      el("button", { id: "save-btn", "aria-hidden": "true" }, "Save"),
      /button "Save" \(#save-btn\).*by aria-hidden\./,
    ],
    [
      "input",
      el("input", {
        id: "query-input",
        "aria-label": "Search query",
        "aria-hidden": "true",
      }),
      /input "Search query" \(#query-input\).*by aria-hidden\./,
    ],
    [
      "a",
      el("a", { href: "https://example.com", "aria-hidden": " TRUE " }, "Docs"),
      /a "Docs".*by aria-hidden\./,
    ],
    [
      "select",
      el(
        "select",
        { "aria-label": "Sort order", "aria-hidden": "true" },
        el("option", { value: "a" }, "A"),
      ),
      /select "Sort order".*by aria-hidden\./,
    ],
  ];

  for (const [tag, control, pattern] of cases) {
    const problems = accessibilityProblems(view(control));
    assert.deepEqual(
      problems.map(({ rule }) => rule),
      ["keyboard"],
      `expected keyboard problem for ${tag}`,
    );
    assert.match(problems[0].message, pattern);
  }
});

test("flags nested button, input, link with href, and select beneath an aria-hidden ancestor", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "div",
        { "aria-hidden": "true" },
        el("section", {}, el("button", { id: "nested-btn" }, "Apply")),
        el("input", {
          name: "filter",
          "aria-label": "Filter items",
        }),
        el("a", { href: "https://example.com/help" }, "Help"),
        el(
          "select",
          { id: "mode-select", "aria-label": "Mode" },
          el("option", { value: "fast" }, "Fast"),
        ),
      ),
    ),
  );

  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard", "keyboard", "keyboard", "keyboard"],
  );
  assert.match(
    problems[0].message,
    /button "Apply" \(#nested-btn\).*aria-hidden ancestor/,
  );
  assert.match(
    problems[1].message,
    /input "Filter items".*aria-hidden ancestor/,
  );
  assert.match(problems[2].message, /a "Help".*aria-hidden ancestor/);
  assert.match(
    problems[3].message,
    /select "Mode" \(#mode-select\).*aria-hidden ancestor/,
  );
});

test("flags descendant setting aria-hidden to false beneath a hidden ancestor", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "div",
        { "aria-hidden": "true" },
        el(
          "button",
          { id: "override-btn", "aria-hidden": "false" },
          "Still hidden",
        ),
        el(
          "div",
          { "aria-hidden": "false" },
          el(
            "a",
            { href: "https://example.com", "aria-hidden": "false" },
            "Go",
          ),
        ),
      ),
    ),
  );

  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard", "keyboard"],
  );
  assert.match(
    problems[0].message,
    /button "Still hidden" \(#override-btn\).*aria-hidden ancestor/,
  );
  assert.match(problems[1].message, /a "Go".*aria-hidden ancestor/);
});

test("does not flag aria-hidden controls inside hidden or inert subtrees", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "div",
        { hidden: true, "aria-hidden": "true" },
        el("button", {}, "Hidden ancestor"),
      ),
      el(
        "div",
        { inert: true, "aria-hidden": "true" },
        el("button", {}, "Inert ancestor"),
      ),
      el("button", { hidden: true, "aria-hidden": "true" }, "Hidden control"),
      el("button", { inert: true, "aria-hidden": "true" }, "Inert control"),
    ),
  );

  assert.deepEqual(
    problems.filter((problem) =>
      problem.message.includes("Keyboard-reachable"),
    ),
    [],
  );
});

test("identifies unnamed controls using id or name attribute when no label or text exists", () => {
  const problems = accessibilityProblems(
    view(
      el("input", { id: "raw-id", "aria-hidden": "true", "aria-label": "" }),
      el("input", { name: "raw-name", "aria-hidden": "true" }),
    ),
  );

  const keyboard = problems.filter((problem) => problem.rule === "keyboard");
  assert.equal(keyboard.length, 2);
  assert.match(keyboard[0].message, /input #raw-id\b/);
  assert.match(keyboard[1].message, /input \[name="raw-name"\]/);
});

test("does not flag decorative text, hidden form values, disabled controls, or non-links", () => {
  assert.deepEqual(
    accessibilityProblems(
      view(
        el("span", { "aria-hidden": "true" }, "Decorative icon"),
        el("div", { "aria-hidden": "true" }, el("p", {}, "Decorative text")),
        el("input", {
          type: "hidden",
          name: "action",
          value: "search",
          "aria-hidden": "true",
        }),
        el("input", {
          type: "HIDDEN",
          name: "token",
          value: "abc",
          "aria-hidden": "true",
        }),
        el("button", { disabled: true, "aria-hidden": "true" }, "Disabled"),
        el("input", {
          type: "text",
          "aria-label": "Locked input",
          disabled: "disabled",
          "aria-hidden": "true",
        }),
        el(
          "select",
          {
            "aria-label": "Locked select",
            disabled: true,
            "aria-hidden": "true",
          },
          el("option", { value: "a" }, "A"),
        ),
        el("a", { "aria-hidden": "true" }, "Anchor without href"),
        el("button", { "aria-hidden": "false" }, "Visible button"),
        el(
          "fieldset",
          { disabled: true, "aria-hidden": "true" },
          el("legend", {}, "Locked section"),
          el("button", {}, "Locked button"),
          el("input", { type: "text", "aria-label": "Locked field" }),
        ),
      ),
    ),
    [],
  );
});

test("flags enabled control in the first legend of a disabled aria-hidden fieldset", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "fieldset",
        { disabled: true, "aria-hidden": "true" },
        el("legend", {}, el("button", { id: "legend-btn" }, "Toggle section")),
        el("button", {}, "Disabled child"),
      ),
    ),
  );

  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.match(
    problems[0].message,
    /button "Toggle section" \(#legend-btn\).*aria-hidden ancestor/,
  );
});

test("does not double-flag negative tabindex as a hidden keyboard stop", () => {
  const problems = accessibilityProblems(
    view(el("button", { tabindex: "-1", "aria-hidden": "true" }, "Excluded")),
  );
  assert.deepEqual(problems, [
    {
      rule: "keyboard",
      message: "Enabled button must not use negative tabindex.",
    },
  ]);

  const positive = accessibilityProblems(
    view(
      el(
        "button",
        { id: "pos-btn", tabindex: "1", "aria-hidden": "true" },
        "Reordered",
      ),
    ),
  );
  assert.equal(positive.length, 2);
  assert.match(positive[0].message, /Avoid positive tabindex/);
  assert.match(positive[1].message, /button "Reordered" \(#pos-btn\)/);
});

test("checks existing search view fixture and catches injected aria-hidden actions", () => {
  const baseline = searchView(sampleSearchState);
  assert.deepEqual(accessibilityProblems(baseline), []);

  const mutations = [
    [
      "search input",
      (node) => node.tag === "input" && node.attrs.id === "search-text",
      /input #search-text/,
    ],
    [
      "search button",
      (node) => node.tag === "button" && node.children.includes("Search"),
      /button "Search"/,
    ],
    [
      "view belt button",
      (node) => node.tag === "button" && node.attrs.id === "view-belt-1",
      /button "View belt: Frontend basics" \(#view-belt-1\)/,
    ],
    [
      "pick items submit button",
      (node) => node.tag === "button" && node.attrs.id === "pick-items-submit",
      /button "Choose selected" \(#pick-items-submit\)/,
    ],
  ];

  for (const [label, predicate, pattern] of mutations) {
    const altered = {
      ...baseline,
      body: withFirstMatch(baseline.body, predicate, (node) => ({
        ...node,
        attrs: { ...node.attrs, "aria-hidden": "true" },
      })),
    };
    const problems = accessibilityProblems(altered);
    assert.deepEqual(
      problems.map(({ rule }) => rule),
      ["keyboard"],
      `expected altered ${label} to fail keyboard check`,
    );
    assert.match(problems[0].message, pattern);
  }

  const wrapped = {
    ...baseline,
    body: [el("div", { "aria-hidden": "true" }, ...baseline.body)],
  };
  const wrappedProblems = accessibilityProblems(wrapped);
  assert.ok(wrappedProblems.length >= 4);
  assert.ok(
    wrappedProblems.every(
      (problem) =>
        problem.rule === "keyboard" &&
        problem.message.includes("aria-hidden ancestor"),
    ),
  );
  assert.deepEqual(accessibilityProblems(baseline), []);
});

test("checks existing loaded-items view fixture and catches injected aria-hidden unload action", () => {
  const baseline = loadedItemsView(sampleLoadedSnapshot);
  assert.deepEqual(accessibilityProblems(baseline), []);

  const altered = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) => node.tag === "button",
      (node) => ({
        ...node,
        attrs: { ...node.attrs, "aria-hidden": "true" },
      }),
    ),
  };
  const problems = accessibilityProblems(altered);
  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.match(problems[0].message, /button ".*" .*aria-hidden\./);
  assert.deepEqual(accessibilityProblems(baseline), []);
});
