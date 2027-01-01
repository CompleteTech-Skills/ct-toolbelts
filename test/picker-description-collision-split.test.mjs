import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerDescriptionCollisions } from "../packages/picker/src/picker-description-collisions.ts";
import { pickerResultControlContext } from "../packages/picker/src/picker-result-control-context.ts";
import { pickerResultIdentityContext } from "../packages/picker/src/picker-result-identity-context.ts";

const initialRows = [
  {
    id: "alpha-id",
    kind: "skill",
    name: "Shared result",
    description: "Use [plain] text: `keep` & check.",
    provider: "Team A",
    sources: ["skills.sh"],
    trust: "Unknown",
    scores: [],
  },
  {
    id: "beta-id",
    kind: "skill",
    name: "Shared result",
    description: "Use [plain] text: `change` & check.",
    provider: "Team A",
    sources: [],
    trust: "Unknown",
    scores: [],
  },
  {
    id: "gamma-id",
    kind: "skill",
    name: "Shared result",
    description: "Use [plain] text: `review` & check.",
    provider: null,
    sources: ["skillsmp"],
    trust: "Unknown",
    scores: [],
  },
];

function state(rows) {
  return { state: "results", text: "shared", rows, skipped: [] };
}

function elements(node, result = []) {
  if (typeof node === "string") return result;
  result.push(node);
  for (const child of node.children) elements(child, result);
  return result;
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function controlDetails(rows) {
  const view = pickerResultControlContext(state(rows));
  const nodes = view.body.flatMap((node) => elements(node));
  return rows.map((row, index) => {
    const control = nodes.find(
      (node) =>
        node.tag === "input" &&
        node.attrs.type === "checkbox" &&
        node.attrs.value === row.id,
    );
    assert.ok(control, `control exists for ${row.id}`);
    const refs = String(control.attrs["aria-describedby"]).split(/\s+/);
    const detailsId = refs.find((ref) => ref.endsWith("-details"));
    assert.equal(detailsId, `result-${index}-details`);
    assert.ok(refs.includes(`result-description-${index}`));
    const details = nodes.find((node) => node.attrs.id === detailsId);
    assert.ok(details, `details exist for ${row.id}`);
    return textContent(details);
  });
}

test("splits description collisions after provider refresh while preserving row context", () => {
  const refreshedRows = initialRows.map((row) => ({ ...row }));
  refreshedRows[0].provider = null;

  assert.deepEqual(
    refreshedRows.map((row) => row.id),
    initialRows.map((row) => row.id),
  );
  assert.deepEqual(
    refreshedRows.map(({ provider }) => provider),
    [null, "Team A", null],
  );
  for (let index = 0; index < initialRows.length; index += 1) {
    const { provider: _before, ...before } = initialRows[index];
    const { provider: _after, ...after } = refreshedRows[index];
    assert.deepEqual(after, before, `only provider changes on row ${index}`);
  }

  const initialCollision = renderNodes([
    pickerDescriptionCollisions(initialRows),
  ]);
  assert.match(initialCollision, /Original result row 1 \(alpha-id\)/);
  assert.match(initialCollision, /Original result row 2 \(beta-id\)/);
  assert.doesNotMatch(initialCollision, /gamma-id/);
  assert.match(initialCollision, /<strong>`keep`<\/strong>/);
  assert.match(initialCollision, /<strong>`change`<\/strong>/);
  assert.match(initialCollision, /\[plain\] text:/);

  const refreshedCollision = renderNodes([
    pickerDescriptionCollisions(refreshedRows),
  ]);
  assert.match(refreshedCollision, /Original result row 1 \(alpha-id\)/);
  assert.match(refreshedCollision, /Original result row 3 \(gamma-id\)/);
  assert.doesNotMatch(refreshedCollision, /beta-id/);
  assert.match(refreshedCollision, /<strong>`keep`<\/strong>/);
  assert.match(refreshedCollision, /<strong>`review`<\/strong>/);
  assert.match(refreshedCollision, /\[plain\] text:/);

  for (const rows of [initialRows, refreshedRows]) {
    const comparison = renderNodes([pickerResultIdentityContext(state(rows))]);
    assert.match(comparison, /Same-name result comparison/);
    for (const index of [0, 1, 2])
      assert.match(comparison, new RegExp(`result-${index}`));

    const details = controlDetails(rows);
    assert.match(details[0], /skills\.sh/);
    assert.match(details[1], /Team A/);
    assert.match(details[1], /None/);
    assert.match(details[2], /Provider not known/);
    assert.match(details[2], /skillsmp/);
    assert.match(
      details[0],
      rows === initialRows ? /Team A/ : /Provider not known/,
    );
  }
  const refreshedDetails = controlDetails(refreshedRows);
  assert.match(refreshedDetails[0], /Provider not known/);
  assert.match(refreshedDetails[0], /skills\.sh/);
});
