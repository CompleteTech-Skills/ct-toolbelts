import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CHOOSE_ACTION,
  createImportReviewActionLoop,
} from "../packages/picker/src/import-review-action-loop.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  buildSkillToolHomonyms,
  importReviewSkillToolHomonymsSection,
  importReviewSkillToolHomonymsView,
} from "../packages/picker/src/import-review-skill-tool-homonyms.ts";
import {
  compareImportReviewToolRenames,
  importReviewToolRenamesView,
} from "../packages/picker/src/import-review-tool-renames.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const skill = {
  kind: "skill",
  name: "audit",
  repo: "github.com/example-org/site-skills",
  path: "skills/audit",
  commit: "a".repeat(40),
};

const siteTools = { package: "npm:site-tools@1.0.0" };

function tool(server, name, digit, origin = siteTools) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools: [{ name, fingerprint: `sha256:${digit.repeat(64)}` }],
  };
}

const audit = tool("site", "audit", "1");
const logs = tool("logs", "audit-log", "2", {
  url: "https://logs.example.org/mcp",
});

test.beforeEach((t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected download"),
  );
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
});

function toolRow(item) {
  const [{ name, fingerprint }] = item.tools;
  return {
    kind: "tool",
    server: item.server,
    address: item.package ?? item.url ?? null,
    tool: name,
    fingerprint,
  };
}

async function preview(items, expectedStatus = "preview") {
  const text = JSON.stringify({
    format_version: 1,
    name: "checks",
    version: "1.0.0",
    items,
  });
  const opened = [];
  const result = await previewImport(
    { kind: "file", path: "checks.yaml" },
    {
      async openFile(path) {
        opened.push(path);
        return {
          isFile: true,
          chunks: (async function* () {
            yield Buffer.from(text);
          })(),
        };
      },
      fetch,
    },
  );
  assert.deepEqual(opened, ["checks.yaml"]);
  assert.equal(result.status, expectedStatus);
  if (result.status === "preview") {
    assert.equal(result.text, text);
    assert.deepEqual(
      result.rows,
      items.map((item) =>
        item.kind === "skill"
          ? { ...item, provider: "example-org" }
          : toolRow(item),
      ),
    );
  }
  return result;
}

function assertLabels(result, labels = [], positions = []) {
  const summary = buildSkillToolHomonyms(result);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.approval, "none");
  assert.equal(summary.totalRows, result.rows.length);
  assert.equal(summary.ambiguousOccurrenceCount, positions.length);
  assert.equal(summary.ambiguousGroupCount, labels.length ? 1 : 0);
  const html = renderNodes([importReviewSkillToolHomonymsSection(result)]);
  assert.doesNotMatch(html, /<(?:form|input|button|a)\b/i);
  if (!labels.length) {
    assert.deepEqual(summary.groups, []);
    assert.doesNotMatch(html, /<table\b/);
    return;
  }

  assert.equal(summary.groups.length, 1);
  const [group] = summary.groups;
  assert.equal(group.normalizedLabel, "audit");
  assert.equal(group.kindSummary, "skill-and-tool");
  assert.equal(group.hasSkill, true);
  assert.equal(group.hasTool, true);
  assert.deepEqual(group.displayLabels, labels);
  assert.equal(group.hasCaseVariants, labels.length > 1);
  assert.deepEqual(
    group.occurrences.map((o) => o.rowPosition),
    positions,
  );

  const rows = html.match(/<tr>\s*<td>.*?<\/tr>/gs) ?? [];
  assert.equal(rows.length, positions.length);
  for (const [i, position] of positions.entries()) {
    const occurrence = group.occurrences[i];
    const row = result.rows[position - 1];
    assert.equal(occurrence.rowIndex, position - 1);
    assert.equal(occurrence.rowRef, `row-${position}`);
    assert.equal(occurrence.kind, row.kind);
    assert.equal(occurrence.name, row.name ?? row.tool);
    assert.ok(rows[i].includes(`Row ${position} (${occurrence.rowRef})`));
    assert.ok(rows[i].includes(`>${occurrence.name}<`));
    const fields =
      row.kind === "skill"
        ? ["repo", "path", "commit"]
        : ["server", "address", "fingerprint"];
    for (const field of fields) {
      assert.equal(occurrence[field], row[field]);
      if (row[field] !== null) {
        assert.ok(
          rows[i].includes(`>${row[field]}<`),
          `missing ${field} for row ${position}`,
        );
      }
    }
  }
}

function compare(previous, current) {
  const comparison = compareImportReviewToolRenames(
    { label: "previous", result: previous },
    { label: "current", result: current },
  );
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  const html = renderNodes(importReviewToolRenamesView(comparison).body);
  assert.doesNotMatch(html, /<(?:form|input|button|a)\b/i);
  if (comparison.status === "unavailable")
    assert.doesNotMatch(html, /<table\b/);
  return comparison;
}

function continueWith(id) {
  return { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [id] };
}

function assertTransition(
  previous,
  current,
  pairs,
  previousOnly = [],
  currentOnly = [],
) {
  const comparison = compare(previous, current);
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.candidates,
    pairs.map(([before, after]) => ({
      hint: "shared-address-and-tool-name",
      previous: toolRow(before),
      current: toolRow(after),
    })),
  );
  assert.deepEqual(comparison.previousOnly, previousOnly.map(toolRow));
  assert.deepEqual(comparison.currentOnly, currentOnly.map(toolRow));

  const stale = readImportReviewAction(
    continueWith(importPreviewBinding(previous)),
    current,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  const previewId = importPreviewBinding(current);
  assert.deepEqual(readImportReviewAction(continueWith(previewId), current), {
    status: "continue",
    previewId,
    preview: current,
  });
}

test("a tool rename creates a skill collision that survives reordering and a case change", async () => {
  const original = tool("site", "inspect", "3");
  const before = await preview([skill, original, logs]);
  assertLabels(before);

  const exact = await preview([skill, audit, logs]);
  assertTransition(before, exact, [[logs, logs]], [original], [audit]);
  assertLabels(exact, ["audit"], [1, 2]);

  const reordered = await preview([logs, skill, audit]);
  assertTransition(exact, reordered, [
    [audit, audit],
    [logs, logs],
  ]);
  assertLabels(reordered, ["audit"], [2, 3]);

  // The same address and fingerprint still require an exact tool name for a hint.
  const upper = tool("site", "Audit", "1");
  const variant = await preview([logs, skill, upper]);
  assertTransition(reordered, variant, [[logs, logs]], [audit], [upper]);
  assertLabels(variant, ["audit", "Audit"], [2, 3]);

  const distinct = tool("site", "audit-site", "4");
  const corrected = await preview([logs, skill, distinct]);
  assertTransition(variant, corrected, [[logs, logs]], [upper], [distinct]);
  assertLabels(corrected);
});

test("shared names and addresses retain every possible pairing without selecting a server", async () => {
  const mirror = tool("mirror", "audit", "5");
  const local = tool("local", "audit", "6", {});
  const remote = tool("remote", "audit", "7", {
    url: "https://old.example.org/mcp",
  });
  const previous = await preview([skill, audit, mirror, local, remote]);
  assertLabels(previous, ["audit"], [1, 2, 3, 4, 5]);

  const renamed = tool("new-site", "audit", "8");
  const moved = { ...remote, url: "https://new.example.org/mcp" };
  const revised = {
    ...skill,
    repo: "github.com/example-org/new-skills",
    commit: "b".repeat(40),
  };
  const current = await preview([mirror, moved, revised, renamed, local]);
  // The two package servers match in all four combinations. A missing
  // address or a changed URL leaves the other two rows unmatched.
  assertTransition(
    previous,
    current,
    [
      [audit, mirror],
      [audit, renamed],
      [mirror, mirror],
      [mirror, renamed],
    ],
    [local, remote],
    [moved, local],
  );
  assertLabels(current, ["audit"], [1, 2, 3, 4, 5]);
});

test("invalid replacement clears the collision and retires the active review", async (t) => {
  const valid = await preview([skill, audit, logs]);
  assertLabels(valid, ["audit"], [1, 2]);
  const invalid = await preview(
    [skill, audit, { ...logs, server: audit.server }],
    "invalid",
  );
  assert.equal(buildSkillToolHomonyms(invalid), null);
  assert.equal(importReviewSkillToolHomonymsSection(invalid), null);
  for (const comparison of [compare(valid, invalid), compare(invalid, valid)]) {
    assert.equal(comparison.status, "unavailable");
    assert.deepEqual(comparison.candidates, []);
    assert.deepEqual(comparison.previousOnly, []);
    assert.deepEqual(comparison.currentOnly, []);
  }

  const onSelect = t.mock.fn();
  const loop = createImportReviewActionLoop({
    initialResult: valid,
    loadFixture: () => invalid,
    onSelect,
  });
  const oldId = loop.getCurrentPreviewId();
  assert.ok(oldId);
  const replacement = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    fixtureId: ["invalid"],
  });
  assert.equal(loop.getCurrentPreviewId(), null);
  const stale = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION](
    continueWith(oldId),
  );
  assert.equal(loop.getCurrentPreviewId(), null);
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.equal(onSelect.mock.callCount(), 0);
  for (const html of [
    replacement.main,
    stale.main,
    renderNodes(importReviewSkillToolHomonymsView(invalid).body),
  ]) {
    assert.match(html, /Belt is invalid/);
    assert.doesNotMatch(
      html,
      /<table\b|Ambiguous visible names|previewId|import-review-continue/,
    );
    assert.ok(!html.includes(skill.commit));
    assert.ok(!html.includes(audit.tools[0].fingerprint));
  }
});

test("collision review offers only continue and cancel and rejects item actions", async () => {
  const current = await preview([skill, audit, logs]);
  const snapshot = structuredClone(current);
  const html = renderNodes(importReviewSkillToolHomonymsView(current).body);
  assert.match(html, /Ambiguous visible names/);
  assert.ok(html.includes(logs.tools[0].fingerprint));
  assert.deepEqual(
    [...html.matchAll(/name="action" value="([^"]+)"/g)].map((m) => m[1]),
    [IMPORT_REVIEW_CONTINUE_ACTION, IMPORT_REVIEW_CANCEL_ACTION],
  );
  for (const action of ["download", "install", "save"]) {
    const refused = readImportReviewAction(
      { action: [action], previewId: [importPreviewBinding(current)] },
      current,
    );
    assert.equal(refused.status, "refreshed");
    assert.equal(refused.reason, "invalid-action");
  }
  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    current,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(current, snapshot);
});
