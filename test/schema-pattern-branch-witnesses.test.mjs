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

function splitAlternatives(group) {
  const alternatives = [];
  let depth = 0;
  let escaped = false;
  let start = 0;
  for (let index = 0; index < group.length; index += 1) {
    const char = group[index];
    if (escaped) {
      escaped = false;
    } else if (char === "\\") {
      escaped = true;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    } else if (char === "|" && depth === 0) {
      alternatives.push(group.slice(start, index));
      start = index + 1;
    }
  }
  alternatives.push(group.slice(start));
  return alternatives;
}

function removeAlternative(pattern, marker, removedIndex) {
  const start = pattern.indexOf(marker);
  assert.notEqual(start, -1, `pattern contains ${marker}`);
  let depth = 1;
  let escaped = false;
  let end = -1;
  for (let index = start + 3; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (escaped) {
      escaped = false;
    } else if (char === "\\") {
      escaped = true;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  assert.notEqual(end, -1, `closed group for ${marker}`);
  const alternatives = splitAlternatives(pattern.slice(start + 3, end));
  assert.equal(alternatives.length, 2, `${marker} has two supported branches`);
  const retained = alternatives.filter((_, index) => index !== removedIndex);
  return `${pattern.slice(0, start)}(?:${retained[0]})${pattern.slice(end + 1)}`;
}

function makeBelt({
  path = "skills/site-check",
  commit = "a".repeat(40),
  packageRef = "npm:site-tools@1.2.3",
} = {}) {
  return {
    format_version: 1,
    name: "pattern-branch-witnesses",
    version: "1.2.3",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path,
        commit,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: packageRef,
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

const modes = ["local", "portable"];
const original = validatorsFor(schema);

function checkCase({ label, field, value, nearMiss, marker, branch, control }) {
  const key = field.endsWith("/path")
    ? "path"
    : field.endsWith("/commit")
      ? "commit"
      : "packageRef";
  for (const mode of modes) {
    const validate = original[mode];
    const witness = makeBelt({ [key]: value });
    assert.equal(validate(witness), true, `${mode}: accepts ${label}`);

    const miss = makeBelt({ [key]: nearMiss });
    assert.equal(
      validate(miss),
      false,
      `${mode}: rejects near miss for ${label}`,
    );
    assert.ok(
      validate.errors.some(
        (error) => error.keyword === "pattern" && error.instancePath === field,
      ),
      `${mode}: near miss for ${label} reports its pattern; got ${JSON.stringify(validate.errors)}`,
    );

    const changedSchema = structuredClone(schema);
    const pattern =
      field === "/items/0/path"
        ? changedSchema.$defs.skill.properties.path.pattern
        : field === "/items/0/commit"
          ? changedSchema.$defs.skill.properties.commit.pattern
          : changedSchema.$defs.toolServer.properties.package.pattern;
    const changedPattern = removeAlternative(pattern, marker, branch);
    if (field === "/items/0/path") {
      changedSchema.$defs.skill.properties.path.pattern = changedPattern;
    } else if (field === "/items/0/commit") {
      changedSchema.$defs.skill.properties.commit.pattern = changedPattern;
    } else {
      changedSchema.$defs.toolServer.properties.package.pattern =
        changedPattern;
    }
    const changed = validatorsFor(changedSchema)[mode];
    assert.equal(
      changed(witness),
      false,
      `${mode}: removing branch detects ${label}`,
    );
    assert.equal(
      changed(makeBelt({ [key]: control })),
      true,
      `${mode}: unrelated branch remains valid after removing ${label}`,
    );
  }
}

test("each commit length branch has a positive witness and near miss", () => {
  const pattern = schema.$defs.skill.properties.commit.pattern;
  checkCase({
    label: "40-character commit",
    field: "/items/0/commit",
    value: "a".repeat(40),
    nearMiss: "a".repeat(39),
    marker: "(?:",
    branch: 0,
    control: "b".repeat(64),
  });
  checkCase({
    label: "64-character commit",
    field: "/items/0/commit",
    value: "c".repeat(64),
    nearMiss: "c".repeat(63),
    marker: "(?:",
    branch: 1,
    control: "d".repeat(40),
  });
  assert.match(pattern, /\{40\}.*\{64\}/);
});

test("root and nested skill path branches have positive witnesses and near misses", () => {
  checkCase({
    label: "repository root path",
    field: "/items/0/path",
    value: ".",
    nearMiss: "..",
    marker: "(?:",
    branch: 0,
    control: "skills/site-check",
  });
  checkCase({
    label: "nested skill path",
    field: "/items/0/path",
    value: "skills/site-check",
    nearMiss: "skills/../site-check",
    marker: "(?:",
    branch: 1,
    control: ".",
  });
});

test("npm and OCI package families have positive witnesses and near misses", () => {
  const packageCases = [
    {
      label: "unscoped npm package",
      value: "npm:site-tools@1.2.3",
      nearMiss: "npm:site-tools@latest",
      control: "oci:site-tools@1.2.3",
      branch: 0,
    },
    {
      label: "scoped npm package",
      value: "npm:@example-org/site-tools@1.2.3",
      nearMiss: "npm:@example-org/site-tools@latest",
      control: "oci:site-tools@1.2.3",
      branch: 0,
    },
    {
      label: "OCI package without registry",
      value: "oci:example-org/site-tools@1.2.3",
      nearMiss: "oci:example-org/site-tools@latest",
      control: "npm:site-tools@1.2.3",
      branch: 1,
    },
    {
      label: "OCI package with registry",
      value: "oci:ghcr.io/example-org/site-tools@1.2.3",
      nearMiss: "oci:ghcr.io/example-org/site-tools@latest",
      control: "npm:site-tools@1.2.3",
      branch: 1,
    },
  ];
  for (const entry of packageCases) {
    checkCase({
      ...entry,
      field: "/items/1/package",
      marker: "(?:npm:",
    });
  }
});
