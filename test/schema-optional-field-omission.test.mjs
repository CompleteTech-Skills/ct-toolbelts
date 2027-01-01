import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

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
const modes = ["local", "portable"];

function makeBelt() {
  return {
    format_version: 1,
    name: "optional-fields",
    version: "1.2.3",
    description: "Synthetic mixed belt.",
    license: "CC-BY-4.0",
    tasks: ["check a site", "review a release"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/site-skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
        found_on: ["skills.sh", "skillsmp"],
      },
      {
        kind: "tool",
        server: "package-tools",
        package: "npm:@example-org/package-tools@1.2.3",
        tools: [
          {
            name: "check_page",
            fingerprint:
              "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        ],
      },
      {
        kind: "tool",
        server: "remote-tools",
        url: "https://mcp.example.org/tools",
        tools: [
          {
            name: "review_page",
            fingerprint:
              "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          },
        ],
      },
    ],
  };
}

const optionalFields = [
  ["belt.description", (belt) => delete belt.description],
  ["belt.license", (belt) => delete belt.license],
  ["belt.tasks", (belt) => delete belt.tasks],
  ["belt.category", (belt) => delete belt.category],
  ["skill.found_on", (belt) => delete belt.items[0].found_on],
  ["package-server.package", (belt) => delete belt.items[1].package],
  ["url-server.url", (belt) => delete belt.items[2].url],
];

function assertParity(text, mode, expected, omissions) {
  const label = `omissions [${omissions.join(", ") || "none"}] (${mode})`;
  const document = JSON.parse(text);
  assert.equal(validators[mode](document), expected, `${label}: Ajv`);
  const result = readBelt(text, mode);
  assert.equal(result.ok, expected, `${label}: readBelt`);
}

function assertInvalidValue(field, edit, value, label) {
  const belt = makeBelt();
  edit(belt, value);
  const text = JSON.stringify(belt);
  for (const mode of modes)
    assertParity(text, mode, false, [`${field}=${label}`]);
}

test("optional field omissions agree between Ajv and readBelt", async (t) => {
  const fullText = JSON.stringify(makeBelt());
  for (const mode of modes) assertParity(fullText, mode, true, []);

  for (let mask = 0; mask < 1 << optionalFields.length; mask++) {
    const belt = makeBelt();
    const omissions = [];
    for (let index = 0; index < optionalFields.length; index++) {
      if ((mask & (1 << index)) === 0) continue;
      const [field, omit] = optionalFields[index];
      omit(belt);
      omissions.push(field);
    }
    const text = JSON.stringify(belt);
    const hasOriginOmission = omissions.some(
      (field) => field.includes(".package") || field.includes(".url"),
    );
    await t.test(`omissions [${omissions.join(", ") || "none"}]`, () => {
      assertParity(text, "local", true, omissions);
      assertParity(text, "portable", !hasOriginOmission, omissions);
    });
  }
});

test("optional fields distinguish absence from null and empty values", () => {
  const invalidFields = [
    ["belt.description", (belt, value) => (belt.description = value)],
    ["belt.license", (belt, value) => (belt.license = value)],
    ["belt.tasks", (belt, value) => (belt.tasks = value)],
    ["belt.category", (belt, value) => (belt.category = value)],
    ["skill.found_on", (belt, value) => (belt.items[0].found_on = value)],
    [
      "package-server.package",
      (belt, value) => (belt.items[1].package = value),
    ],
    ["url-server.url", (belt, value) => (belt.items[2].url = value)],
  ];

  for (const [field, edit] of invalidFields) {
    assertInvalidValue(field, edit, null, "null");
    if (field !== "skill.found_on")
      assertInvalidValue(field, edit, "", "empty string");
  }

  assertInvalidValue(
    "belt.tasks",
    (belt, value) => (belt.tasks = value),
    [""],
    '[""]',
  );
  assertInvalidValue(
    "skill.found_on",
    (belt, value) => (belt.items[0].found_on = value),
    [""],
    '[""]',
  );

  for (const [field, edit] of [
    ["belt.tasks", (belt, value) => (belt.tasks = value)],
    ["skill.found_on", (belt, value) => (belt.items[0].found_on = value)],
  ]) {
    const belt = makeBelt();
    edit(belt, []);
    const text = JSON.stringify(belt);
    for (const mode of modes) assertParity(text, mode, true, [`${field}=[]`]);
  }
});

test("portable origin omission is per server", () => {
  const oneServerMissing = makeBelt();
  delete oneServerMissing.items[1].package;
  const oneServerText = JSON.stringify(oneServerMissing);
  assertParity(oneServerText, "local", true, ["package-server.package"]);
  assertParity(oneServerText, "portable", false, ["package-server.package"]);

  const bothMissing = makeBelt();
  delete bothMissing.items[1].package;
  delete bothMissing.items[2].url;
  const bothText = JSON.stringify(bothMissing);
  assertParity(bothText, "local", true, [
    "package-server.package",
    "url-server.url",
  ]);
  assertParity(bothText, "portable", false, [
    "package-server.package",
    "url-server.url",
  ]);
});
