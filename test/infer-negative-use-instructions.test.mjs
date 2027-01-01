import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const entry = (description, useCases, origin = "worked-out") => ({
  id: "skill:synthetic",
  name: "Synthetic skill",
  description,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...(useCases ? { useCases: { value: useCases, origin } } : {}),
});

test("does not infer use cases from local negative use instructions", () => {
  const descriptions = [
    "Avoid use when changing source files.",
    "Avoid use this skill when changing source files.",
    "Did not use when changing source files.",
    "Did not use this skill when changing source files.",
    "Didn't use when changing source files.",
    "Didn’t use this skill when changing source files.",
    "DO NOT USE WHEN changing source files.",
    "DoN’t   UsE   ThIs   SkIlL   WhEn changing source files.",
    "Don\'t use when changing source files.",
    "Doesn't use when changing source files.",
    "Doesn’t use this skill when changing source files.",
    "Should not use when changing source files.",
  ];

  for (const description of descriptions) {
    assert.equal(
      inferFields(entry(description)).useCases,
      undefined,
      description,
    );
  }
});

test("keeps later positive sentences after unrelated negative text", () => {
  assert.deepEqual(
    inferFields(
      entry(
        "Do not change source files. Use this skill when auditing reports.",
      ),
    ).useCases,
    { value: ["auditing reports"], origin: "worked-out" },
  );
});

test("keeps stated use cases and drops obsolete inferred values on refresh", () => {
  const positive = inferFields(
    entry(
      "Use this skill when auditing reports.",
      ["handwritten use case"],
      "stated",
    ),
  );
  assert.deepEqual(positive.useCases, {
    value: ["handwritten use case"],
    origin: "stated",
  });

  const refreshed = inferFields(
    entry("Avoid use this skill when auditing reports.", ["old inference"]),
  );
  assert.equal(refreshed.useCases, undefined);
});
