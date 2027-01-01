import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function compileValidators(allErrors) {
  const ajv = new Ajv2020({ allErrors, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

function makeBelt() {
  return {
    format_version: 1,
    name: "reusable-validator-diagnostics",
    version: "1.2.3",
    items: [
      {
        kind: "skill",
        name: "example-skill",
        repo: "github.com/example-org/skills",
        path: "skills/example-skill",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    ],
  };
}

function capture(validate, value) {
  const accepted = validate(value);
  return {
    accepted,
    errors: (validate.errors ?? []).map((error) => structuredClone(error)),
  };
}

function assertSameAcceptance(compiled, value, actual) {
  const fresh = compileValidators(compiled.allErrors);
  const expected = capture(fresh[compiled.mode], value);
  assert.equal(actual.accepted, expected.accepted);
}

test("reused strict Ajv validators keep diagnostics per document", () => {
  const original = makeBelt();
  const documents = {
    valid: structuredClone(original),
    localOnly: structuredClone(original),
    badVersion: structuredClone(original),
    severalNestedFailures: structuredClone(original),
    corrected: structuredClone(original),
  };
  documents.localOnly.items.push({
    kind: "tool",
    server: "local-server",
    tools: [{ name: "local_check", fingerprint: `sha256:${"a".repeat(64)}` }],
  });
  documents.badVersion.version = "v1";
  documents.severalNestedFailures.version = "v1";
  documents.severalNestedFailures.items[0].repo = "../outside";
  documents.severalNestedFailures.items[0].path = "../outside";
  documents.corrected.version = "2.0.0";

  const originals = structuredClone(documents);
  const observations = {};

  for (const allErrors of [false, true]) {
    const modeName = allErrors ? "complete" : "failFast";
    const validators = compileValidators(allErrors);
    for (const [mode, validate] of Object.entries(validators)) {
      const compiled = { mode, allErrors };
      observations[modeName] ??= {};
      observations[modeName][mode] = {};

      for (const name of [
        "valid",
        "localOnly",
        "badVersion",
        "severalNestedFailures",
        "corrected",
      ]) {
        const value = documents[name];
        const before = structuredClone(value);
        const result = capture(validate, value);
        observations[modeName][mode][name] = result;
        assert.deepEqual(
          value,
          before,
          `${modeName}/${mode}/${name} is unchanged`,
        );
        assertSameAcceptance(compiled, value, result);
      }
    }
  }

  for (const mode of ["local", "portable"]) {
    assert.equal(observations.failFast[mode].valid.accepted, true);
    assert.equal(
      observations.failFast[mode].localOnly.accepted,
      mode === "local",
    );
    assert.equal(
      observations.complete[mode].localOnly.accepted,
      mode === "local",
    );
    assert.equal(observations.failFast[mode].badVersion.accepted, false);
    assert.equal(observations.complete[mode].badVersion.accepted, false);

    const failFastErrors =
      observations.failFast[mode].severalNestedFailures.errors;
    const completeErrors =
      observations.complete[mode].severalNestedFailures.errors;
    assert.equal(
      observations.failFast[mode].severalNestedFailures.accepted,
      false,
    );
    assert.equal(
      observations.complete[mode].severalNestedFailures.accepted,
      false,
    );
    assert.ok(failFastErrors.length > 0);
    assert.ok(completeErrors.length > failFastErrors.length);
    assert.ok(
      completeErrors.some(
        (error) =>
          error.instancePath === failFastErrors[0].instancePath &&
          error.keyword === failFastErrors[0].keyword &&
          error.schemaPath === failFastErrors[0].schemaPath,
      ),
      `${mode}: complete errors include the fail-fast first error`,
    );
    assert.equal(observations.failFast[mode].corrected.accepted, true);
    assert.equal(observations.complete[mode].corrected.accepted, true);
    assert.deepEqual(observations.failFast[mode].corrected.errors, []);
    assert.deepEqual(observations.complete[mode].corrected.errors, []);
  }

  assert.deepEqual(documents, originals);
});
