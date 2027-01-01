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
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const local = ajv.compile(schema);
const portable = ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` });

const belt = {
  format_version: 1,
  name: "site-review",
  version: "1.2.3",
  items: [
    {
      kind: "skill",
      name: "review",
      repo: "github.com/example-org/skills",
      path: "skills/review",
      commit: "a".repeat(40),
    },
    {
      kind: "tool",
      server: "site-tools",
      url: "https://mcp.example.org/tools",
      tools: [{ name: "check_page", fingerprint: `sha256:${"b".repeat(64)}` }],
    },
  ],
};

function validateBelt(validate, document) {
  const valid = validate(document);
  const errors = (validate.errors ?? []).map(
    ({ instancePath, keyword, params }) => [
      instancePath,
      keyword,
      params.missingProperty ?? params.additionalProperty ?? params.format,
    ],
  );
  return { valid, errors };
}

function checkSpellings(
  document,
  key,
  localErrors = [],
  portableErrors = localErrors,
) {
  // Escape the first letter in the JSON text so JSON.parse decodes the key.
  const hex = key.charCodeAt(0).toString(16).padStart(4, "0");
  const plain = JSON.stringify(document);
  const escaped = plain.replace(`"${key}":`, `"\\u${hex}${key.slice(1)}":`);
  assert.notEqual(escaped, plain);
  const literal = JSON.parse(plain);
  const decoded = JSON.parse(escaped);
  assert.deepEqual(decoded, literal);

  for (const [mode, validate, expected] of [
    ["local", local, localErrors],
    ["portable", portable, portableErrors],
  ]) {
    const result = validateBelt(validate, literal);
    assert.deepEqual(validateBelt(validate, decoded), result, mode);
    assert.equal(result.valid, expected.length === 0, mode);
    for (const [path, rule, detail] of expected) {
      assert.ok(
        result.errors.some(
          ([instancePath, keyword, property]) =>
            instancePath === path && keyword === rule && property === detail,
        ),
        `${mode} expected ${rule} at "${path}" ${detail ?? ""}, got ${JSON.stringify(result.errors)}`,
      );
    }
  }
}

const skill = (document) => document.items[0];
const server = (document) => document.items[1];
const fields = [
  {
    key: "repo",
    select: skill,
    parent: "/items/0",
    sibling: "path",
    malformed: "../..",
  },
  {
    key: "path",
    select: skill,
    parent: "/items/0",
    sibling: "repo",
    malformed: "skills/../review",
  },
  {
    key: "version",
    select: (document) => document,
    parent: "",
    sibling: "items",
    malformed: "01.2.3",
  },
  {
    key: "url",
    select: server,
    parent: "/items/1",
    sibling: "server",
    malformed: "http://mcp.example.org/tools",
  },
];

for (const { key, select, parent, sibling, malformed } of fields) {
  const path = `${parent}/${key}`;
  test(`${path} accepts a valid value under both spellings`, () => {
    checkSpellings(belt, key);
  });

  test(`${path} reports the same pattern failure under both spellings`, () => {
    const document = structuredClone(belt);
    select(document)[key] = malformed;
    checkSpellings(document, key, [[path, "pattern"]]);
  });

  test(`${path} stays distinct from a differently cased property`, () => {
    const document = structuredClone(belt);
    const target = select(document);
    const other = key[0].toUpperCase() + key.slice(1);
    target[other] = target[key];
    const extra = [parent, "additionalProperties", other];
    checkSpellings(document, other, [extra]);

    delete target[key];
    const missing = [parent, "required", key];
    if (key === "url") {
      checkSpellings(document, other, [extra], [extra, missing]);
    } else {
      checkSpellings(document, other, [extra, missing]);
    }
  });

  test(`omitting ${path} gives the same result with an escaped sibling`, () => {
    const document = structuredClone(belt);
    delete select(document)[key];
    if (key === "url") {
      checkSpellings(
        document,
        sibling,
        [],
        [
          [parent, "required", "url"],
          [parent, "required", "package"],
          [parent, "anyOf"],
        ],
      );
    } else {
      checkSpellings(document, sibling, [[parent, "required", key]]);
    }
  });
}

test("the URI format reports the decoded server URL location", () => {
  const document = structuredClone(belt);
  server(document).url = "https://mcp.example.org/bad path";
  checkSpellings(document, "url", [
    ["/items/1/url", "pattern"],
    ["/items/1/url", "format", "uri"],
  ]);
});
