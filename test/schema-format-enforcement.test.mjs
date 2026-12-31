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

function validatorsFor(schemaToCompile) {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schemaToCompile),
    portable: ajv.compile({
      $ref: `${schemaToCompile.$id}#/$defs/portableBelt`,
    }),
  };
}

function makeBelt(url) {
  return {
    format_version: 1,
    name: "schema-format-check",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "format-check-server",
        url,
        tools: [
          {
            name: "check_format",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function matchingUrlError(validate, belt, keyword) {
  validate(belt);
  return validate.errors?.find(
    (error) =>
      error.keyword === keyword && error.instancePath === "/items/0/url",
  );
}

test("strict Ajv enforces the URL format through local and portable schemas", () => {
  const checkedInValidators = validatorsFor(schema);
  const formatOnlySchema = structuredClone(schema);
  delete formatOnlySchema.$defs.toolServer.properties.url.pattern;
  const formatOnlyValidators = validatorsFor(formatOnlySchema);

  const malformed = makeBelt("not a uri");
  const validUrls = [
    "https://mcp.example.org/",
    "https://mcp.example.org/tools?mode=check#ready",
  ];

  for (const [entryPoint, validate] of Object.entries(checkedInValidators)) {
    const patternError = matchingUrlError(validate, malformed, "pattern");
    assert.ok(patternError, `${entryPoint}: checked in pattern rejects URL`);
    assert.equal(patternError.instancePath, "/items/0/url");
  }

  for (const [entryPoint, validate] of Object.entries(formatOnlyValidators)) {
    const formatError = matchingUrlError(validate, malformed, "format");
    assert.ok(formatError, `${entryPoint}: format rejects malformed URL`);
    assert.equal(formatError.instancePath, "/items/0/url");

    for (const url of validUrls) {
      assert.equal(validate(makeBelt(url)), true, `${entryPoint}: ${url}`);
    }
  }

  const misspelledFormatSchema = structuredClone(formatOnlySchema);
  misspelledFormatSchema.$defs.toolServer.properties.url.format = "urii";
  const strictAjv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(strictAjv);
  assert.throws(
    () => strictAjv.compile(misspelledFormatSchema),
    /unknown format/i,
  );
});
