import assert from "node:assert/strict";
import test from "node:test";

import { inferFields } from "../packages/core/src/infer-fields.ts";

function entry(name, overrides = {}) {
  return {
    id: "listing",
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["example"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

test("infers unambiguous lower camel and Pascal verb-object names", () => {
  for (const name of ["convertPdfToText", "ConvertPdfToText"]) {
    assert.deepEqual(inferFields(entry(name)).tasks, {
      value: [{ verb: "convert", object: "pdf to text" }],
      origin: "worked-out",
    });
  }
});

test("preserves acronym runs and separates acronym-to-word boundaries", () => {
  assert.deepEqual(inferFields(entry("convertXMLToJSON")).tasks, {
    value: [{ verb: "convert", object: "XML to JSON" }],
    origin: "worked-out",
  });
  assert.deepEqual(inferFields(entry("auditURLParser")).tasks, {
    value: [{ verb: "audit", object: "URL parser" }],
    origin: "worked-out",
  });
});

test("keeps separated names and rejects unknown verbs and verb-only names", () => {
  assert.deepEqual(inferFields(entry("convert_pdf_to_text")).tasks, {
    value: [{ verb: "convert", object: "pdf to text" }],
    origin: "worked-out",
  });
  assert.equal(inferFields(entry("inventNewWidget")).tasks, undefined);
  assert.equal(inferFields(entry("convert")).tasks, undefined);
  assert.equal(inferFields(entry("convertSkill")).tasks, undefined);
  assert.equal(inferFields(entry("convertPdf2Text")).tasks, undefined);
});

test("applies existing object limits and opaque identifier checks", () => {
  assert.equal(inferFields(entry("convertA1B2C3D4E5F6A7B8")).tasks, undefined);
  assert.equal(
    inferFields(
      entry("convertOneTwoThreeFourFiveSixSevenEightNineTenElevenTwelve"),
    ).tasks,
    undefined,
  );
  assert.deepEqual(inferFields(entry("convertPdfToTextV2")).tasks, {
    value: [{ verb: "convert", object: "pdf to text V2" }],
    origin: "worked-out",
  });
});

test("prefers a usable description and preserves stated tasks", () => {
  assert.deepEqual(
    inferFields(
      entry("convertPdfToText", { description: "Audit source files." }),
    ).tasks,
    {
      value: [{ verb: "audit", object: "source files" }],
      origin: "worked-out",
    },
  );

  const stated = {
    value: [{ verb: "write", object: "release notes" }],
    origin: "stated",
  };
  assert.deepEqual(
    inferFields(entry("convertPdfToText", { tasks: stated })).tasks,
    stated,
  );
});

test("re-infers changed names and remains idempotent through inferFields", () => {
  const first = inferFields(entry("convertPdfToText"));
  const refreshed = inferFields({ ...first, name: "extractCsvRows" });
  assert.deepEqual(refreshed.tasks, {
    value: [{ verb: "extract", object: "csv rows" }],
    origin: "worked-out",
  });
  assert.deepEqual(inferFields(structuredClone(refreshed)), refreshed);
});
