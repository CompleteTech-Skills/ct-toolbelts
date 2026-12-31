import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const base = {
  id: "skill:synthetic/revisable-listing",
  name: "Catalog helper",
  description:
    "Checks a report. Use this skill when preparing a review packet.",
  kind: marked("skill"),
  sources: marked(["synthetic-catalog"]),
  tasks: marked([{ verb: "organize", object: "review materials" }]),
  useCases: marked(["preparing a quarterly review"]),
  private: false,
  mayBeSaved: true,
  sourceTags: ["security", "vulnerability"],
  sourceCategories: ["catalog-security"],
};

const revisions = [
  {
    name: "clear security evidence",
    sourceTags: ["security", "vulnerability"],
    sourceCategories: ["catalog-security"],
    category: marked("security", "worked-out"),
  },
  {
    name: "clear document evidence replaces security evidence",
    sourceTags: ["pdf", "documents"],
    sourceCategories: ["catalog-documents"],
    category: marked("documents-and-files", "worked-out"),
  },
  {
    name: "tied evidence uses uncertain fallback",
    sourceTags: ["security", "pdf"],
    sourceCategories: ["catalog-mixed"],
    category: marked("other", "worked-out"),
  },
];

test("refreshes worked-out category as the same listing's source evidence changes", () => {
  let inferred = structuredClone(base);

  for (const revision of revisions) {
    const input = {
      ...inferred,
      sourceTags: [...revision.sourceTags],
      sourceCategories: [...revision.sourceCategories],
    };
    const originalLabels = {
      sourceTags: [...input.sourceTags],
      sourceCategories: [...input.sourceCategories],
    };
    const first = inferFields(input);
    const second = inferFields(first);

    assert.deepEqual(first.category, revision.category, revision.name);
    assert.deepEqual(
      second,
      first,
      `${revision.name}: repeated inference is stable`,
    );
    assert.deepEqual(
      {
        sourceTags: input.sourceTags,
        sourceCategories: input.sourceCategories,
      },
      originalLabels,
      `${revision.name}: inference leaves input labels unchanged`,
    );
    assert.deepEqual(
      {
        sourceTags: first.sourceTags,
        sourceCategories: first.sourceCategories,
      },
      originalLabels,
      `${revision.name}: inferred output preserves source labels`,
    );
    assert.deepEqual(
      first.tasks,
      base.tasks,
      `${revision.name}: stated task survives`,
    );
    assert.deepEqual(
      first.useCases,
      base.useCases,
      `${revision.name}: stated use case survives`,
    );
    inferred = first;
  }
});

test("source evidence revisions never replace a stated category", () => {
  const stated = { ...base, category: marked("testing-and-quality") };

  for (const revision of revisions) {
    const input = {
      ...stated,
      sourceTags: [...revision.sourceTags],
      sourceCategories: [...revision.sourceCategories],
    };
    const first = inferFields(input);
    const second = inferFields(first);

    assert.deepEqual(first.category, stated.category, revision.name);
    assert.deepEqual(
      second,
      first,
      `${revision.name}: repeated inference is stable`,
    );
    assert.deepEqual(
      first.tasks,
      base.tasks,
      `${revision.name}: stated task survives`,
    );
    assert.deepEqual(
      first.useCases,
      base.useCases,
      `${revision.name}: stated use case survives`,
    );
    assert.deepEqual(input.sourceTags, revision.sourceTags);
    assert.deepEqual(input.sourceCategories, revision.sourceCategories);
  }
});
