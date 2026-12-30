import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const base = {
  id: "skill:synthetic/example",
  name: "PDF converter",
  description:
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  kind: marked("skill"),
  sources: marked(["synthetic-catalog"]),
  private: false,
  mayBeSaved: true,
};

test("checkIndexEntry accepts empty source hint collections", () => {
  const result = checkIndexEntry({
    ...base,
    sourceTags: [],
    sourceCategories: [],
  });
  assert.deepEqual(result.sourceTags, []);
  assert.deepEqual(result.sourceCategories, []);
});

test("absent and empty source hints produce identical inference", () => {
  const absent = inferFields(base);
  const empty = inferFields({
    ...base,
    sourceTags: [],
    sourceCategories: [],
  });
  assert.deepEqual(empty, { ...absent, sourceTags: [], sourceCategories: [] });
  assert.deepEqual(
    absent.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    absent.tasks,
    marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
  );
  assert.deepEqual(
    absent.useCases,
    marked(["extracting searchable text"], "worked-out"),
  );
});

test("empty hints preserve reliable task evidence and ambiguous categories", () => {
  const ambiguous = {
    ...base,
    name: "security testing helper",
    description: "Checks a report.",
    sourceTags: [],
    sourceCategories: [],
  };
  const result = inferFields(ambiguous);
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "a report" }], "worked-out"),
  );
  assert.deepEqual(result.category, marked("other", "worked-out"));
});

test("explicitly stated other stays stated with empty hints", () => {
  const input = {
    ...base,
    category: marked("other"),
    sourceTags: [],
    sourceCategories: [],
  };
  assert.deepEqual(inferFields(input).category, marked("other"));
});

test("a removed supporting tag replaces only the inferred category value", () => {
  const withEvidence = {
    ...base,
    name: "catalog helper",
    description: "Checks a report.",
    sourceTags: ["security"],
    sourceCategories: [],
  };
  const initiallyInferred = inferFields(withEvidence);
  assert.deepEqual(
    initiallyInferred.category,
    marked("security", "worked-out"),
  );
  const evidenceRemoved = inferFields({
    ...initiallyInferred,
    sourceTags: [],
  });
  assert.deepEqual(evidenceRemoved.category, marked("other", "worked-out"));
  assert.deepEqual(
    evidenceRemoved.tasks,
    marked([{ verb: "check", object: "a report" }], "worked-out"),
  );
  assert.deepEqual(evidenceRemoved.useCases, initiallyInferred.useCases);
});
