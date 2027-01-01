import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeVersionSpanDisambiguationSection } from "../packages/picker/src/notice-version-span-disambiguation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function commitNotice(
  previous,
  current,
  name = "review",
  repository = "acme/skills",
) {
  return createUpdateNotice(warning, {
    kind: "skill",
    name,
    repository,
    previousCommit: previous,
    currentCommit: current,
  });
}

function commit(changes) {
  const chars = Array(40).fill("a");
  for (const [position, character] of Object.entries(changes)) {
    chars[Number(position) - 1] = character;
  }
  return chars.join("");
}

function text(entries) {
  return renderNodes([noticeVersionSpanDisambiguationSection(entries)])
    .replaceAll(/<[^>]*>/g, " ")
    .replaceAll(/&amp;/g, "&")
    .replaceAll(/&lt;/g, "<")
    .replaceAll(/&gt;/g, ">");
}

test("identifies a middle changed run and preserves complete notice details", () => {
  const previous = commit({ 18: "b", 19: "c", 20: "d" });
  const current = commit({ 18: "e", 19: "f", 20: "9" });
  const notice = commitNotice(previous, current, "review-skill");
  const rendered = text([{ notice, folder: "packages/review" }]);

  assert.match(rendered, /skill: review-skill \(packages\/review\)/);
  assert.match(rendered, new RegExp(previous));
  assert.match(rendered, new RegExp(current));
  assert.match(rendered, /positions 18–20: bcd → ef9/);
  assert.match(rendered, /Compare versions/);
  const html = renderNodes([
    noticeVersionSpanDisambiguationSection([{ notice }]),
  ]);
  assert.match(html, /href="https:\/\/github\.com\/acme\/skills\/compare\//);
});

test("reports separated changed runs, including first and last positions", () => {
  const previous = commit({ 1: "1", 2: "2", 20: "3", 40: "4" });
  const current = commit({ 1: "5", 2: "6", 20: "7", 40: "8" });
  const rendered = text([{ notice: commitNotice(previous, current) }]);

  assert.match(
    rendered,
    /positions 1–2: 12 → 56; position 20: 3 → 7; position 40: 4 → 8/,
  );
});

test("handles repeated digits without merging across equal characters", () => {
  const previous = `${"1".repeat(12)}${"a".repeat(28)}`;
  const current = `${"1".repeat(5)}2${"1".repeat(6)}${"a".repeat(28)}`;
  const rendered = text([{ notice: commitNotice(previous, current) }]);
  assert.match(rendered, /position 6: 1 → 2/);
});

test("renders identical IDs with an explicit no-difference message", () => {
  const id = "a".repeat(40);
  const existingNotice = commitNotice(id, "b".repeat(40));
  const notice = { ...existingNotice, currentVersion: id };
  const rendered = text([{ notice }]);
  assert.match(rendered, /none; the identifiers are identical/);
});

test("reports added positions when the current commit ID is longer", () => {
  const previous = "a".repeat(40);
  const current = `${previous}${"b".repeat(24)}`;
  const rendered = text([{ notice: commitNotice(previous, current) }]);

  assert.match(
    rendered,
    new RegExp(`positions 41–64: \\(none\\) → ${"b".repeat(24)}`),
  );
});

test("reports removed positions when the previous commit ID is longer", () => {
  const current = "a".repeat(40);
  const previous = `${current}${"b".repeat(24)}`;
  const rendered = text([{ notice: commitNotice(previous, current) }]);

  assert.match(
    rendered,
    new RegExp(`positions 41–64: ${"b".repeat(24)} → \\(none\\)`),
  );
});

test("keeps different folders in the same repository as separate notice rows", () => {
  const previous = commit({ 20: "b" });
  const current = commit({ 20: "c" });
  const entries = [
    {
      notice: commitNotice(previous, current, "same", "acme/skills"),
      folder: "one",
    },
    {
      notice: commitNotice(previous, current, "same", "acme/skills"),
      folder: "two",
    },
  ];
  const rendered = text(entries);
  assert.equal((rendered.match(/skill: same/g) ?? []).length, 2);
  assert.ok(rendered.indexOf("(one)") < rendered.indexOf("(two)"));
});

test("leaves noncommit tool versions in their existing presentation", () => {
  const notice = createUpdateNotice(warning, {
    kind: "tool",
    name: "search",
    server: "local-tools",
    previousFingerprint: `sha256:${"1".repeat(64)}`,
    currentFingerprint: `sha256:${"2".repeat(64)}`,
    changedFields: ["description"],
  });
  const rendered = text([{ notice }]);
  assert.match(rendered, /tool: search on server local-tools/);
  assert.match(rendered, /Previous version:/);
  assert.match(rendered, /sha256:/);
  assert.match(rendered, /Changed fields: description\./);
  assert.doesNotMatch(rendered, /Changed identifier characters/);
  assert.doesNotMatch(rendered, /Compare versions/);
});

test("shows the unavailable comparison detail for tool notices", () => {
  const notice = createUpdateNotice(warning, {
    kind: "tool",
    name: "search",
    server: "local-tools",
    previousFingerprint: `sha256:${"1".repeat(64)}`,
    currentFingerprint: `sha256:${"2".repeat(64)}`,
  });
  const rendered = text([{ notice }]);

  assert.match(rendered, /No comparison is available\./);
});
