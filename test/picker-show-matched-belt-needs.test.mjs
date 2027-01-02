import assert from "node:assert/strict";
import test from "node:test";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function collectById(node, byId = new Map()) {
  if (typeof node === "string") return byId;
  const id = node.attrs.id;
  if (typeof id === "string") {
    assert.ok(!byId.has(id), `duplicate id "${id}" in view`);
    byId.set(id, node);
  }
  for (const child of node.children) {
    collectById(child, byId);
  }
  return byId;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function getRowControl(item, row) {
  const action = item.children.at(-1);
  if (row.kind === "belt") {
    assert.equal(action.tag, "form");
    const [actionInput, beltInput, button] = action.children;
    assert.deepEqual(actionInput.attrs, {
      type: "hidden",
      name: "action",
      value: "view-belt",
    });
    assert.deepEqual(beltInput.attrs, {
      type: "hidden",
      name: "belt",
      value: row.id,
    });
    assert.equal(button.tag, "button");
    assert.equal(button.attrs.type, "submit");
    return button;
  }
  const [checkbox, label] = action.children;
  assert.equal(checkbox.tag, "input");
  assert.equal(checkbox.attrs.type, "checkbox");
  assert.equal(checkbox.attrs.value, row.id);
  assert.equal(label.tag, "label");
  assert.equal(label.attrs.for, checkbox.attrs.id);
  return checkbox;
}

function resolveDescription(html, byId, item, control, row, index) {
  const raw = control.attrs["aria-describedby"];
  assert.equal(typeof raw, "string", `missing aria-describedby for ${row.id}`);
  assert.equal(raw, raw.trim(), "unexpected whitespace in aria-describedby");
  const ids = raw.split(/\s+/).filter(Boolean);
  assert.ok(ids.length > 0, `empty aria-describedby for ${row.id}`);
  assert.equal(
    new Set(ids).size,
    ids.length,
    `duplicate reference in aria-describedby for ${row.id}: ${raw}`,
  );
  assert.ok(
    html.includes(`aria-describedby="${raw}"`),
    `HTML missing aria-describedby="${raw}"`,
  );

  const targets = ids.map((id) => {
    assert.equal(
      html.split(` id="${id}"`).length,
      2,
      `id="${id}" must occur exactly once in HTML`,
    );
    const target = byId.get(id);
    assert.ok(target, `dangling aria-describedby target "${id}" for ${row.id}`);
    assert.ok(
      item.children.includes(target),
      `target "${id}" must belong to row ${index} (${row.id})`,
    );
    assert.equal(target.attrs["aria-label"], undefined);
    assert.equal(target.attrs["aria-labelledby"], undefined);
    return target;
  });

  const expectedIds = [`result-${index}-details`];
  if (row.description !== undefined && row.description !== "") {
    expectedIds.push(`result-description-${index}`);
  }
  if (row.scores.length > 0) {
    expectedIds.push(`result-scores-${index}`);
  }
  if (row.kind === "belt" && row.beltMatch !== undefined) {
    if (row.beltMatch.matched.length > 0) {
      expectedIds.push(`result-matched-needs-${index}`);
    }
    if (!row.beltMatch.covers && row.beltMatch.missing.length > 0) {
      expectedIds.push(`result-missing-needs-${index}`);
    }
  }
  assert.deepEqual(ids, expectedIds);

  return targets;
}

test("full and partial belt matches show matched evidence alongside missing needs with row-specific ids", () => {
  const fullBelt = {
    id: "belt-full",
    kind: "belt",
    name: "Release gate",
    description: "Complete release workflow.",
    provider: "Ops",
    sources: ["local"],
    trust: "Verified",
    scores: [{ source: "local", label: "Rating", value: 5, max: 5 }],
    beltMatch: {
      covers: true,
      matched: ["lint", "test"],
      missing: [],
    },
  };
  const partialBelt = {
    id: "belt-partial",
    kind: "belt",
    name: "Release starter",
    provider: "Docs",
    sources: ["local", "index"],
    trust: "Unknown",
    scores: [],
    beltMatch: {
      covers: false,
      matched: ["lint"],
      missing: ["deploy", "rollback"],
    },
  };
  const missingOnlyBelt = {
    id: "belt-missing-only",
    kind: "belt",
    name: "Minimal starter",
    provider: null,
    sources: ["local"],
    trust: "Unknown",
    scores: [],
    beltMatch: {
      covers: false,
      matched: [],
      missing: ["audit"],
    },
  };
  const noMatchInfoBelt = {
    id: "belt-no-match",
    kind: "belt",
    name: "Unmatched belt",
    provider: "Team",
    sources: ["local"],
    trust: "Local",
    scores: [],
  };
  const emptyPartialBelt = {
    id: "belt-empty-partial",
    kind: "belt",
    name: "Empty match arrays",
    provider: "Team",
    sources: ["local"],
    trust: "Local",
    scores: [],
    beltMatch: {
      covers: false,
      matched: [],
      missing: [],
    },
  };
  const skillRow = {
    id: "skill-1",
    kind: "skill",
    name: "Lint helper",
    provider: "Core",
    sources: ["local"],
    trust: "Verified",
    scores: [],
  };

  const rows = [
    fullBelt,
    partialBelt,
    missingOnlyBelt,
    noMatchInfoBelt,
    emptyPartialBelt,
    skillRow,
  ];
  const view = searchView({
    state: "results",
    text: "release",
    rows,
    skipped: [],
    selectedIds: [skillRow.id],
  });
  const html = renderPage(view);
  assert.ok(html.includes(renderUpdate(view).main));

  const byId = new Map();
  for (const node of view.body) collectById(node, byId);
  const list = byId.get("search-results");
  assert.equal(list.children.length, rows.length);

  for (const [index, row] of rows.entries()) {
    const item = list.children[index];
    const control = getRowControl(item, row);
    const targets = resolveDescription(html, byId, item, control, row, index);

    if (row.id === fullBelt.id) {
      assert.equal(
        textOf(byId.get("result-matched-needs-0")),
        "Covers: lint, test",
      );
      assert.equal(byId.has("result-missing-needs-0"), false);
      assert.equal(targets.at(-1).attrs.id, "result-matched-needs-0");
    } else if (row.id === partialBelt.id) {
      assert.equal(textOf(byId.get("result-matched-needs-1")), "Covers: lint");
      assert.equal(
        textOf(byId.get("result-missing-needs-1")),
        "Does not cover: deploy, rollback",
      );
      assert.deepEqual(
        targets.slice(-2).map((n) => n.attrs.id),
        ["result-matched-needs-1", "result-missing-needs-1"],
      );
    } else if (row.id === missingOnlyBelt.id) {
      assert.equal(byId.has("result-matched-needs-2"), false);
      assert.equal(
        textOf(byId.get("result-missing-needs-2")),
        "Does not cover: audit",
      );
    } else if (row.id === noMatchInfoBelt.id) {
      assert.equal(byId.has("result-matched-needs-3"), false);
      assert.equal(byId.has("result-missing-needs-3"), false);
    } else if (row.id === emptyPartialBelt.id) {
      assert.equal(byId.has("result-matched-needs-4"), false);
      assert.equal(byId.has("result-missing-needs-4"), false);
    } else {
      assert.equal(byId.has("result-matched-needs-5"), false);
      assert.equal(byId.has("result-missing-needs-5"), false);
      assert.equal(control.attrs.checked, true);
      assert.equal(control.attrs.form, "pick-items-form");
    }
  }

  assert.doesNotMatch(html, /Covers:\s*<\/p>/);
  assert.doesNotMatch(html, /Does not cover:\s*<\/p>/);

  assert.deepEqual(readPicks({ item: [skillRow.id] }, rows), {
    ok: true,
    ids: [skillRow.id],
  });
  assert.deepEqual(readPicks({ item: [fullBelt.id] }, rows), {
    ok: false,
    message: "Belts cannot be picked as items. Use View belt instead.",
  });
});

test("reordering multiple belts with identical names keeps matched evidence bound to each row", () => {
  const alpha = {
    id: "belt-alpha",
    kind: "belt",
    name: "Site audit",
    provider: "Team A",
    sources: ["local"],
    trust: "Verified",
    scores: [],
    beltMatch: {
      covers: true,
      matched: ["links", "images"],
      missing: [],
    },
  };
  const beta = {
    id: "belt-beta",
    kind: "belt",
    name: "Site audit",
    provider: "Team B",
    sources: ["index"],
    trust: "Unknown",
    scores: [],
    beltMatch: {
      covers: false,
      matched: ["links"],
      missing: ["forms"],
    },
  };
  const skill = {
    id: "skill-audit",
    kind: "skill",
    name: "Audit runner",
    provider: "Core",
    sources: ["local"],
    trust: "Verified",
    scores: [],
  };

  const firstRows = [alpha, beta, skill];
  const firstView = searchView({
    state: "results",
    text: "site audit",
    rows: firstRows,
    skipped: [],
    selectedIds: [skill.id],
  });
  const firstHtml = renderPage(firstView);
  const firstById = new Map();
  for (const node of firstView.body) collectById(node, firstById);
  const firstList = firstById.get("search-results");

  for (const [index, row] of firstRows.entries()) {
    const item = firstList.children[index];
    const control = getRowControl(item, row);
    resolveDescription(firstHtml, firstById, item, control, row, index);
  }
  assert.equal(
    textOf(firstById.get("result-matched-needs-0")),
    "Covers: links, images",
  );
  assert.equal(firstById.has("result-missing-needs-0"), false);
  assert.equal(
    textOf(firstById.get("result-matched-needs-1")),
    "Covers: links",
  );
  assert.equal(
    textOf(firstById.get("result-missing-needs-1")),
    "Does not cover: forms",
  );

  const reorderedRows = [beta, alpha, skill];
  const reorderedView = searchView({
    state: "results",
    text: "site audit",
    rows: reorderedRows,
    skipped: [],
    selectedIds: [skill.id],
  });
  const reorderedHtml = renderUpdate(reorderedView).main;
  const reorderedById = new Map();
  for (const node of reorderedView.body) collectById(node, reorderedById);
  const reorderedList = reorderedById.get("search-results");

  for (const [index, row] of reorderedRows.entries()) {
    const item = reorderedList.children[index];
    const control = getRowControl(item, row);
    resolveDescription(reorderedHtml, reorderedById, item, control, row, index);
  }
  assert.equal(
    textOf(reorderedById.get("result-matched-needs-0")),
    "Covers: links",
  );
  assert.equal(
    textOf(reorderedById.get("result-missing-needs-0")),
    "Does not cover: forms",
  );
  assert.equal(
    textOf(reorderedById.get("result-matched-needs-1")),
    "Covers: links, images",
  );
  assert.equal(reorderedById.has("result-missing-needs-1"), false);

  assert.deepEqual(readPicks({ item: [skill.id] }, reorderedRows), {
    ok: true,
    ids: [skill.id],
  });
});

test("offline results show matched and missing evidence and escape markup characters", () => {
  const row = {
    id: "belt-offline-markup",
    kind: "belt",
    name: "Audit <b>belt</b>",
    provider: "Local Team",
    sources: ["local"],
    trust: "Saved",
    scores: [],
    beltMatch: {
      covers: false,
      matched: ['<script>alert("m")</script>', "a & b"],
      missing: ['<img src=x onerror="alert(1)">'],
    },
  };
  const tool = {
    id: "tool-offline",
    kind: "tool",
    name: "Link tool",
    provider: "Local",
    sources: ["local"],
    trust: "Saved",
    scores: [],
  };
  const rows = [row, tool];
  const view = searchView({
    state: "offline",
    text: "audit",
    rows,
    skipped: [{ source: "index", reason: "offline" }],
    selectedIds: [tool.id],
  });
  const html = renderPage(view);
  const byId = new Map();
  for (const node of view.body) collectById(node, byId);
  const list = byId.get("search-results");

  for (const [index, entry] of rows.entries()) {
    const item = list.children[index];
    const control = getRowControl(item, entry);
    resolveDescription(html, byId, item, control, entry, index);
  }

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<b>belt<\/b>/i);
  assert.match(
    html,
    /id="result-matched-needs-0">Covers: &lt;script&gt;alert\(&quot;m&quot;\)&lt;\/script&gt;, a &amp; b<\/p>/,
  );
  assert.match(
    html,
    /id="result-missing-needs-0">Does not cover: &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/p>/,
  );
  assert.deepEqual(readPicks({ item: [tool.id] }, rows), {
    ok: true,
    ids: [tool.id],
  });
});

test("non-belt rows ignore stray beltMatch values and stay pickable", () => {
  const skillWithBeltMatch = {
    id: "skill-stray",
    kind: "skill",
    name: "Helper skill",
    provider: "Team",
    sources: ["local"],
    trust: "Local",
    scores: [],
    beltMatch: {
      covers: false,
      matched: ["should-not-render"],
      missing: ["also-not-rendered"],
    },
  };
  const rows = [skillWithBeltMatch];
  const view = searchView({
    state: "results",
    text: "helper",
    rows,
    skipped: [],
  });
  const html = renderPage(view);
  const byId = new Map();
  for (const node of view.body) collectById(node, byId);
  const item = byId.get("search-results").children[0];
  const control = getRowControl(item, skillWithBeltMatch);
  resolveDescription(html, byId, item, control, skillWithBeltMatch, 0);
  assert.ok(!html.includes("should-not-render"));
  assert.ok(!html.includes("also-not-rendered"));
  assert.deepEqual(readPicks({ item: [skillWithBeltMatch.id] }, rows), {
    ok: true,
    ids: [skillWithBeltMatch.id],
  });
});
