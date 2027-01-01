import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const sharedRow = {
  id: "skill-shared",
  kind: "skill",
  name: "Shared lint guide",
  description: "Checks project lint rules.",
  provider: "Example Org",
  sources: ["skills.sh", "skillsmp"],
  trust: "unknown",
  scores: [
    { source: "skills.sh", label: "Installs", value: 120 },
    { source: "skillsmp", label: "Rating", value: 4.2, max: 5 },
  ],
};

const skippedOnlyRow = {
  id: "skill-skipped-only",
  kind: "skill",
  name: "Saved format guide",
  provider: "Example Org",
  sources: ["skillsmp"],
  trust: "saved",
  scores: [{ source: "skillsmp", label: "Rating", value: 3.8, max: 5 }],
};

const localRow = {
  id: "skill-local",
  kind: "skill",
  name: "Local check guide",
  provider: null,
  sources: ["local"],
  trust: "local",
  scores: [],
};

function checkboxValue(html, id) {
  const rowStart = html.indexOf(`value="${id}"`);
  assert.notEqual(rowStart, -1, `expected a selection control for ${id}`);
  const inputStart = html.lastIndexOf("<input", rowStart);
  const inputEnd = html.indexOf(">", rowStart);
  const input = html.slice(inputStart, inputEnd + 1);
  const match = input.match(/\bvalue="([^"]+)"/);
  assert.ok(match, `expected a selection control for ${id}`);
  return match[1];
}

test("stored rows retain source attribution while current skips and scores change", () => {
  const offline = searchView({
    state: "offline",
    text: "lint",
    rows: [sharedRow, skippedOnlyRow, localRow],
    skipped: [
      {
        source: "skillsmp",
        reason: "offline",
        message: "SkillsMP did not respond.",
      },
    ],
    selectedIds: ["skill-skipped-only"],
  });
  const offlineHtml = renderNodes(offline.body);
  assert.match(offlineHtml, /SkillsMP|skillsmp: Offline/);
  assert.match(offlineHtml, /skills\.sh, skillsmp/);
  assert.match(offlineHtml, /skillsmp: Rating 4\.2 \/ 5/);
  assert.match(offlineHtml, /skillsmp: Rating 3\.8 \/ 5/);
  assert.match(offlineHtml, /skills\.sh: Installs 120/);
  assert.match(offlineHtml, /sources/);
  assert.match(offlineHtml, /value="skill-skipped-only"[^>]*checked/);

  const partialRows = [localRow, sharedRow, skippedOnlyRow];
  const partial = searchView({
    state: "results",
    text: "lint",
    rows: partialRows,
    skipped: [
      {
        source: "skillsmp",
        reason: "offline",
        message: "SkillsMP did not respond to this search.",
      },
    ],
    selectedIds: ["skill-skipped-only"],
  });
  const partialHtml = renderNodes(partial.body);
  assert.match(partialHtml, /Partial results/);
  assert.match(partialHtml, /skillsmp: Offline/);
  assert.match(partialHtml, /skills\.sh, skillsmp/);
  assert.match(partialHtml, /skills\.sh: Installs 120/);
  assert.match(partialHtml, /skillsmp: Rating 4\.2 \/ 5/);
  assert.match(partialHtml, /skillsmp: Rating 3\.8 \/ 5/);
  assert.match(partialHtml, /local/);

  const revisedSharedRow = {
    ...sharedRow,
    scores: [
      { source: "skills.sh", label: "Installs", value: 175 },
      { source: "skillsmp", label: "Rating", value: 4.7, max: 5 },
    ],
  };
  const reorderedRows = [skippedOnlyRow, revisedSharedRow, localRow];
  const fresh = searchView({
    state: "results",
    text: "lint",
    rows: reorderedRows,
    skipped: [],
    selectedIds: ["skill-shared"],
  });
  const freshHtml = renderNodes(fresh.body);
  assert.doesNotMatch(freshHtml, /Partial results|skillsmp: Offline/);
  assert.match(freshHtml, /skills\.sh, skillsmp/);
  assert.match(freshHtml, /skills\.sh: Installs 175/);
  assert.match(freshHtml, /skillsmp: Rating 4\.7 \/ 5/);
  assert.doesNotMatch(freshHtml, /skillsmp: Rating 4\.2 \/ 5/);

  // Selection values keep identifying rows even as their displayed positions move.
  assert.equal(
    checkboxValue(offlineHtml, "skill-skipped-only"),
    "skill-skipped-only",
  );
  assert.equal(
    checkboxValue(partialHtml, "skill-skipped-only"),
    "skill-skipped-only",
  );
  assert.equal(checkboxValue(freshHtml, "skill-shared"), "skill-shared");
  assert.deepEqual(
    readPicks({ item: ["skill-shared", "skill-local"] }, reorderedRows),
    { ok: true, ids: ["skill-shared", "skill-local"] },
  );
  assert.deepEqual(readPicks({ item: ["skill-skipped-only"] }, partialRows), {
    ok: true,
    ids: ["skill-skipped-only"],
  });
});
