import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_FIND_SOURCE_INSPECT_ACTION,
  IMPORT_FIND_SOURCE_NEXT_ACTION,
  IMPORT_FIND_SOURCE_RETURN_ACTION,
  IMPORT_FIND_SOURCE_SEARCH_ACTION,
  importFindSourceView,
  readImportFindSourceAction,
  searchImportFindSource,
} from "../packages/picker/src/import-find-source-return.ts";
import { importPreviewBinding } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fp = `sha256:${"a".repeat(64)}`;
const skill = (path, found_on) => ({
  kind: "skill",
  name: "inspect",
  repo: "github.com/publisher/skills",
  path,
  commit,
  ...(found_on === undefined ? {} : { found_on }),
});
const server = {
  kind: "tool",
  server: "server-one",
  package: "npm:@example/server@1.0.0",
  tools: [
    { name: "inspect", fingerprint: fp },
    { name: "inspect_extra", fingerprint: fp },
  ],
};

async function preview(items) {
  const text = JSON.stringify({
    format_version: 1,
    name: "find-source",
    version: "1.0.0",
    items,
  });
  const result = await previewImport(
    { kind: "file", path: "synthetic.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch() {
        assert.fail("preview must stay offline");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function controls(view) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tag === "form") out.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  view.body.forEach(walk);
  return out;
}
function submitForm(view, button) {
  const form = controls(view).find((entry) =>
    JSON.stringify(entry).includes(button),
  );
  assert.ok(form, button);
  const values = {};
  const walk = (node) => {
    if (node.tag === "input" && node.attrs.name)
      values[node.attrs.name] = [node.attrs.value ?? ""];
    for (const child of node.children ?? [])
      if (typeof child !== "string") walk(child);
  };
  walk(form);
  const actionNode = form.children.find(
    (node) => node.tag === "input" && node.attrs.name === "action",
  );
  values.action = [actionNode.attrs.value];
  if (button === "Find")
    values.newQuery = [
      form.children
        .flatMap((node) => (node.tag === "label" ? node.children : []))
        .find((node) => node.tag === "input")?.attrs.value ?? "",
    ];
  return values;
}

test("skill source inspection returns to the same query and flattened match", async () => {
  const current = await preview([
    skill("skills/first", ["skills.sh", "skillsmp"]),
    server,
    skill("skills/last"),
  ]);
  const blank = searchImportFindSource(current, "");
  const searched = readImportFindSourceAction(
    {
      ...submitForm(importFindSourceView(current, blank), "Find"),
      newQuery: ["inspect"],
    },
    blank,
    current,
  );
  let state = searched.state;
  assert.deepEqual(state.matches, [0, 1, 2, 3]);
  let matched = importFindSourceView(current, state);
  for (let i = 0; i < 3; i++) {
    const stepped = readImportFindSourceAction(
      submitForm(matched, "Next match"),
      state,
      current,
    );
    assert.equal(stepped.status, "updated");
    state = stepped.state;
    matched = stepped.view;
  }
  assert.equal(state.activeMatchIndex, 3);
  assert.ok(
    controls(matched).some((entry) =>
      JSON.stringify(entry).includes(IMPORT_FIND_SOURCE_NEXT_ACTION),
    ) === false,
  );
  const inspected = readImportFindSourceAction(
    submitForm(matched, "Inspect matched item source"),
    state,
    current,
  );
  assert.equal(inspected.status, "updated");
  const detail = renderNodes(inspected.view.body);
  assert.match(detail, /github\.com\/publisher\/skills/);
  assert.match(detail, /skills\/last/);
  assert.match(detail, /No recorded site/);
  assert.match(detail, /0123456789abcdef/);
  const returned = readImportFindSourceAction(
    submitForm(inspected.view, "Return to same query and match"),
    inspected.state,
    current,
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.state.query, "inspect");
  assert.equal(returned.state.activeMatchIndex, 3);
  assert.equal(returned.state.matches[returned.state.activeMatchIndex], 3);
  const review = readImportFindSourceAction(
    submitForm(returned.view, "Return to full review"),
    returned.state,
    current,
  );
  assert.equal(review.status, "review");
});

test("tool rows keep their server context and no neighboring skill discovery sites", async () => {
  const current = await preview([
    skill("skills/before", ["before.example"]),
    server,
    skill("skills/after", ["after.example"]),
  ]);
  const state = searchImportFindSource(current, "server-one");
  assert.deepEqual(state.matches, [1, 2]);
  const inspected = readImportFindSourceAction(
    submitForm(
      importFindSourceView(current, state),
      "Inspect matched item source",
    ),
    state,
    current,
  );
  const html = renderNodes(inspected.view.body);
  assert.match(html, /Server/);
  assert.match(html, /server-one/);
  assert.match(html, /inspect/);
  assert.doesNotMatch(html, /before\.example|after\.example|Discovery sites/);
});

test("no hits render a return action and replacement clears detail and query", async () => {
  const original = await preview([skill("skills/old", ["old.example"])]);
  const empty = searchImportFindSource(original, "absent");
  assert.match(
    renderNodes(importFindSourceView(original, empty).body),
    /No preview items match/,
  );
  assert.ok(
    controls(importFindSourceView(original, empty)).some((entry) =>
      JSON.stringify(entry).includes("Return to full review"),
    ),
  );
  const detail = readImportFindSourceAction(
    submitForm(
      importFindSourceView(original, searchImportFindSource(original, "old")),
      "Inspect matched item source",
    ),
    searchImportFindSource(original, "old"),
    original,
  ).state;
  const reordered = await preview([
    server,
    skill("skills/old", ["old.example"]),
  ]);
  assert.notEqual(
    importPreviewBinding(original),
    importPreviewBinding(reordered),
  );
  const refreshed = readImportFindSourceAction(
    {
      action: [IMPORT_FIND_SOURCE_RETURN_ACTION],
      previewId: [detail.previewId],
    },
    detail,
    reordered,
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.state.query, "");
  assert.equal(refreshed.state.detailRowIndex, null);
  assert.doesNotMatch(renderNodes(refreshed.view.body), /old\.example/);
  assert.equal(IMPORT_FIND_SOURCE_SEARCH_ACTION, "import-find-source-search");
  assert.equal(IMPORT_FIND_SOURCE_INSPECT_ACTION, "import-find-source-inspect");
  assert.equal(IMPORT_FIND_SOURCE_NEXT_ACTION, "import-find-source-next");
});
