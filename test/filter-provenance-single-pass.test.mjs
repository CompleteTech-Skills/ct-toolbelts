import assert from "node:assert/strict";
import test from "node:test";
import { buildCategoryTaskProvenance } from "../packages/picker/src/filter-category-task-provenance.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import { taskText } from "../packages/core/src/index-entry.ts";

function makeEntry(id, taskValues, options = {}) {
  return {
    id,
    name: id,
    kind: { value: options.kind ?? "skill", origin: "stated" },
    category: {
      value: options.category ?? "security",
      origin: options.categoryOrigin ?? "stated",
    },
    tasks: {
      value: taskValues.map((value) => {
        const [verb, ...object] = value.split(" ");
        return { verb, object: object.join(" ") };
      }),
      origin: options.taskOrigin ?? "stated",
    },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function reference(entries, filters) {
  const optionValues = new Map();
  for (const entry of entries) {
    for (const task of entry.tasks?.value ?? []) {
      const value = taskText(task);
      const key = value.toLowerCase();
      if (!optionValues.has(key) || value < optionValues.get(key)) {
        optionValues.set(key, value);
      }
    }
  }
  const activeResultCount = applyIndexFilters(entries, filters).length;
  if (filters.category === undefined) {
    return {
      browsingCategory: false,
      category: null,
      kind: filters.kind ?? null,
      activeTask: filters.task ?? null,
      activeResultCount,
      options: [],
    };
  }

  const options = [...optionValues.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => {
      const matches = applyIndexFilters(entries, { ...filters, task: value });
      const breakdown = {
        statedCategoryStatedTask: 0,
        statedCategoryInferredTask: 0,
        inferredCategoryStatedTask: 0,
        inferredCategoryInferredTask: 0,
      };
      for (const entry of matches) {
        const field = `${entry.category.origin === "stated" ? "stated" : "inferred"}Category${entry.tasks.origin === "stated" ? "Stated" : "Inferred"}Task`;
        breakdown[field] += 1;
      }
      const statedTaskCount =
        breakdown.statedCategoryStatedTask +
        breakdown.inferredCategoryStatedTask;
      const inferredTaskCount =
        breakdown.statedCategoryInferredTask +
        breakdown.inferredCategoryInferredTask;
      const total = matches.length;
      if (total === 0) return [];
      return [
        {
          value,
          selected:
            filters.task !== undefined && key === filters.task.toLowerCase(),
          total,
          statedTaskCount,
          inferredTaskCount,
          status: statedTaskCount > 0 ? "stated" : "inferred-only",
          breakdown,
        },
      ];
    });
  return {
    browsingCategory: true,
    category: filters.category,
    kind: filters.kind ?? null,
    activeTask: filters.task ?? null,
    activeResultCount,
    options,
  };
}

test("single-pass provenance matches applyIndexFilters reference cases", () => {
  const entries = [
    makeEntry("one", ["scan Secrets", "write docs", "scan secrets"], {
      taskOrigin: "stated",
    }),
    makeEntry("two", ["SCAN secrets", "write docs"], {
      categoryOrigin: "worked-out",
      taskOrigin: "worked-out",
      kind: "tool",
    }),
    makeEntry("three", ["scan secrets", "review code"], {
      category: "testing-and-quality",
    }),
    makeEntry("four", ["write docs"], { kind: "belt" }),
  ];
  const cases = [
    { category: "security" },
    { category: "security", kind: "tool", task: "SCAN SECRETS" },
    { category: "testing-and-quality", kind: "skill" },
    { category: "security", task: "write docs", kind: "skill" },
    { kind: "tool" },
  ];
  for (const filters of cases) {
    assert.deepEqual(
      buildCategoryTaskProvenance(entries, filters),
      reference(entries, filters),
    );
  }
});

test("high-cardinality provenance reads each scoped task list once", () => {
  const count = 1200;
  let taskReads = 0;
  const entries = Array.from({ length: count }, (_, index) => {
    const entry = makeEntry(`entry-${index}`, [`task-${index}`]);
    return new Proxy(entry, {
      get(target, property, receiver) {
        if (property === "tasks") taskReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
  });

  const summary = buildCategoryTaskProvenance(entries, {
    category: "security",
  });
  assert.equal(summary.options.length, count);
  assert.equal(taskReads, count);
});
