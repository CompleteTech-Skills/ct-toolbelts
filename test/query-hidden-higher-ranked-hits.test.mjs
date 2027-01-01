import assert from "node:assert/strict";
import test from "node:test";
import { queryHiddenHigherRankedHits } from "../packages/core/src/query-hidden-higher-ranked-hits.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry({
  id,
  category = "security",
  categoryOrigin = "stated",
  name = "Audit Helper",
  description = "",
  kind = "skill",
}) {
  return {
    id,
    name,
    kind: marked(kind),
    category: marked(category, categoryOrigin),
    sources: marked(["synthetic"]),
    description,
    private: false,
    mayBeSaved: true,
  };
}

test("reports inferred wrong categories, multiple blockers, and ranking reason", () => {
  const entries = [
    entry({
      id: "belt:inferred-top",
      category: "testing-and-quality",
      categoryOrigin: "worked-out",
      name: "Audit helper",
      description: "Precise result",
      kind: "belt",
    }),
    entry({ id: "skill:visible", category: "security", name: "Audit" }),
    entry({
      id: "tool:several-blockers",
      category: "testing-and-quality",
      name: "Audit helper",
      kind: "tool",
    }),
  ];
  const query = {
    text: "audit helper",
    filters: { category: "security", kind: "skill" },
    limit: 1,
  };
  const result = queryHiddenHigherRankedHits(entries, query);
  assert.equal(result.firstVisibleId, "skill:visible");
  assert.equal(result.hidden[0].id, "belt:inferred-top");
  assert.equal(result.hidden[0].unfilteredPosition, 1);
  assert.deepEqual(result.hidden[0].blockingFields, ["kind", "category"]);
  assert.equal(result.hidden[0].decidedBy, "distinctWords");
  assert.equal(result.hidden[0].comparedWith, "skill:visible");
  assert.equal(result.hidden[1].id, "tool:several-blockers");
  assert.deepEqual(result.hidden[1].blockingFields, ["kind", "category"]);
});

test("reports an identity tie without labeling it as word or weight relevance", () => {
  const entries = [
    entry({
      id: "skill:a-hidden",
      category: "testing-and-quality",
      name: "Audit",
    }),
    entry({ id: "skill:z-visible", category: "security", name: "Audit" }),
  ];
  const result = queryHiddenHigherRankedHits(entries, {
    text: "audit",
    filters: { category: "security" },
  });
  assert.equal(result.hidden[0].decidedBy, "id");
  assert.equal(result.hidden[0].unfilteredPosition, 1);
});

test("handles no visible hits, later visible pages, and filters-only queries", () => {
  const entries = [
    entry({
      id: "skill:a-hidden",
      category: "testing-and-quality",
      name: "Audit helper",
    }),
    entry({
      id: "skill:b-visible",
      category: "security",
      name: "Audit helper",
    }),
    entry({
      id: "skill:c-visible",
      category: "security",
      name: "Audit helper",
    }),
  ];
  const noVisible = queryHiddenHigherRankedHits(entries, {
    text: "audit helper",
    filters: { category: "infrastructure" },
  });
  assert.deepEqual(noVisible, { total: 0, hidden: [] });

  const later = queryHiddenHigherRankedHits(entries, {
    text: "audit helper",
    filters: { category: "security" },
    limit: 1,
    offset: 1,
  });
  assert.equal(later.firstVisibleId, "skill:c-visible");
  assert.equal(later.hidden[0].id, "skill:a-hidden");
  assert.equal(later.hidden[0].comparedWith, "skill:c-visible");

  const filtersOnly = queryHiddenHigherRankedHits(entries, {
    filters: { category: "security" },
  });
  assert.deepEqual(filtersOnly.hidden, []);
  assert.equal(filtersOnly.total, 0);
  assert.equal(
    searchIndex(entries, { filters: { category: "security" } }).hits.length,
    2,
  );
});
