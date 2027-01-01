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
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const modes = ["local", "portable"];
const supplementary = "\u{10400}";

function makeBelt() {
  return {
    format_version: 1,
    name: "decoded-strings",
    version: "1.2.3-alpha.1+build.7",
    description: "A valid mixed belt for decoded string checks.",
    license: "CC-BY-4.0",
    tasks: ["check a site", "review a release"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
        found_on: ["skills.sh", "skillsmp"],
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function escapedJson(value) {
  return JSON.stringify(value).replace(/[/.+]/g, (character) => {
    const hex = character.codePointAt(0).toString(16).padStart(4, "0");
    return `\\u${hex}`;
  });
}

function assertEquivalentForms(
  belt,
  { accepted, path, keyword, readerField } = {},
) {
  const literal = JSON.stringify(belt);
  const escaped = escapedJson(belt);
  assert.notEqual(escaped, literal);
  assert.deepEqual(JSON.parse(escaped), JSON.parse(literal));

  for (const [spelling, text] of [
    ["literal", literal],
    ["escaped", escaped],
  ]) {
    const parsed = JSON.parse(text);
    for (const mode of modes) {
      const validate = validators[mode];
      assert.equal(
        validate(parsed),
        accepted,
        `${mode} Ajv ${spelling}: ${JSON.stringify(validate.errors)}`,
      );
      if (!accepted) {
        assert.ok(
          validate.errors.some(
            (error) => error.instancePath === path && error.keyword === keyword,
          ),
          `${mode} Ajv ${spelling} must report ${keyword} at ${path}; got ${JSON.stringify(validate.errors)}`,
        );
      }

      const result = readBelt(text, mode);
      assert.equal(
        result.ok,
        accepted,
        `${mode} reader ${spelling}: ${JSON.stringify(result.ok ? null : result.problems)}`,
      );
      if (!accepted) {
        const field =
          readerField ??
          path
            .replace(/^\//, "")
            .replace(/\/(\d+)/g, "[$1]")
            .replaceAll("/", ".");
        assert.ok(
          result.problems.some(
            (problem) =>
              problem.field === field ||
              (field.endsWith(".found_on") &&
                problem.field.startsWith(`${field}[`)),
          ),
          `${mode} reader ${spelling} must identify ${field}; got ${JSON.stringify(result.problems)}`,
        );
      }
    }
  }
}

test("escaped separators decode before repo and folder schema validation", () => {
  const valid = makeBelt();
  assertEquivalentForms(valid, { accepted: true });

  const badRepo = makeBelt();
  badRepo.items[0].repo = "github.com/example-org/skills/extra";
  assertEquivalentForms(badRepo, {
    accepted: false,
    path: "/items/0/repo",
    keyword: "pattern",
  });

  const badFolder = makeBelt();
  badFolder.items[0].path = "skills//site-check";
  assertEquivalentForms(badFolder, {
    accepted: false,
    path: "/items/0/path",
    keyword: "pattern",
  });
});

test("SemVer punctuation remains valid after escape decoding", () => {
  const belt = makeBelt();
  belt.version = "2.4.6-rc.1+build.9";
  assertEquivalentForms(belt, { accepted: true });

  belt.version = "2.4.6+bad value";
  assertEquivalentForms(belt, {
    accepted: false,
    path: "/version",
    keyword: "pattern",
  });
});

test("decoded discovery labels that become duplicates fail uniqueItems", () => {
  const belt = makeBelt();
  belt.items[0].found_on = ["skills.sh", "skills.sh"];
  assertEquivalentForms(belt, {
    accepted: false,
    path: "/items/0/found_on",
    keyword: "uniqueItems",
    readerField: "items[0].found_on",
  });
});

test("supplementary characters honor task and description code point limits", () => {
  const exact = makeBelt();
  exact.description = supplementary.repeat(500);
  exact.tasks = [supplementary.repeat(120)];
  assert.equal([...exact.description].length, 500);
  assert.equal(exact.description.length, 1000);
  assert.equal([...exact.tasks[0]].length, 120);
  assertEquivalentForms(exact, { accepted: true });

  const tooLongDescription = makeBelt();
  tooLongDescription.description = supplementary.repeat(501);
  assertEquivalentForms(tooLongDescription, {
    accepted: false,
    path: "/description",
    keyword: "maxLength",
  });

  const tooLongTask = makeBelt();
  tooLongTask.tasks = [supplementary.repeat(121)];
  assertEquivalentForms(tooLongTask, {
    accepted: false,
    path: "/tasks/0",
    keyword: "maxLength",
  });
});

test("reader YAML subset errors stay distinct from strict schema errors", () => {
  const yamlSubsetText = `format_version: 1\nname: decoded-strings\nversion: 1.0.0\nitems:\n  - kind: skill\n    name: site-check\n    repo: github.com/example-org/skills\n    path: skills/site-check\n    commit: 0123456789abcdef0123456789abcdef01234567\ndescription: |\n  unsupported block scalar\n`;
  const yamlResult = readBelt(yamlSubsetText, "local");
  assert.equal(yamlResult.ok, false);
  assert.ok(
    yamlResult.problems.some((problem) =>
      /YAML|scalar|supported/i.test(problem.message),
    ),
    `expected a YAML subset diagnostic; got ${JSON.stringify(yamlResult.problems)}`,
  );

  const schemaBelt = makeBelt();
  schemaBelt.items[0].repo = "../skills";
  assert.equal(validators.local(schemaBelt), false);
  assert.ok(
    validators.local.errors.some(
      (error) =>
        error.instancePath === "/items/0/repo" && error.keyword === "pattern",
    ),
  );
  const schemaResult = readBelt(JSON.stringify(schemaBelt), "local");
  assert.equal(schemaResult.ok, false);
  assert.ok(
    schemaResult.problems.some((problem) => problem.field === "items[0].repo"),
    `expected a schema field diagnostic; got ${JSON.stringify(schemaResult.problems)}`,
  );
});
