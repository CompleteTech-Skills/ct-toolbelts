import test from "node:test";
import assert from "node:assert/strict";
import { pickerDescriptionCollisions } from "../packages/picker/src/picker-description-collisions.ts";
import { pickerResultIdentityContext } from "../packages/picker/src/picker-result-identity-context.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const introduction =
  "This guide helps people work safely with their tools every day.";

function row(id, provider, ending, source, score, trust) {
  return {
    id,
    kind: "skill",
    name: "Field guide",
    description: `${introduction} It ${ending} carefully.`,
    provider,
    sources: [source],
    trust,
    scores: [{ source, label: "Match", value: score, max: 100 }],
  };
}

function results(rows, selectedIds) {
  return {
    state: "results",
    text: "field guide",
    rows,
    skipped: [
      { source: "offline-catalog", reason: "offline", message: "Offline" },
    ],
    selectedIds,
  };
}

function render(state) {
  return renderNodes([
    ...searchView(state).body,
    pickerDescriptionCollisions(state.rows),
    pickerResultIdentityContext(state),
  ]);
}

function assertRowMetadata(html, row, index, selected) {
  const rowStart = html.indexOf(`<li id="result-${index}">`);
  assert.notEqual(rowStart, -1, `search result row ${index} is present`);
  let depth = 0;
  let rowEnd = -1;
  for (const tag of html.slice(rowStart).matchAll(/<\/?li\b[^>]*>/g)) {
    if (tag[0].startsWith("</")) depth -= 1;
    else depth += 1;
    if (depth === 0) {
      rowEnd = rowStart + tag.index + tag[0].length;
      break;
    }
  }
  assert.notEqual(rowEnd, -1, `search result row ${index} closes`);
  const resultRow = html.slice(rowStart, rowEnd);
  assert.match(
    resultRow,
    new RegExp(`<h3 id="result-name-${index}">Field guide</h3>`),
  );
  assert.match(
    resultRow,
    new RegExp(`<dd>${row.provider ?? "Provider not known"}</dd>`),
  );
  assert.match(resultRow, new RegExp(`<dd>${row.trust}</dd>`));
  assert.match(
    resultRow,
    new RegExp(
      `<dd>${row.sources[0]}</dd>[\\s\\S]*?<li>${row.sources[0]}: Match ${row.scores[0].value} / 100</li>`,
    ),
  );

  const input = resultRow.match(/<input\b[^>]*>/)?.[0];
  assert.ok(input, `search result row ${index} has a selection input`);
  assert.match(input, new RegExp(`value="${row.id}"`));
  assert.equal(/\bchecked(?:="checked")?/.test(input), selected);

  const comparisonRows = html.match(
    /<h2>Same-name result comparison<\/h2>[\s\S]*?<ol>([\s\S]*?)<\/ol>/,
  )?.[1];
  assert.ok(comparisonRows, "same-name comparison entries are present");
  const entry = comparisonRows.match(
    new RegExp(
      `<li>((?:(?!<li>)[\\s\\S])*?Original result row ${index + 1}, result-${index}(?:(?!<li>)[\\s\\S])*?)</li>`,
    ),
  )?.[1];
  assert.ok(entry, `comparison entry belongs to result row ${index}`);
  assert.match(
    entry,
    new RegExp(`<dd>${row.provider ?? "Provider not known"}</dd>`),
  );
  assert.match(entry, new RegExp(`<dd>${row.sources[0]}</dd>`));
  assert.match(
    entry,
    new RegExp(
      `<dd>${row.sources[0]}: Match ${row.scores[0].value} / 100</dd>`,
    ),
  );
  assert.match(
    entry,
    new RegExp(`<dd>${selected ? "Selected" : "Not selected"}</dd>`),
  );
}

function assertCollisionSnippet(html, row, index) {
  const collision = html.match(
    new RegExp(
      `<p>Original result row ${index + 1} \\(${row.id}\\)</p><p>([\\s\\S]*?)</p>`,
    ),
  )?.[1];
  assert.ok(collision, `description snippet belongs to ${row.id}`);
  assert.match(
    collision,
    new RegExp(
      `<strong>${row.description.match(/It (.*?) carefully\./)[1]}</strong>`,
    ),
  );
}

test("keeps a selected namesake identifiable as results reorder and provider is corrected", () => {
  const first = row(
    "field-a",
    "Northstar",
    "organizes",
    "catalog-a",
    17,
    "Reviewed",
  );
  const selected = row(
    "field-selected",
    "Northstar",
    "protects",
    "catalog-b",
    83,
    "Unreviewed",
  );
  const third = row(
    "field-c",
    "Northstar",
    "restores",
    "catalog-c",
    42,
    "Trust not known",
  );
  const absentProvider = row(
    "field-no-provider",
    null,
    "measures",
    "catalog-d",
    9,
    "Community reviewed",
  );

  const initialRows = [first, selected, third, absentProvider];
  const initial = render(results(initialRows, [selected.id]));

  assert.match(initial, /Partial results/);
  assert.match(initial, /offline-catalog: Offline/);
  assert.match(initial, /<strong>organizes<\/strong>/);
  assert.match(initial, /<strong>protects<\/strong>/);
  assert.match(initial, /<strong>restores<\/strong>/);
  assert.match(initial, /Original result row 1 \(field-a\)/);
  assert.match(initial, /Original result row 2 \(field-selected\)/);
  assert.match(initial, /Original result row 3 \(field-c\)/);
  assert.match(initial, /Original result row 4, result-3/);
  initialRows.forEach((current, index) =>
    assertRowMetadata(initial, current, index, current.id === selected.id),
  );
  [first, selected, third].forEach((current) =>
    assertCollisionSnippet(initial, current, initialRows.indexOf(current)),
  );

  const correctedSelected = { ...selected, provider: "Northstar Labs" };
  const updatedRows = [absentProvider, third, correctedSelected, first];
  const updated = render(results(updatedRows, [correctedSelected.id]));

  assert.match(updated, /Partial results/);
  assert.match(updated, /offline-catalog: Offline/);
  assert.match(updated, /Original result row 1, result-0/);
  assert.match(updated, /Original result row 2 \(field-c\)/);
  assert.match(updated, /Original result row 3, result-2/);
  assert.match(updated, /Original result row 4 \(field-a\)/);
  assert.match(updated, /Northstar Labs/);
  assert.match(updated, /Provider not known/);
  assert.match(updated, /<strong>restores<\/strong>/);
  assert.match(updated, /<strong>organizes<\/strong>/);
  assert.doesNotMatch(updated, /<strong>protects<\/strong>/);
  updatedRows.forEach((current, index) =>
    assertRowMetadata(
      updated,
      current,
      index,
      current.id === correctedSelected.id,
    ),
  );
  [third, first].forEach((current) =>
    assertCollisionSnippet(updated, current, updatedRows.indexOf(current)),
  );
  assert.equal(updatedRows[2].id, "field-selected");
  assert.equal(updatedRows[2].provider, "Northstar Labs");
});
