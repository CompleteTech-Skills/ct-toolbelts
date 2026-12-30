import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const FIELDS = ["category", "tasks", "useCases"];
const marked = (value, origin = "stated") => ({ value, origin });

const SUBSETS = [];
for (let mask = 0; mask < 1 << FIELDS.length; mask++) {
  const subset = [];
  for (let i = 0; i < FIELDS.length; i++) {
    if (mask & (1 << i)) subset.push(FIELDS[i]);
  }
  SUBSETS.push(subset);
}

const statedValues = {
  category: marked("security"),
  tasks: marked([
    { verb: "audit", object: "repository permissions" },
    { verb: "review", object: "access rules" },
  ]),
  useCases: marked([
    "reviewing third-party access",
    "preparing a security review",
  ]),
};

const staleWorkedOutValues = {
  category: marked("business-and-finance", "worked-out"),
  tasks: marked(
    [{ verb: "calculate", object: "quarterly expenses" }],
    "worked-out",
  ),
  useCases: marked(["closing monthly books"], "worked-out"),
};

const richEntry = (overrides = {}) => ({
  id: 'skill:["repo","example/skills","skills/pdf-converter"]',
  name: "PDF converter",
  description:
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const sparseEntry = (overrides = {}) => ({
  id: 'skill:["repo","example/skills","skills/thermostat"]',
  name: "Thermostat",
  description: "Controls a room temperature schedule.",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("rich evidence: all 8 subsets of stated labels stay independent from inferred fields", () => {
  const control = inferFields(richEntry());
  assert.doesNotThrow(() => checkIndexEntry(control));
  assert.deepEqual(
    control.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    control.tasks,
    marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
  );
  assert.deepEqual(
    control.useCases,
    marked(["extracting searchable text"], "worked-out"),
  );

  for (const field of FIELDS) {
    assert.notDeepEqual(statedValues[field].value, control[field].value);
  }

  for (const subset of SUBSETS) {
    const overrides = {};
    for (const field of subset) {
      overrides[field] = structuredClone(statedValues[field]);
    }
    const input = richEntry(overrides);
    const before = structuredClone(input);
    const result = inferFields(input);

    assert.deepEqual(
      input,
      before,
      `input mutated for subset [${subset.join(", ")}]`,
    );
    assert.doesNotThrow(() => checkIndexEntry(result));

    for (const field of FIELDS) {
      if (subset.includes(field)) {
        assert.deepEqual(
          result[field],
          statedValues[field],
          `stated ${field} changed for subset [${subset.join(", ")}]`,
        );
        assert.equal(result[field].origin, "stated");
      } else {
        assert.deepEqual(
          result[field],
          control[field],
          `inferred ${field} differed from control for subset [${subset.join(", ")}]`,
        );
        assert.equal(result[field].origin, "worked-out");
      }
    }

    assert.deepEqual(inferFields(structuredClone(result)), result);
  }
});

test("sparse evidence: absent guesses never acquire a stated label across all 8 subsets", () => {
  const control = inferFields(sparseEntry());
  assert.doesNotThrow(() => checkIndexEntry(control));
  assert.deepEqual(control.category, marked("other", "worked-out"));
  assert.equal(control.tasks, undefined);
  assert.equal(control.useCases, undefined);

  for (const subset of SUBSETS) {
    const overrides = {};
    for (const field of subset) {
      overrides[field] = structuredClone(statedValues[field]);
    }
    const input = sparseEntry(overrides);
    const before = structuredClone(input);
    const result = inferFields(input);

    assert.deepEqual(
      input,
      before,
      `input mutated for subset [${subset.join(", ")}]`,
    );
    assert.doesNotThrow(() => checkIndexEntry(result));

    for (const field of FIELDS) {
      if (subset.includes(field)) {
        assert.deepEqual(
          result[field],
          statedValues[field],
          `stated ${field} changed for sparse subset [${subset.join(", ")}]`,
        );
        assert.equal(result[field].origin, "stated");
      } else if (field === "category") {
        assert.deepEqual(result.category, control.category);
        assert.equal(result.category.origin, "worked-out");
        assert.notEqual(result.category.origin, "stated");
      } else {
        assert.equal(
          result[field],
          undefined,
          `absent ${field} should stay undefined for sparse subset [${subset.join(", ")}]`,
        );
        assert.equal(Object.hasOwn(result, field), false);
      }
    }

    assert.deepEqual(inferFields(structuredClone(result)), result);
  }
});

test("mixed stated and stale worked-out labels keep stated values and recompute only worked-out ones", () => {
  const richControl = inferFields(richEntry());
  const sparseControl = inferFields(sparseEntry());

  for (const subset of SUBSETS) {
    const richOverrides = {};
    const sparseOverrides = {};
    for (const field of FIELDS) {
      const chosen = subset.includes(field)
        ? statedValues[field]
        : staleWorkedOutValues[field];
      richOverrides[field] = structuredClone(chosen);
      sparseOverrides[field] = structuredClone(chosen);
    }

    const richResult = inferFields(richEntry(richOverrides));
    const sparseResult = inferFields(sparseEntry(sparseOverrides));
    assert.doesNotThrow(() => checkIndexEntry(richResult));
    assert.doesNotThrow(() => checkIndexEntry(sparseResult));

    for (const field of FIELDS) {
      if (subset.includes(field)) {
        assert.deepEqual(richResult[field], statedValues[field]);
        assert.deepEqual(sparseResult[field], statedValues[field]);
      } else {
        assert.deepEqual(richResult[field], richControl[field]);
        assert.deepEqual(sparseResult[field], sparseControl[field]);
      }
    }
  }
});
