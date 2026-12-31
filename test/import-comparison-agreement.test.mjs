import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import * as summary from "../packages/picker/src/import-revision-review.ts";
import * as detailed from "../packages/picker/src/import-revision-review-diff.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const check = {
  kind: "skill",
  name: "check",
  repo: "github.com/example-org/site",
  path: "skills/check",
  commit: "a".repeat(40),
};
const publish = { ...check, name: "publish", path: "skills/publish" };
const docsCheck = { ...check, repo: "github.com/example-org/docs" };

function fingerprint(digit) {
  return "sha256:" + digit.repeat(64);
}

function tool(name, digit) {
  return { name, fingerprint: fingerprint(digit) };
}

const site = {
  kind: "tool",
  server: "site",
  url: "https://tools.example.org/site",
  tools: [tool("search", "1"), tool("list", "2"), tool("export", "3")],
};
const docs = {
  kind: "tool",
  server: "docs",
  url: "https://tools.example.org/docs",
  tools: [tool("search", "4")],
};
const original = {
  format_version: 1,
  name: "site-review",
  version: "1.0.0",
  description: "Review a site",
  items: [check, publish, docsCheck, site, docs],
};

async function preview(belt) {
  let fetches = 0;
  async function* chunks() {
    yield new TextEncoder().encode(JSON.stringify(belt));
  }
  const result = await previewImport(
    { kind: "file", path: "site-review.json" },
    {
      async openFile() {
        return { isFile: true, chunks: chunks() };
      },
      async fetch() {
        fetches++;
        assert.fail("Local previews must not fetch anything");
      },
    },
  );
  assert.equal(fetches, 0);
  assert.equal(result.status, "preview", JSON.stringify(result.problems));
  return result;
}

function key(row) {
  return row.kind === "skill"
    ? `skill:${row.repo}:${row.path}`
    : `tool:${row.server}:${row.tool}`;
}

function byMember(rows) {
  const index = new Map(rows.map((row) => [key(row), row]));
  assert.equal(index.size, rows.length, "duplicate member in comparison");
  return index;
}

function assertChanges(previous, current, brief, full, expected) {
  const before = byMember(previous.rows);
  const after = byMember(current.rows);
  const revised = new Map();
  for (const row of brief.revised) {
    const id = key(row.current);
    assert.equal(row.change, "revised");
    assert.deepEqual(row.previous, before.get(id));
    assert.deepEqual(row.current, after.get(id));
    const fields = Object.fromEntries(
      row.fields.map(({ field, before, after }) => [field, [before, after]]),
    );
    assert.equal(Object.keys(fields).length, row.fields.length);
    revised.set(id, fields);
  }
  assert.equal(revised.size, brief.revised.length);

  const changed = new Map();
  for (const [id, row] of byMember(full.changed)) {
    const fields = {};
    const names =
      row.kind === "skill"
        ? ["name", "provider", "commit"]
        : ["fingerprint", "address"];
    for (const name of names) {
      const suffix = name[0].toUpperCase() + name.slice(1);
      const oldValue = row[`previous${suffix}`];
      const newValue = row[`current${suffix}`];
      assert.equal(oldValue, before.get(id)[name]);
      assert.equal(newValue, after.get(id)[name]);
      assert.equal(row[`${name}Changed`], oldValue !== newValue);
      if (oldValue !== newValue) fields[name] = [oldValue, newValue];
    }
    changed.set(id, fields);
  }
  assert.deepEqual(revised, changed);
  assert.deepEqual(revised, expected);
}

function assertCurrentReview(view, current, previous, section, changes) {
  const html = renderPage(view);
  const comparison = view.body.filter(
    (node) => node.attrs?.["aria-label"] === section,
  );
  assert.equal(comparison.length, 1);
  const diff = renderNodes(comparison);
  assert.doesNotMatch(diff, /<(?:form|button|input)\b/);
  for (const fields of changes.values()) {
    for (const [before, after] of Object.values(fields)) {
      assert.ok(
        diff.includes(`>${before}<`),
        `Missing previous value in ${section}: ${before}`,
      );
      assert.ok(
        diff.includes(`>${after}<`),
        `Missing current value in ${section}: ${after}`,
      );
    }
  }

  // Check the table separately so values in the comparison cannot stand in for missing rows.
  const bodies = [...html.matchAll(/<tbody>(.*?)<\/tbody>/gs)];
  assert.equal(bodies.length, 1);
  const rows = [...bodies[0][1].matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) =>
    [...row.matchAll(/<(?:td|dd)>(?:<code>)?([^<]+)/g)].map(
      ([, value]) => value,
    ),
  );
  assert.deepEqual(
    rows,
    current.rows.map((row) =>
      row.kind === "skill"
        ? [row.kind, row.name, row.provider, row.repo, row.path, row.commit]
        : [row.kind, row.tool, row.server, row.address, row.fingerprint],
    ),
  );
  assert.deepEqual(
    [...html.matchAll(/name="previewId" value="([^"]+)"/g)].map(
      (match) => match[1],
    ),
    [importPreviewBinding(current)],
  );
  assert.ok(!html.includes(importPreviewBinding(previous)));
  assert.equal(
    html.split(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`).length - 1,
    1,
  );
}

async function compare(
  belt,
  {
    added = [],
    removed = [],
    changes = new Map(),
    unchanged,
    metadata = [],
    reordered = false,
  },
) {
  const previous = await preview(original);
  const current = await preview(belt);
  const snapshots = structuredClone([previous, current]);
  const brief = summary.compareImportPreviews(previous, current);
  const full = detailed.compareImportPreviews(previous, current);
  const membersChanged = added.length + removed.length + changes.size > 0;
  assert.equal(brief.sameBeltIdentity, true);
  assert.equal(brief.status, membersChanged ? "changed" : "unchanged");
  assert.equal(full.status, "compared");
  assert.equal(full.readOnly, true);
  assert.equal(full.requiresFullReview, true);
  assert.equal(full.hasMemberChanges, membersChanged);
  assert.equal(full.hasMetadataChanges, metadata.length > 0);
  assert.equal(full.hasChanges, membersChanged || metadata.length > 0);
  assert.deepEqual(full.metadataChanges, metadata);
  assert.equal(full.reordered, reordered);
  assert.equal(brief.unchangedCount, unchanged);
  assert.equal(full.unchangedCount, unchanged);

  for (const [group, expected, present, absent] of [
    ["added", added, "current", "previous"],
    ["removed", removed, "previous", "current"],
  ]) {
    const rows = brief[group].map((entry) => {
      assert.equal(entry.change, group);
      assert.equal(entry[absent], null);
      return entry[present];
    });
    const members = byMember(rows);
    assert.deepEqual(members, byMember(full[group]));
    assert.deepEqual(members, byMember(expected));
  }
  assertChanges(previous, current, brief, full, changes);

  for (const [section, view, read] of [
    [
      "Changes from previous preview",
      summary.importRevisionReviewView(current, { previous }),
      (values) =>
        summary.readImportRevisionReviewAction(values, current, { previous }),
    ],
    [
      "Revision comparison",
      detailed.importRevisionReviewView(previous, current),
      (values) =>
        detailed.readImportRevisionReviewAction(values, previous, current),
    ],
  ]) {
    assertCurrentReview(view, current, previous, section, changes);
    const submit = (preview) =>
      read({
        action: [IMPORT_REVIEW_CONTINUE_ACTION],
        previewId: [importPreviewBinding(preview)],
      });
    const stale = submit(previous);
    assert.equal(stale.status, "refreshed");
    assert.equal(stale.reason, "invalid-preview-binding");
    assertCurrentReview(stale.view, current, previous, section, changes);
    assert.deepEqual([previous, current], snapshots);
    const accepted = submit(current);
    assert.equal(accepted.status, "continue");
    assert.equal(accepted.preview, current);
    assert.equal(accepted.previewId, importPreviewBinding(current));
  }
  assert.deepEqual([previous, current], snapshots);
}

test("both reports distinguish renames, moves and tool changes across shared names", async () => {
  const renamed = { ...check, name: "audit" };
  const moved = { ...publish, path: "release/publish" };
  const repinned = { ...docsCheck, commit: "b".repeat(40) };
  const updated = {
    ...site,
    url: "https://tools.example.org/site-v2",
    tools: [tool("list", "2"), tool("search", "5"), tool("archive", "6")],
  };
  const address = [site.url, updated.url];
  await compare(
    {
      ...original,
      description: "Audit a site",
      items: [docs, updated, moved, repinned, renamed],
    },
    {
      added: [
        { ...moved, provider: "example-org" },
        {
          kind: "tool",
          server: "site",
          tool: "archive",
          address: updated.url,
          fingerprint: fingerprint("6"),
        },
      ],
      removed: [
        { ...publish, provider: "example-org" },
        {
          kind: "tool",
          server: "site",
          tool: "export",
          address: site.url,
          fingerprint: fingerprint("3"),
        },
      ],
      changes: new Map([
        [key(check), { name: [check.name, renamed.name] }],
        [key(docsCheck), { commit: [docsCheck.commit, repinned.commit] }],
        [
          "tool:site:search",
          { fingerprint: [fingerprint("1"), fingerprint("5")], address },
        ],
        ["tool:site:list", { address }],
      ]),
      unchanged: 1,
      metadata: [
        {
          field: "description",
          previous: original.description,
          current: "Audit a site",
        },
      ],
      reordered: true,
    },
  );
});

test("only the detailed report counts metadata edits as changes", async () => {
  await compare(
    { ...original, license: "MIT", tasks: ["check links", "review pages"] },
    {
      unchanged: 7,
      metadata: [
        { field: "license", previous: null, current: "MIT" },
        {
          field: "tasks",
          previous: null,
          current: "check links, review pages",
        },
      ],
    },
  );
});

test("reordering preserves every member but still requires the current preview", async () => {
  await compare(
    { ...original, items: original.items.toReversed() },
    {
      unchanged: 7,
      reordered: true,
    },
  );
});
