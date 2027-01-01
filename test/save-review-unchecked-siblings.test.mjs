import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  saveReviewUncheckedSiblingsView,
  summarizeAddedSaveItemsByUsedOrigin,
} from "../packages/picker/src/save-review-unchecked-siblings.ts";

const FP = `sha256:${"a".repeat(64)}`;
const repo = "github.com/example/skills";
const pkg = "npm:@example/docs@1.0.0";

function skill(id, path, source = repo) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name: "guide",
      repo: source,
      path,
      commit: "a".repeat(40),
    },
  };
}

function tool(id, server, names, source = pkg) {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server,
      package: source,
      tools: names.map((name) => ({ name, fingerprint: FP })),
    },
  };
}

function makeQuestion() {
  const candidates = [
    skill("used-folder", "skills/used"),
    skill("added-folder", "skills/added"),
    skill("elsewhere", "skills/guide", "github.com/other/skills"),
    tool("used-tool", "docs", ["read"]),
    tool("added-tools", "docs", ["search", "list"]),
    tool("other-origin", "docs", ["read"], "npm:@example/docs@2.0.0"),
  ];
  const used = new Set(["used-folder", "used-tool"]);
  return buildSaveQuestion({
    candidates,
    events: candidates
      .filter(({ ref }) => used.has(ref.id))
      .map(({ ref }) => ({ type: "use", item: ref })),
    job: "review docs",
    takenNames: [],
  });
}

function nodes(list) {
  return list.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...nodes(node.children)],
  );
}

test("reviews individually added folders and tools against used selected origins", () => {
  const q = makeQuestion();
  const selected = [
    q.items[0].ref,
    q.items[1].ref,
    q.items[3].ref,
    q.items[4].ref,
    q.items[5].ref,
  ];
  const summary = summarizeAddedSaveItemsByUsedOrigin(q, selected);
  assert.deepEqual(
    summary.map(({ label, relationship, usedLabels }) => [
      label,
      relationship,
      usedLabels,
    ]),
    [
      [
        q.items[1].label,
        "shares-used-origin",
        ["guide — github.com/example/skills/skills/used (skills/used)"],
      ],
      ["docs/search", "shares-used-origin", ["docs/read"]],
      ["docs/list", "shares-used-origin", ["docs/read"]],
      ["docs/read", "separate-origin", []],
    ],
  );
  assert.match(summary[0].context, /skills\/added/);
  assert.match(summary[3].detail, /2\.0\.0/);
  assert.equal(
    q.items.map(({ checked }) => checked).join(","),
    "true,false,false,true,false,false",
  );
});

test("the live review updates when the last used sibling is unchecked and restored", () => {
  const q = makeQuestion();
  const selected = [
    q.items[0].ref,
    q.items[1].ref,
    q.items[3].ref,
    q.items[4].ref,
    q.items[5].ref,
  ];
  const initial = saveReviewUncheckedSiblingsView(q, { selected });
  const initialHtml = renderNodes(initial.body);
  assert.match(
    initialHtml,
    /Shares an origin with selected used item: guide.*skills\/used/,
  );
  assert.match(
    initialHtml,
    /Shares an origin with selected used item: docs\/read/,
  );
  assert.match(initialHtml, /Separate origin/);
  assert.match(initial.announcement, /review updated/);

  const withoutUsed = selected.filter(
    ({ id }) => id !== "used-folder" && id !== "used-tool",
  );
  const changed = saveReviewUncheckedSiblingsView(q, { selected: withoutUsed });
  const changedHtml = renderNodes(changed.body);
  assert.match(
    changedHtml,
    /Separate origin from the used items that remain selected/,
  );
  assert.match(changed.announcement, /separate origin/);
  const restored = saveReviewUncheckedSiblingsView(q, { selected });
  assert.match(
    renderNodes(restored.body),
    /Shares an origin with selected used item: docs\/read/,
  );

  const controls = nodes(initial.body).filter(
    ({ attrs }) => attrs.name === "selected",
  );
  assert.deepEqual(
    controls.map(({ attrs }) => attrs.value),
    q.items.map((_, index) => String(index)),
  );
  assert.deepEqual(
    controls
      .filter(({ attrs }) => attrs.checked)
      .map(({ attrs }) => attrs.value),
    ["0", "1", "3", "4", "5"],
  );
  assert.deepEqual(
    nodes(initial.body)
      .filter(({ attrs }) => attrs.name === "choice")
      .map(({ attrs }) => attrs.value),
    q.choices,
  );
});

test("default selection reports no manually added items", () => {
  const q = makeQuestion();
  assert.deepEqual(
    summarizeAddedSaveItemsByUsedOrigin(q).map(({ label }) => label),
    [],
  );
  assert.match(
    renderNodes(saveReviewUncheckedSiblingsView(q).body),
    /No unused items are currently selected/,
  );
});
