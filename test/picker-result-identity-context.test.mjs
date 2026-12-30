import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerResultIdentityContext } from "../packages/picker/src/picker-result-identity-context.ts";

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Shared name",
    provider: null,
    sources: [],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function state(rows, selectedIds = [], stateName = "results") {
  return {
    state: stateName,
    text: "shared",
    rows,
    skipped:
      stateName === "offline"
        ? [{ source: "skillsmp", reason: "offline", message: "Offline" }]
        : [],
    selectedIds,
  };
}

test("compares same-name skills and belts with provider, overlapping sources, scores, and selection", () => {
  const rows = [
    row("skill-a", {
      provider: "team-a",
      sources: ["skills.sh", "skillsmp"],
      scores: [
        { source: "skills.sh", label: "Popularity", value: 8, max: 10 },
        { source: "skillsmp", label: "Popularity", value: 8, max: 100 },
      ],
    }),
    row("belt-b", {
      kind: "belt",
      provider: "team-b",
      sources: ["skillsmp", "agentskill.sh"],
    }),
  ];
  const html = renderNodes([
    pickerResultIdentityContext(state(rows, ["belt-b"])),
  ]);

  assert.match(html, /Same-name result comparison/);
  assert.match(html, /result-0/);
  assert.match(html, /result-1/);
  assert.match(html, /skill/);
  assert.match(html, /belt/);
  assert.match(html, /team-a/);
  assert.match(html, /team-b/);
  assert.match(html, /Shared sources: skillsmp/);
  assert.match(html, /skills\.sh, skillsmp/);
  assert.match(html, /skillsmp, agentskill\.sh/);
  assert.match(html, /Popularity 8 \/ 10/);
  assert.match(html, /Popularity 8 \/ 100/);
  assert.match(html, /Selected/);
  assert.match(html, /Not selected/);
  assert.doesNotMatch(html, /higher|better|trusted|ranked/i);
});

test("keeps indistinguishable rows as separate original-order references", () => {
  const identical = row("separate-id");
  const rows = [identical, { ...identical, id: "another-id" }];
  const html = renderNodes([
    pickerResultIdentityContext(state(rows, ["another-id"])),
  ]);

  assert.equal((html.match(/result-0/g) ?? []).length, 2);
  assert.equal((html.match(/result-1/g) ?? []).length, 2);
  assert.match(html, /Original result row 1/);
  assert.match(html, /Original result row 2/);
  assert.match(html, /Selected/);
  assert.equal(rows[0].id, "separate-id");
  assert.equal(rows[1].id, "another-id");
});

test("renders missing metadata and partial offline results as plain text", () => {
  const html = renderNodes([
    pickerResultIdentityContext(
      state([row("one"), row("two", { kind: "tool" })], ["one"], "offline"),
    ),
  ]);
  assert.match(html, /Provider not known/);
  assert.match(html, /No source attribution/);
  assert.match(html, /No site scores/);
  assert.match(html, /result-0/);
  assert.match(html, /result-1/);
  assert.doesNotMatch(html, /<script|javascript:/i);
});

test("does not add a comparison when no display name is shared", () => {
  assert.equal(
    pickerResultIdentityContext(
      state([row("one"), row("two", { name: "Other name" })]),
    ),
    null,
  );
  assert.equal(pickerResultIdentityContext({ state: "empty" }), null);
});
