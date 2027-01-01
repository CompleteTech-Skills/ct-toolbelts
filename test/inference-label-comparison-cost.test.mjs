import assert from "node:assert/strict";
import test from "node:test";
import {
  measureInference,
  sameValue,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "PDF converter",
  description:
    "Converts a PDF to text. Scans dependencies. Checks output. Use this skill when extracting text. Use this skill when auditing packages.",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function buildLargeTasks(size) {
  const verbs = ["convert", "scan", "check", "draft", "build"];
  const tasks = [];
  for (let i = 0; i < size; i++) {
    const verb = verbs[i % verbs.length];
    // Deliberately repeat objects every 25 items to test multiplicity.
    const object = `synthetic target ${i % 25}`;
    tasks.push({ verb, object });
  }
  return tasks;
}

function deterministicRotate(items, offset) {
  const copy = items.slice();
  const shift = ((offset % copy.length) + copy.length) % copy.length;
  return [...copy.slice(shift), ...copy.slice(0, shift)];
}

function countFieldReads(items, fieldNames) {
  let reads = 0;
  const instrumented = items.map((item) => {
    const target = {};
    for (const key of Object.keys(item)) {
      const value = item[key];
      if (fieldNames.includes(key)) {
        Object.defineProperty(target, key, {
          enumerable: true,
          get() {
            reads++;
            return value;
          },
        });
      } else {
        target[key] = value;
      }
    }
    return target;
  });
  return { instrumented, getReads: () => reads };
}

test("sameValue matches independently enumerated small cases", () => {
  const cases = [
    // Primitives and mismatched container types
    { actual: "a", expected: "a", want: true },
    { actual: "a", expected: "b", want: false },
    { actual: undefined, expected: undefined, want: true },
    { actual: null, expected: undefined, want: false },
    { actual: [], expected: "a", want: false },
    { actual: "a", expected: [], want: false },
    { actual: [], expected: [], want: true },
    { actual: ["a"], expected: [], want: false },
    { actual: [], expected: ["a"], want: false },

    // Use case string lists: order ignored, multiplicity preserved
    { actual: ["alpha", "beta"], expected: ["beta", "alpha"], want: true },
    {
      actual: ["alpha", "alpha", "beta"],
      expected: ["alpha", "beta", "alpha"],
      want: true,
    },
    {
      actual: ["alpha", "alpha", "beta"],
      expected: ["alpha", "beta", "beta"],
      want: false,
    },

    // Task objects: property insertion order and list order ignored
    {
      actual: [
        { verb: "scan", object: "dependencies" },
        { verb: "convert", object: "a PDF" },
      ],
      expected: [
        { object: "a PDF", verb: "convert" },
        { object: "dependencies", verb: "scan" },
      ],
      want: true,
    },

    // Multiplicity preserved for repeated task objects
    {
      actual: [
        { verb: "scan", object: "dependencies" },
        { verb: "scan", object: "dependencies" },
        { verb: "check", object: "output" },
      ],
      expected: [
        { verb: "scan", object: "dependencies" },
        { verb: "check", object: "output" },
        { verb: "scan", object: "dependencies" },
      ],
      want: true,
    },
    {
      actual: [
        { verb: "scan", object: "dependencies" },
        { verb: "scan", object: "dependencies" },
        { verb: "check", object: "output" },
      ],
      expected: [
        { verb: "scan", object: "dependencies" },
        { verb: "check", object: "output" },
        { verb: "check", object: "output" },
      ],
      want: false,
    },

    // Verb and object associations preserved
    {
      actual: [
        { verb: "scan", object: "a" },
        { verb: "check", object: "b" },
      ],
      expected: [
        { verb: "scan", object: "b" },
        { verb: "check", object: "a" },
      ],
      want: false,
    },

    // Nested array order is preserved while top-level list order is ignored
    {
      actual: [{ tags: ["first", "second"] }, { tags: ["third", "fourth"] }],
      expected: [{ tags: ["third", "fourth"] }, { tags: ["first", "second"] }],
      want: true,
    },
    {
      actual: [{ tags: ["first", "second"] }],
      expected: [{ tags: ["second", "first"] }],
      want: false,
    },
    {
      actual: [
        [1, 2],
        [3, 4],
      ],
      expected: [
        [3, 4],
        [1, 2],
      ],
      want: true,
    },
    {
      actual: [
        [1, 2],
        [3, 4],
      ],
      expected: [
        [2, 1],
        [3, 4],
      ],
      want: false,
    },

    // Nested objects ignore key insertion order deterministically
    {
      actual: [{ Z: 1, a: 2, _: 3, é: 4, nested: { b: 1, A: 2 } }],
      expected: [{ é: 4, _: 3, a: 2, Z: 1, nested: { A: 2, b: 1 } }],
      want: true,
    },
  ];

  for (const [index, tc] of cases.entries()) {
    assert.equal(
      sameValue(tc.actual, tc.expected),
      tc.want,
      `case ${index} failed`,
    );
  }
});

test("sameValue handles larger repeated and reordered task fixtures", () => {
  const actual = buildLargeTasks(200);
  const reordered = deterministicRotate(actual, 73).map((task) => ({
    object: task.object,
    verb: task.verb,
  }));

  assert.equal(sameValue(actual, reordered), true);

  // Change multiplicity of one repeated task.
  const wrongMultiplicity = reordered.slice();
  wrongMultiplicity[0] = { ...wrongMultiplicity[1] };
  assert.equal(sameValue(actual, wrongMultiplicity), false);

  // Swap verb/object association between two distinct tasks.
  const swappedAssociation = reordered.slice();
  const i = swappedAssociation.findIndex(
    (task) => task.verb !== swappedAssociation[0].verb,
  );
  assert.ok(i > 0);
  const first = swappedAssociation[0];
  const other = swappedAssociation[i];
  swappedAssociation[0] = { verb: first.verb, object: other.object };
  swappedAssociation[i] = { verb: other.verb, object: first.object };
  assert.equal(sameValue(actual, swappedAssociation), false);
});

test("sameValue canonicalizes each actual and expected element once", () => {
  for (const size of [10, 50, 200]) {
    const base = buildLargeTasks(size);
    const actualTracker = countFieldReads(base, ["verb", "object"]);
    const expectedTracker = countFieldReads(deterministicRotate(base, 17), [
      "verb",
      "object",
    ]);

    assert.equal(
      sameValue(actualTracker.instrumented, expectedTracker.instrumented),
      true,
    );
    assert.equal(
      actualTracker.getReads(),
      size * 2,
      `actual should be read once per field per element at size ${size}`,
    );
    assert.equal(
      expectedTracker.getReads(),
      size * 2,
      `expected should be read once per field per element at size ${size}`,
    );
  }

  // Length mismatch returns before canonicalizing either array.
  const shortTracker = countFieldReads(buildLargeTasks(5), ["verb", "object"]);
  const longTracker = countFieldReads(buildLargeTasks(6), ["verb", "object"]);
  assert.equal(
    sameValue(shortTracker.instrumented, longTracker.instrumented),
    false,
  );
  assert.equal(shortTracker.getReads(), 0);
  assert.equal(longTracker.getReads(), 0);
});

test("sameValue uses deterministic UTF-16 code unit key ordering without localeCompare", () => {
  const originalLocaleCompare = String.prototype.localeCompare;
  let localeCompareCalls = 0;
  String.prototype.localeCompare = function (...args) {
    localeCompareCalls++;
    return originalLocaleCompare.apply(this, args);
  };
  try {
    assert.equal(
      sameValue(
        [{ b: 1, A: 2, a: 3, _: 4, é: 5 }],
        [{ é: 5, _: 4, a: 3, A: 2, b: 1 }],
      ),
      true,
    );
    assert.equal(
      sameValue([{ b: 1, A: 2, a: 3 }], [{ a: 3, A: 1, b: 2 }]),
      false,
    );
    assert.equal(localeCompareCalls, 0);
  } finally {
    String.prototype.localeCompare = originalLocaleCompare;
  }
});

test("measureInference preserves totals across original and permuted examples", () => {
  const original = [
    {
      entry: entry(),
      category: "documents-and-files",
      tasks: [
        { verb: "convert", object: "a PDF to text" },
        { verb: "scan", object: "dependencies" },
        { verb: "check", object: "output" },
      ],
      useCases: ["extracting text", "auditing packages"],
    },
    {
      entry: entry(),
      category: "security",
      tasks: [
        { verb: "scan", object: "a PDF to text" },
        { verb: "convert", object: "dependencies" },
        { verb: "check", object: "output" },
      ],
      useCases: ["extracting text", "extracting text"],
    },
    {
      entry: entry({ name: "vague", description: undefined }),
      category: "other",
      tasks: [{ verb: "write", object: "a report" }],
      useCases: ["some case"],
    },
    {
      entry: entry(),
    },
  ];

  const permuted = deterministicRotate(original, 2).map((item) => ({
    ...item,
    ...(item.tasks
      ? {
          tasks: deterministicRotate(item.tasks, 1).map((task) => ({
            object: task.object,
            verb: task.verb,
          })),
        }
      : {}),
    ...(item.useCases
      ? { useCases: deterministicRotate(item.useCases, 1) }
      : {}),
  }));

  const originalSnapshot = structuredClone(original);
  const permutedSnapshot = structuredClone(permuted);

  const originalTotals = measureInference(original);
  const permutedTotals = measureInference(permuted);

  assert.deepEqual(originalTotals, {
    category: { correct: 2, wrong: 1, leftEmpty: 0, unlabelled: 1 },
    tasks: { correct: 1, wrong: 1, leftEmpty: 1, unlabelled: 1 },
    useCases: { correct: 1, wrong: 1, leftEmpty: 1, unlabelled: 1 },
  });
  assert.deepEqual(permutedTotals, originalTotals);
  assert.deepEqual(original, originalSnapshot);
  assert.deepEqual(permuted, permutedSnapshot);
});
