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

function resolveControlDescription(html, byId, item, control, row, index) {
  const raw = control.attrs["aria-describedby"];
  assert.equal(typeof raw, "string", `missing aria-describedby for ${row.id}`);
  assert.equal(raw, raw.trim(), `unexpected whitespace in aria-describedby`);
  const ids = raw.split(/\s+/).filter(Boolean);
  assert.ok(ids.length > 0, `empty aria-describedby for ${row.id}`);
  assert.equal(
    new Set(ids).size,
    ids.length,
    `repeated reference in aria-describedby for ${row.id}: ${raw}`,
  );
  assert.ok(
    html.includes(`aria-describedby="${raw}"`),
    `rendered HTML missing aria-describedby="${raw}"`,
  );

  const targets = ids.map((id) => {
    assert.equal(
      html.split(` id="${id}"`).length,
      2,
      `id="${id}" must occur exactly once in rendered HTML`,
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

function assertMissingNeedsOnce(html, row, index) {
  const missingNodeId = `result-missing-needs-${index}`;
  if (
    row.kind === "belt" &&
    row.beltMatch !== undefined &&
    !row.beltMatch.covers
  ) {
    const expectedText = `Does not cover: ${row.beltMatch.missing.join(", ")}`;
    assert.equal(
      html.split(expectedText).length,
      2,
      `visible missing-needs text for ${row.id} should appear once`,
    );
    assert.ok(html.includes(`id="${missingNodeId}"`));
  } else {
    assert.ok(
      !html.includes(`id="${missingNodeId}"`),
      `unexpected ${missingNodeId} for ${row.id}`,
    );
  }
}

test("partial belt View belt button references missing needs alongside details, description and scores", () => {
  const partialWithScores = {
    id: "belt-partial-scored",
    kind: "belt",
    name: "Release checks",
    description: "Run release gates.",
    provider: "Ops Team",
    sources: ["local", "index"],
    trust: "Verified",
    scores: [{ source: "index", label: "Rating", value: 4, max: 5 }],
    beltMatch: {
      covers: false,
      matched: ["lint"],
      missing: ["deploy", "rollback"],
    },
  };
  const partialNoScores = {
    id: "belt-partial-unscored",
    kind: "belt",
    name: "Release checks",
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
  const skillRow = {
    id: "skill-check",
    kind: "skill",
    name: "Link checker",
    description: "Check outbound links.",
    provider: "Docs",
    sources: ["local"],
    trust: "Verified",
    scores: [{ source: "local", label: "Score", value: 9, max: 10 }],
  };

  const rows = [partialWithScores, partialNoScores, skillRow];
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
    const targets = resolveControlDescription(
      html,
      byId,
      item,
      control,
      row,
      index,
    );
    assertMissingNeedsOnce(html, row, index);

    if (row.id === partialWithScores.id) {
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl", "p", "ul", "p", "p"],
      );
      assert.match(textOf(targets[0]), /Ops Team/);
      assert.equal(textOf(targets[1]), "Run release gates.");
      assert.equal(textOf(targets[2]), "index: Rating 4 / 5");
      assert.equal(textOf(targets[3]), "Covers: lint");
      assert.equal(textOf(targets[4]), "Does not cover: deploy, rollback");
      assert.equal(control.attrs.id, "view-belt-0");
      assert.equal(textOf(control), "View belt: Release checks");
    } else if (row.id === partialNoScores.id) {
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl", "p"],
      );
      assert.match(textOf(targets[0]), /Provider not known/);
      assert.equal(textOf(targets[1]), "Does not cover: audit");
      assert.equal(control.attrs.id, "view-belt-1");
    } else {
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl", "p", "ul"],
      );
      assert.equal(control.attrs.form, "pick-items-form");
      assert.equal(control.attrs.checked, true);
      assert.deepEqual(readPicks({ item: [skillRow.id] }, rows), {
        ok: true,
        ids: [skillRow.id],
      });
    }
  }
});

test("refresh swapping two namesake belts updates missing-needs descriptions and leaves no stale references", () => {
  const beltAInitial = {
    id: "belt-alpha",
    kind: "belt",
    name: "Site audit",
    description: "First namesake belt.",
    provider: "Team Alpha",
    sources: ["local"],
    trust: "Verified",
    scores: [{ source: "local", label: "Rating", value: 4, max: 5 }],
    beltMatch: {
      covers: false,
      matched: ["links"],
      missing: ["images"],
    },
  };
  const beltBInitial = {
    id: "belt-beta",
    kind: "belt",
    name: "Site audit",
    provider: "Team Beta",
    sources: ["catalog"],
    trust: "Unknown",
    scores: [],
    beltMatch: {
      covers: false,
      matched: [],
      missing: ["links", "forms"],
    },
  };
  const skillRow = {
    id: "skill-plain",
    kind: "skill",
    name: "Plain skill",
    provider: "Docs",
    sources: ["local"],
    trust: "Verified",
    scores: [],
  };

  const initialRows = [beltAInitial, beltBInitial, skillRow];
  const initialView = searchView({
    state: "results",
    text: "site audit",
    rows: initialRows,
    skipped: [],
    selectedIds: [skillRow.id],
  });
  const initialHtml = renderPage(initialView);
  const initialById = new Map();
  for (const node of initialView.body) collectById(node, initialById);
  const initialList = initialById.get("search-results");

  for (const [index, row] of initialRows.entries()) {
    const item = initialList.children[index];
    const control = getRowControl(item, row);
    resolveControlDescription(
      initialHtml,
      initialById,
      item,
      control,
      row,
      index,
    );
    assertMissingNeedsOnce(initialHtml, row, index);
  }

  // Refresh: the two namesake belts swap positions, and belt-alpha now covers all needs.
  const beltBRefreshed = { ...beltBInitial };
  const beltARefreshed = {
    ...beltAInitial,
    beltMatch: {
      covers: true,
      matched: ["links", "images"],
      missing: [],
    },
  };
  const refreshedRows = [beltBRefreshed, beltARefreshed, skillRow];
  const refreshedView = searchView({
    state: "results",
    text: "site audit",
    rows: refreshedRows,
    skipped: [],
    selectedIds: [skillRow.id],
  });
  const refreshedHtml = renderUpdate(refreshedView).main;
  const refreshedById = new Map();
  for (const node of refreshedView.body) collectById(node, refreshedById);
  const refreshedList = refreshedById.get("search-results");

  for (const [index, row] of refreshedRows.entries()) {
    const item = refreshedList.children[index];
    const control = getRowControl(item, row);
    const targets = resolveControlDescription(
      refreshedHtml,
      refreshedById,
      item,
      control,
      row,
      index,
    );
    assertMissingNeedsOnce(refreshedHtml, row, index);

    if (index === 0) {
      assert.equal(row.id, "belt-beta");
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl", "p"],
      );
      assert.equal(textOf(targets[1]), "Does not cover: links, forms");
    } else if (index === 1) {
      assert.equal(row.id, "belt-alpha");
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl", "p", "ul", "p"],
      );
      assert.equal(textOf(targets[3]), "Covers: links, images");
      assert.ok(
        !refreshedHtml.includes("Does not cover: images"),
        "complete match must not display old missing needs",
      );
    } else {
      assert.equal(row.id, "skill-plain");
      assert.deepEqual(
        targets.map((node) => node.tag),
        ["dl"],
      );
      assert.equal(control.attrs.checked, true);
      assert.equal(control.attrs.form, "pick-items-form");
    }
  }

  assert.deepEqual(readPicks({ item: [skillRow.id] }, refreshedRows), {
    ok: true,
    ids: [skillRow.id],
  });
  assert.deepEqual(readPicks({ item: [beltARefreshed.id] }, refreshedRows), {
    ok: false,
    message: "Belts cannot be picked as items. Use View belt instead.",
  });
});

test("offline view also describes partial belt buttons with their missing needs", () => {
  const row = {
    id: "belt-offline",
    kind: "belt",
    name: "Saved audit",
    provider: "Local Team",
    sources: ["local"],
    trust: "Saved",
    scores: [],
    beltMatch: {
      covers: false,
      matched: ["syntax"],
      missing: ["links"],
    },
  };
  const view = searchView({
    state: "offline",
    text: "audit",
    rows: [row],
    skipped: [{ source: "index", reason: "offline" }],
  });
  const html = renderPage(view);
  const byId = new Map();
  for (const node of view.body) collectById(node, byId);
  const list = byId.get("search-results");
  const item = list.children[0];
  const control = getRowControl(item, row);
  const targets = resolveControlDescription(html, byId, item, control, row, 0);
  assertMissingNeedsOnce(html, row, 0);
  assert.deepEqual(
    targets.map((node) => node.tag),
    ["dl", "p", "p"],
  );
  assert.equal(textOf(targets[1]), "Covers: syntax");
  assert.equal(textOf(targets[2]), "Does not cover: links");
});
