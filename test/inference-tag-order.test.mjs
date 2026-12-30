import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const makeEntry = (overrides = {}) => ({
  id: "skill:synthetic-tag-order",
  name: "Utility item",
  kind: marked("skill"),
  sources: marked(["synthetic-corpus"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

// Returns every ordering of items while keeping spelling and frequency fixed.
function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let i = 0; i < items.length; i++) {
    const head = items[i];
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

// Hand-labelled synthetic fixtures only. No real catalog entries are used.
const fixtures = [
  {
    label: "clear-category-from-tags",
    entry: makeEntry({
      id: "skill:clear-tags",
      name: "Compact helper",
      description:
        "Audits dependency manifests. Use this skill when checking releases.",
      sourceTags: ["security", "vulnerability", "misc-alpha"],
      sourceCategories: ["general", "catalog-beta"],
    }),
    expected: {
      category: "security",
      tasks: [{ verb: "audit", object: "dependency manifests" }],
      useCases: ["checking releases"],
    },
    inferred: {
      category: marked("security", "worked-out"),
      tasks: marked(
        [{ verb: "audit", object: "dependency manifests" }],
        "worked-out",
      ),
      useCases: marked(["checking releases"], "worked-out"),
    },
  },
  {
    label: "clear-category-from-source-categories-and-name-task",
    entry: makeEntry({
      id: "skill:clear-categories",
      name: "scan-reports",
      sourceTags: ["unrelated-one", "unrelated-two"],
      sourceCategories: ["analytics", "csv", "unclassified"],
    }),
    expected: {
      category: "data-and-analysis",
      tasks: [{ verb: "scan", object: "reports" }],
      useCases: [],
    },
    inferred: {
      category: marked("data-and-analysis", "worked-out"),
      tasks: marked([{ verb: "scan", object: "reports" }], "worked-out"),
      useCases: undefined,
    },
  },
  {
    label: "balanced-competing-tags-fallback",
    entry: makeEntry({
      id: "skill:tied-tags",
      name: "Workflow helper",
      description:
        "Checks configuration snapshots. Use when verifying defaults.",
      sourceTags: ["security", "testing", "unrelated-tag"],
      sourceCategories: ["misc-a", "misc-b"],
    }),
    expected: {
      category: "other",
      tasks: [{ verb: "check", object: "configuration snapshots" }],
      useCases: ["verifying defaults"],
    },
    inferred: {
      category: marked("other", "worked-out"),
      tasks: marked(
        [{ verb: "check", object: "configuration snapshots" }],
        "worked-out",
      ),
      useCases: marked(["verifying defaults"], "worked-out"),
    },
  },
  {
    label: "balanced-competing-across-tags-and-categories",
    entry: makeEntry({
      id: "skill:tied-cross-source",
      name: "check-services",
      sourceTags: ["cloud", "unrelated-z"],
      sourceCategories: ["invoice", "unrelated-y"],
    }),
    expected: {
      category: "other",
      tasks: [{ verb: "check", object: "services" }],
    },
    inferred: {
      category: marked("other", "worked-out"),
      tasks: marked([{ verb: "check", object: "services" }], "worked-out"),
      useCases: undefined,
    },
  },
  {
    label: "unrelated-tags-only-abstains-on-tasks-and-use-cases",
    entry: makeEntry({
      id: "skill:unrelated-only",
      name: "Helpful tool",
      description: "A small utility for everyday work.",
      sourceTags: ["zebra", "quartz", "lumen"],
      sourceCategories: ["misc-bucket", "sandbox"],
    }),
    expected: {
      category: "other",
      tasks: [],
      useCases: [],
    },
    inferred: {
      category: marked("other", "worked-out"),
      tasks: undefined,
      useCases: undefined,
    },
  },
  {
    label: "negated-use-case-with-mixed-labels",
    entry: makeEntry({
      id: "skill:negated-use-case",
      name: "Draft helper",
      description:
        "Drafts brief notes. Never use this skill when handling secrets.",
      sourceTags: ["blog", "writing", "unrelated-note"],
      sourceCategories: ["editorial", "misc-c"],
    }),
    expected: {
      category: "writing-and-content",
      tasks: [{ verb: "draft", object: "brief notes" }],
      useCases: [],
    },
    inferred: {
      category: marked("writing-and-content", "worked-out"),
      tasks: marked([{ verb: "draft", object: "brief notes" }], "worked-out"),
      useCases: undefined,
    },
  },
  {
    label: "unlabelled-fixture-with-clear-tag-evidence",
    entry: makeEntry({
      id: "skill:unlabelled-entry",
      name: "Extract sheets",
      sourceTags: ["pdf", "spreadsheet", "untagged"],
      sourceCategories: ["office-misc", "general-use"],
    }),
    expected: {},
    inferred: {
      category: marked("documents-and-files", "worked-out"),
      tasks: marked([{ verb: "extract", object: "sheets" }], "worked-out"),
      useCases: undefined,
    },
  },
];

function corpusForPermutation(permIndex) {
  return fixtures.map(({ entry, expected }) => {
    const tagPerms = permutations(entry.sourceTags ?? []);
    const catPerms = permutations(entry.sourceCategories ?? []);
    const sourceTags = tagPerms[permIndex % tagPerms.length];
    const sourceCategories =
      catPerms[Math.floor(permIndex / tagPerms.length) % catPerms.length];
    return {
      entry: {
        ...entry,
        ...(entry.sourceTags ? { sourceTags } : {}),
        ...(entry.sourceCategories ? { sourceCategories } : {}),
      },
      ...expected,
    };
  });
}

test("permuting distinct sourceTags and sourceCategories keeps inferred fields, provenance and source order unchanged", () => {
  for (const fixture of fixtures) {
    const tagPerms = permutations(fixture.entry.sourceTags ?? []);
    const catPerms = permutations(fixture.entry.sourceCategories ?? []);

    for (const sourceTags of tagPerms) {
      for (const sourceCategories of catPerms) {
        const input = {
          ...fixture.entry,
          sourceTags: sourceTags.slice(),
          sourceCategories: sourceCategories.slice(),
        };
        const snapshot = structuredClone(input);
        const result = inferFields(input);

        assert.doesNotThrow(
          () => checkIndexEntry(result),
          `${fixture.label}: inferred entry must remain valid`,
        );
        assert.deepEqual(
          input,
          snapshot,
          `${fixture.label}: inferFields must not mutate input`,
        );
        assert.deepEqual(
          result.sourceTags,
          sourceTags,
          `${fixture.label}: original sourceTags ordering must be preserved`,
        );
        assert.deepEqual(
          result.sourceCategories,
          sourceCategories,
          `${fixture.label}: original sourceCategories ordering must be preserved`,
        );
        assert.deepEqual(
          result.category,
          fixture.inferred.category,
          `${fixture.label}: category must agree across permutations`,
        );
        assert.deepEqual(
          result.tasks,
          fixture.inferred.tasks,
          `${fixture.label}: tasks and provenance must agree across permutations`,
        );
        assert.deepEqual(
          result.useCases,
          fixture.inferred.useCases,
          `${fixture.label}: useCases and provenance must agree across permutations`,
        );
      }
    }
  }
});

test("repeated label frequencies produce identical inferred output across permutations", () => {
  const repeatedTags = ["security", "misc-tag", "security"];
  const repeatedCategories = ["testing", "other-bucket", "testing"];
  const expectedCategory = marked("other", "worked-out");

  for (const sourceTags of permutations(repeatedTags)) {
    for (const sourceCategories of permutations(repeatedCategories)) {
      const input = makeEntry({
        id: "skill:repeated-frequency",
        name: "check-bundle",
        sourceTags,
        sourceCategories,
      });
      const result = inferFields(input);
      assert.deepEqual(result.category, expectedCategory);
      assert.deepEqual(
        result.tasks,
        marked([{ verb: "check", object: "bundle" }], "worked-out"),
      );
      assert.equal(result.useCases, undefined);
      assert.deepEqual(result.sourceTags, sourceTags);
      assert.deepEqual(result.sourceCategories, sourceCategories);
      assert.doesNotThrow(() => checkIndexEntry(result));
    }
  }
});

test("stated category, tasks and useCases are preserved across all label permutations", () => {
  const stated = {
    category: marked("communication"),
    tasks: marked([{ verb: "write", object: "a stated summary" }]),
    useCases: marked(["a stated scenario"]),
  };
  const tags = ["security", "testing", "unrelated"];
  const categories = ["cloud", "invoice"];

  for (const sourceTags of permutations(tags)) {
    for (const sourceCategories of permutations(categories)) {
      const input = makeEntry({
        id: "skill:stated-preserved",
        name: "audit-files",
        description: "Converts data files. Use this skill when importing CSV.",
        sourceTags: sourceTags.slice(),
        sourceCategories: sourceCategories.slice(),
        ...stated,
      });
      const snapshot = structuredClone(input);
      const result = inferFields(input);

      assert.deepEqual(result, input);
      assert.deepEqual(input, snapshot);
      assert.deepEqual(result.category, stated.category);
      assert.deepEqual(result.tasks, stated.tasks);
      assert.deepEqual(result.useCases, stated.useCases);
      assert.deepEqual(result.sourceTags, sourceTags);
      assert.deepEqual(result.sourceCategories, sourceCategories);
    }
  }
});

test("measureInference totals match across permuted equivalent corpora including abstentions and unlabelled fields", () => {
  const expectedTotals = {
    category: { correct: 6, wrong: 0, leftEmpty: 0, unlabelled: 1 },
    tasks: { correct: 5, wrong: 0, leftEmpty: 1, unlabelled: 1 },
    useCases: { correct: 2, wrong: 0, leftEmpty: 3, unlabelled: 2 },
  };

  // Check baseline plus 11 distinct joint permutations of sourceTags/sourceCategories.
  for (let permIndex = 0; permIndex < 12; permIndex++) {
    const corpus = corpusForPermutation(permIndex);
    assert.deepEqual(
      measureInference(corpus),
      expectedTotals,
      `permutation ${permIndex} must match baseline measureInference totals`,
    );
  }
});
