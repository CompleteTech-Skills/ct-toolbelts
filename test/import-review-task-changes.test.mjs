import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  compareImportReviewTaskChanges,
  importReviewTaskChangesView,
} from "../packages/picker/src/import-review-task-changes.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

async function preview(fields = {}, pin = "a") {
  const text = JSON.stringify({
    format_version: 1,
    name: "site-checks",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "check-site",
        repo: "github.com/example-org/skills",
        path: "skills/check-site",
        commit: pin.repeat(40),
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:site-tools@1.0.0",
        tools: [{ name: "links", fingerprint: "sha256:" + pin.repeat(64) }],
      },
    ],
    ...fields,
  });
  const result = await previewImport(
    { kind: "file", path: "sample.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: () => assert.fail("Unexpected network request"),
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function render(comparison) {
  const update = renderUpdate(importReviewTaskChangesView(comparison));
  assert.doesNotMatch(update.main, /<(form|button|input|a)\b/);
  return update.main;
}

test("shows exact changes to the belt's claims with identical item pins", async () => {
  const previous = await preview({
    tasks: ["Check links", "build, test", "publish", "keep"],
    category: "Site QA",
    description: "Check\nlinks.",
  });
  const current = await preview({
    version: "1.1.0-rc.2",
    tasks: ["keep", "check links", "build", "test, publish"],
    category: "Site  QA",
    description: "Checklinks.",
  });
  assert.deepEqual(previous.rows, current.rows);
  assert.equal(previous.description, current.description);
  const snapshot = structuredClone([previous, current]);
  const comparison = compareImportReviewTaskChanges(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.deepEqual(comparison.tasks.added, [
    "check links",
    "build",
    "test, publish",
  ]);
  assert.deepEqual(comparison.tasks.removed, [
    "Check links",
    "build, test",
    "publish",
  ]);
  assert.deepEqual(comparison.category, {
    status: "changed",
    previous: "Site QA",
    current: "Site  QA",
  });
  assert.deepEqual(comparison.description, {
    status: "changed",
    previous: "Check\nlinks.",
    current: "Checklinks.",
  });

  const html = render(comparison);
  assert.match(html, /site-checks.*1\.0\.0.*1\.1\.0-rc\.2/s);
  assert.match(html, /Added tasks.*check links.*build.*test, publish/s);
  assert.match(html, /Removed tasks.*Check links.*build, test.*publish/s);
  assert.match(html, /Category changed.*Site QA.*Site  QA/s);
  assert.match(html, /Description changed.*Check\nlinks\..*Checklinks\./s);
  assert.doesNotMatch(html, /check-site|site-tools|sha256|github\.com/);
  assert.deepEqual([previous, current], snapshot);
});

test("detects different labels even when joined text, pins and versions match", async () => {
  const previous = await preview({ tasks: ["build, test", "publish"] });
  const current = await preview({ tasks: ["build", "test, publish"] });
  const { tasks } = compareImportReviewTaskChanges(previous, current);
  assert.deepEqual(tasks.added, current.belt.tasks);
  assert.deepEqual(tasks.removed, previous.belt.tasks);
});

test("reports reordering separately and ignores changes to item pins", async () => {
  const fields = {
    category: "Review",
    description: "Review",
    tasks: ["Review", "review"],
  };
  const previous = await preview(fields);
  const revised = await preview(fields, "b");
  const pinsOnly = compareImportReviewTaskChanges(previous, revised);
  assert.deepEqual(
    pinsOnly,
    compareImportReviewTaskChanges(previous, previous),
  );
  assert.match(
    importReviewTaskChangesView(pinsOnly).announcement,
    /tasks are unchanged/i,
  );

  const current = await preview({ ...fields, tasks: ["review", "Review"] });
  const comparison = compareImportReviewTaskChanges(previous, current);
  assert.deepEqual(comparison.tasks.added, []);
  assert.deepEqual(comparison.tasks.removed, []);
  assert.equal(comparison.category.status, "unchanged");
  assert.equal(comparison.description.status, "unchanged");
  const html = render(comparison);
  assert.match(html, /same tasks.*different order/i);
  assert.match(html, /Category unchanged/);
  assert.match(html, /Description unchanged/);
  assert.doesNotMatch(html, /Added tasks|Removed tasks/);
  assert.equal(html.match(/1\.0\.0/g).length, 2);
});

test("keeps repeated wording in separate fields and treats each exact task as one claim", async () => {
  const previous = await preview({ tasks: ["Review"], description: "Review" });
  const current = await preview({
    tasks: [" Review ", "review"],
    category: "Review",
  });
  // The reader requires unique labels. Also exercise repeated labels in snapshots.
  previous.belt.tasks.push("Review");
  current.belt.tasks.push("review");
  const comparison = compareImportReviewTaskChanges(previous, current);
  assert.deepEqual(comparison.tasks.added, [" Review ", "review"]);
  assert.deepEqual(comparison.tasks.removed, ["Review"]);
  assert.deepEqual(comparison.description, {
    status: "removed",
    previous: "Review",
    current: null,
  });
  assert.deepEqual(comparison.category, {
    status: "added",
    previous: null,
    current: "Review",
  });
  const html = render(comparison);
  assert.match(html, /Category added.*Review/s);
  assert.match(html, /Description removed.*Review/s);
  assert.ok(html.includes(" Review "));
});

test("distinguishes omitted fields from an empty task list and unchanged wording", async () => {
  const omitted = await preview();
  const empty = await preview({ tasks: [] });
  const stated = await preview({
    tasks: ["Read"],
    category: "Docs",
    description: "Not provided.",
  });
  const absent = compareImportReviewTaskChanges(omitted, omitted);
  assert.equal(absent.category.status, "absent");
  assert.equal(absent.description.status, "absent");
  assert.match(
    importReviewTaskChangesView(absent).announcement,
    /Neither preview lists tasks/,
  );
  const html = render(absent);
  assert.match(html, /Neither preview lists tasks/);
  assert.match(html, /Neither preview provides a category/);
  assert.match(html, /Neither preview provides a description/);
  assert.doesNotMatch(html, /unchanged/i);
  assert.match(
    render(compareImportReviewTaskChanges(omitted, empty)),
    /empty task list/i,
  );
  assert.match(
    render(compareImportReviewTaskChanges(empty, omitted)),
    /task list was removed/i,
  );

  const added = compareImportReviewTaskChanges(omitted, stated);
  assert.deepEqual(added.tasks.added, ["Read"]);
  assert.match(render(added), /Description added.*Not provided\./s);
  const removed = compareImportReviewTaskChanges(stated, omitted);
  assert.deepEqual(removed.tasks.removed, ["Read"]);
  assert.match(
    render(removed),
    /Category removed.*Docs.*Description removed.*Not provided\./s,
  );
});

test("distinguishes controls and direction marks from literal Unicode escapes", async () => {
  const previous = await preview({
    tasks: ["Read\u202enotes"],
    category: "Site\tQA",
    description: "A\tB",
  });
  const current = await preview({
    tasks: [String.raw`Read\u202enotes`],
    category: String.raw`Site\u0009QA`,
    description: String.raw`A\u0009B`,
  });
  const html = render(compareImportReviewTaskChanges(previous, current));
  assert.match(
    html,
    /Description changed.*Previous.*A\\u0009B.*Current.*A\\\\u0009B/s,
  );
  assert.match(html, /Category changed.*Site\\u0009QA.*Site\\\\u0009QA/s);
  assert.match(
    html,
    /Added tasks.*Read\\\\u202enotes.*Removed tasks.*Read\\u202enotes/s,
  );
});

test("shows supplied wording as picker text, including punctuation and markup", async () => {
  const current = await preview({
    tasks: ["Read <notes> & compare"],
    category: "<Review>",
    description: 'Check <links> & "titles".\u202e',
  });
  const comparison = compareImportReviewTaskChanges(await preview(), current);
  assert.equal(comparison.description.current, current.belt.description);
  const html = render(comparison);
  assert.ok(html.includes("Read &lt;notes&gt; &amp; compare"));
  assert.ok(html.includes("&lt;Review&gt;"));
  assert.ok(html.includes("Check &lt;links&gt; &amp; &quot;titles&quot;."));
  assert.doesNotMatch(html, /\u202e/);
});

test("declines unrelated belt names and unsuccessful previews without disclosing claims", async () => {
  const previous = await preview({ tasks: ["First claim"] });
  const other = await preview({
    name: "Site-checks",
    description: "Other claim",
  });
  const invalid = { status: "invalid", problems: [] };
  const failed = {
    status: "failed",
    reason: "not-found",
    message: "File missing",
  };
  for (const [left, right] of [
    [previous, other],
    [invalid, previous],
    [previous, failed],
    [failed, invalid],
  ]) {
    const snapshot = structuredClone([left, right]);
    const comparison = compareImportReviewTaskChanges(left, right);
    assert.equal(comparison.status, "unavailable");
    assert.equal(comparison.readOnly, true);
    assert.ok(!("tasks" in comparison));
    const html = render(comparison);
    assert.match(
      html,
      right === other ? /different belt names/i : /two successful previews/i,
    );
    assert.doesNotMatch(html, /First claim|Other claim|File missing/);
    assert.deepEqual([left, right], snapshot);
  }
});
