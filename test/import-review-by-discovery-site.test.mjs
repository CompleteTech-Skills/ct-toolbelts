import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  buildImportDiscoverySiteIndex,
  importReviewByDiscoverySiteView,
  readImportReviewDiscoverySiteAction as submit,
} from "../packages/picker/src/import-review-by-discovery-site.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const first = {
  kind: "skill",
  name: "audit",
  repo: "github.com/publisher/checks",
  path: "skills/one",
  commit: "a".repeat(40),
  found_on: ["skills.sh", "new-site.example", "skillsmp", "all", "missing"],
};
const second = { ...first, path: "skills/two", found_on: ["skillsmp"] };
const unlisted = { ...first, path: "skills/three", found_on: undefined };
const empty = { ...first, path: "skills/four", found_on: [] };
const server = {
  kind: "tool",
  server: "checks",
  package: "npm:@example/checks@1.0.0",
  tools: ["check_links", "check_text"].map((name) => ({
    name,
    fingerprint: "sha256:" + "b".repeat(64),
  })),
};
const items = [first, server, second, unlisted, empty];

async function file(rows = items, extra = {}) {
  const text = JSON.stringify({
    format_version: 1,
    name: "review",
    version: "1.0.0",
    items: rows,
    ...extra,
  });
  return previewImport(
    { kind: "file", path: "review.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: () => assert.fail("unexpected request"),
    },
  );
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit the fields emitted by the picker, including its current preview binding.
function form(view, button, site) {
  const target = elements(view.body, "form").find((node) =>
    elements(node.children, "button").some((b) => b.children.includes(button)),
  );
  assert.ok(target, button);
  const values = Object.fromEntries(
    elements(target.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
  if (site !== undefined) {
    const [select] = elements(target.children, "select");
    const option = select.children.find((entry) =>
      entry.children[0].startsWith(site + " ("),
    );
    assert.ok(option, site);
    values[select.attrs.name] = [option.attrs.value];
  }
  return values;
}

test("indexes every recorded site by original review position and keeps namesakes distinct", async () => {
  const preview = await file();
  assert.equal(preview.status, "preview");
  const before = structuredClone(preview);
  const index = buildImportDiscoverySiteIndex(preview);
  assert.equal(index.totalRows, 6);
  assert.deepEqual(
    index.groups.map(({ site, skills }) => [
      site,
      skills.map((s) => s.rowPosition),
    ]),
    [
      ["skills.sh", [1]],
      ["new-site.example", [1]],
      ["skillsmp", [1, 4]],
      ["all", [1]],
      ["missing", [1]],
      [null, [5, 6]],
    ],
  );
  const shared = index.groups.find((g) => g.site === "skillsmp");
  assert.deepEqual(
    shared.skills.map((s) => [s.name, s.provider, s.path, s.rowRef]),
    [
      ["audit", "publisher", "skills/one", "row-1"],
      ["audit", "publisher", "skills/two", "row-4"],
    ],
  );
  for (const value of [
    index,
    index.groups,
    shared,
    shared.skills,
    shared.skills[0],
    shared.skills[0].foundOn,
  ]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.deepEqual(preview, before);
});

test("inspects one site or missing provenance without treating a site as a provider or a link", async () => {
  const preview = await file();
  const view = importReviewByDiscoverySiteView(preview);
  const selected = submit(
    form(view, "Show skills", "new-site.example"),
    preview,
  );
  assert.equal(selected.status, "selected");
  const html = renderNodes(selected.view.body);
  assert.match(html, /Discovery site/);
  assert.match(html, /Repository provider/);
  assert.match(html, /publisher/);
  assert.match(html, /Row 1 of 6/);
  assert.ok(
    html.includes(first.repo) &&
      html.includes(first.path) &&
      html.includes(first.commit),
  );
  assert.doesNotMatch(html, /skills\/two|check_links|Continue to review|href=/);
  assert.match(selected.view.announcement, /new-site\.example/);
  const missing = submit(
    form(selected.view, "Show skills", "No recorded site"),
    preview,
  );
  assert.equal(missing.status, "selected");
  assert.equal(missing.group.site, null);
  const missingHtml = renderNodes(missing.view.body);
  assert.match(
    missingHtml,
    /Row 5 of 6.*skills\/three.*Row 6 of 6.*skills\/four/,
  );
  assert.doesNotMatch(missingHtml, /skills\/one|skills\/two|check_text/);
  assert.equal(
    submit(form(missing.view, "Cancel import"), preview).status,
    "cancelled",
  );
});

test("return restores the complete ordered review, including tools and both original actions", async () => {
  const preview = await file();
  const original = structuredClone(preview);
  const options = { previewId: "review-1", notice: "Review all items." };
  const full = importReviewByDiscoverySiteView(preview, options);
  const selection = submit(
    form(full, "Show skills", "skillsmp"),
    preview,
    options,
  );
  const back = submit(
    form(selection.view, "Return to complete list"),
    preview,
    options,
  );
  assert.equal(back.status, "returned");
  assert.deepEqual(back.view, full);
  const base = importReviewView(preview, options);
  assert.deepEqual(
    elements(back.view.body, "table"),
    elements(base.body, "table"),
  );
  assert.match(
    renderNodes(back.view.body),
    /skills\/one.*check_links.*check_text.*skills\/two/,
  );
  const proceed = form(back.view, "Continue to review");
  assert.deepEqual(proceed, form(base, "Continue to review"));
  assert.equal(submit(proceed, preview, options).preview, preview);
  assert.equal(
    submit(proceed, preview, { previewId: "review-2" }).reason,
    "invalid-preview-binding",
  );
  const cancel = form(back.view, "Cancel import");
  assert.deepEqual(cancel, form(base, "Cancel import"));
  assert.equal(submit(cancel, preview, options).status, "cancelled");
  assert.deepEqual(preview, original);
});

test("reordered file rejects stale site, return and continue forms and recomputes positions", async () => {
  const old = await file();
  const full = importReviewByDiscoverySiteView(old);
  const choose = form(full, "Show skills", "skillsmp");
  const selected = submit(choose, old);
  const current = await file([server, second, unlisted, first, empty]);
  for (const values of [
    choose,
    form(selected.view, "Return to complete list"),
    form(full, "Continue to review"),
  ]) {
    const reply = submit(values, current);
    assert.equal(reply.status, "refreshed");
    assert.equal(reply.reason, "invalid-preview-binding");
    const retry = form(reply.view, "Show skills", "skillsmp");
    assert.equal(submit(retry, current).status, "selected");
    assert.deepEqual(
      elements(reply.view.body, "table"),
      elements(importReviewView(current).body, "table"),
    );
  }
  const updated = submit(
    form(importReviewByDiscoverySiteView(current), "Show skills", "skillsmp"),
    current,
  );
  assert.deepEqual(
    updated.group.skills.map((s) => [s.rowPosition, s.path]),
    [
      [3, "skills/two"],
      [5, "skills/one"],
    ],
  );
  assert.deepEqual(
    selected.group.skills.map((s) => s.rowPosition),
    [1, 4],
  );
});

test("refuses unknown or ambiguous selections and leaves non-preview and tools-only screens alone", async () => {
  const preview = await file();
  const values = form(
    importReviewByDiscoverySiteView(preview),
    "Show skills",
    "skills.sh",
  );
  for (const invalid of [
    { ...values, site: ["publisher"] },
    { ...values, site: [] },
    { ...values, site: ["skillsmp", "skills.sh"] },
    { ...values, action: [...values.action, "import-review-continue"] },
    { ...values, fileId: [] },
    {
      ...values,
      ...form(importReviewByDiscoverySiteView(preview), "Continue to review"),
    },
  ]) {
    assert.equal(submit(invalid, preview).status, "refreshed");
  }
  const tools = await file([server]);
  assert.deepEqual(buildImportDiscoverySiteIndex(tools).groups, []);
  assert.deepEqual(
    importReviewByDiscoverySiteView(tools),
    importReviewView(tools),
  );
  const invalid = await file(items, { trusted: true });
  assert.equal(invalid.status, "invalid");
  for (const result of [
    invalid,
    { status: "failed", reason: "not-found", message: "Missing file." },
  ]) {
    assert.equal(buildImportDiscoverySiteIndex(result), null);
    assert.deepEqual(
      importReviewByDiscoverySiteView(result),
      importReviewView(result),
    );
    assert.equal(submit(values, result).status, "refreshed");
  }
});

test("a long import with only unlisted skills keeps the final review position", async () => {
  const preview = await file([
    server,
    ...Array.from({ length: 49 }, (_, i) => ({
      ...unlisted,
      path: `skills/audit-${i}`,
    })),
  ]);
  const full = importReviewByDiscoverySiteView(preview);
  const selected = submit(
    form(full, "Show skills", "No recorded site"),
    preview,
  );
  assert.equal(selected.group.skills.length, 49);
  assert.match(
    renderNodes(selected.view.body),
    /Row 51 of 51.*skills\/audit-48/,
  );
  assert.deepEqual(
    submit(form(selected.view, "Return to complete list"), preview).view,
    full,
  );
});
