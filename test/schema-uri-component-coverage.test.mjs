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

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

function makeBelt(address) {
  return {
    format_version: 1,
    name: "uri-component-check",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "encoded-address",
        url: address,
        tools: [
          {
            name: "check_address",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function validateWithParser(belt, validateSchema) {
  if (!validateSchema(belt)) return "schema";
  try {
    new URL(belt.items[0].url);
  } catch {
    return "parser";
  }
  return "accepted";
}

const cases = [
  {
    label: "query from the main address table with adjacent mixed-case escapes",
    address: "https://uri.example.test/path?first=%2F%41&second=%2f%4a#part",
    result: "accepted",
  },
  {
    label: "adjacent uppercase and lowercase escapes in the path",
    address: "https://uri.example.test/a%2F%41%2f%4a/end",
    result: "accepted",
  },
  {
    label: "adjacent uppercase and lowercase escapes in the query",
    address: "https://uri.example.test/path?value=%2F%41%2f%4a",
    result: "accepted",
  },
  {
    label: "adjacent uppercase and lowercase escapes in the fragment",
    address: "https://uri.example.test/path#part%2F%41%2f%4a",
    result: "accepted",
  },
  ...["path", "query", "fragment"].flatMap((component) => {
    const prefix = "https://uri.example.test";
    const buildAddress = (escape) => {
      if (component === "path") return `${prefix}/a${escape}/b`;
      if (component === "query") return `${prefix}/path?value=${escape}`;
      return `${prefix}/path#part${escape}`;
    };
    return ["%", "%A", "%G0", "%0G"].map((escape) => ({
      label: `${component} rejects ${JSON.stringify(escape)}`,
      address: buildAddress(escape),
      result: "schema",
    }));
  }),
  {
    label: "numeric host rejected by the additional parser check",
    address: "https://256.1.1.1/a%2F%41?value=%2f%4a#part%2F%41",
    result: "parser",
  },
];

test("strict schema and documented parser check cover HTTPS URI components", () => {
  for (const entry of cases) {
    for (const [mode, validateSchema] of Object.entries(validators)) {
      const belt = makeBelt(entry.address);
      assert.equal(
        validateWithParser(belt, validateSchema),
        entry.result,
        `${mode}: ${entry.label}`,
      );
      assert.equal(
        belt.items[0].url,
        entry.address,
        `${mode}: address text is preserved for ${entry.label}`,
      );
    }
  }
});
