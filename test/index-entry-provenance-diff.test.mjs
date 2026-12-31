import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const base = {
  id: "skill:example/repo#skills/demo",
  name: "demo",
  kind: marked("skill"),
  sources: marked(["catalog-a", "catalog-b"]),
  private: false,
  mayBeSaved: true,
};
const valid = (entry) => checkIndexEntry(entry);

test("reports value additions, removals, changes, and origin changes independently", () => {
  const before = valid({
    ...base,
    tasks: marked([{ verb: "find", object: "papers" }], "worked-out"),
    category: marked("research-and-search", "worked-out"),
    useCases: marked(["find papers"]),
    provider: marked("Old Org"),
  });
  const after = valid({
    ...base,
    kind: marked("tool", "worked-out"),
    tasks: marked([
      { verb: "find", object: "papers" },
      { verb: "summarize", object: "results" },
    ]),
    category: marked("research-and-search"),
    useCases: marked(["search literature", "find papers"]),
    provider: marked("New Org", "worked-out"),
  });

  assert.deepEqual(diffIndexEntryProvenance(before, after), {
    id: base.id,
    values: {
      kind: { changed: { before: "skill", after: "tool" } },
      tasks: {
        added: [{ verb: "summarize", object: "results" }],
      },
      useCases: { added: ["search literature"] },
      provider: { changed: { before: "Old Org", after: "New Org" } },
    },
    origins: {
      kind: { from: "stated", to: "worked-out" },
      tasks: { from: "worked-out", to: "stated" },
      category: { from: "worked-out", to: "stated" },
      provider: { from: "stated", to: "worked-out" },
    },
  });
});

test("distinguishes an absent category from an explicit other category", () => {
  const absent = valid(base);
  const other = valid({ ...base, category: marked("other") });
  assert.deepEqual(diffIndexEntryProvenance(absent, other), {
    id: base.id,
    values: { category: { added: "other" } },
    origins: {},
  });
  assert.deepEqual(diffIndexEntryProvenance(other, absent), {
    id: base.id,
    values: { category: { removed: "other" } },
    origins: {},
  });
});

test("reports field presence changes and ignores source ordering", () => {
  const before = valid({ ...base, provider: marked("Example Org") });
  const after = valid({
    ...base,
    sources: marked(["catalog-b", "catalog-a"], "worked-out"),
    useCases: marked(["convert documents"]),
  });
  assert.deepEqual(diffIndexEntryProvenance(before, after), {
    id: base.id,
    values: {
      useCases: { added: ["convert documents"] },
      provider: { removed: "Example Org" },
    },
    origins: { sources: { from: "stated", to: "worked-out" } },
  });
});

test("reports an origin-only change when field text is identical", () => {
  const before = valid({ ...base, category: marked("other", "stated") });
  const after = valid({ ...base, category: marked("other", "worked-out") });
  assert.deepEqual(diffIndexEntryProvenance(before, after), {
    id: base.id,
    values: {},
    origins: { category: { from: "stated", to: "worked-out" } },
  });
});

test("rejects different entry ids", () => {
  assert.throws(
    () =>
      diffIndexEntryProvenance(
        valid(base),
        valid({ ...base, id: "different" }),
      ),
    /same id/,
  );
});

test("validates both entries before comparing", () => {
  assert.throws(
    () =>
      diffIndexEntryProvenance(base, {
        ...base,
        category: { value: "custom", origin: "stated" },
      }),
    /category/,
  );
});
