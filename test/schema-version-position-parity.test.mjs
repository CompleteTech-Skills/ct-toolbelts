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
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const baseBelt = {
  format_version: 1,
  name: "version-check",
  version: "1.2.3",
  items: [
    {
      kind: "skill",
      name: "sample-skill",
      repo: "github.com/example/skills",
      path: "skills/sample",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
    {
      kind: "tool",
      server: "sample-tools",
      package: "npm:sample-tools@1.2.3",
      tools: [
        {
          name: "sample",
          fingerprint: `sha256:${"a".repeat(64)}`,
        },
      ],
    },
  ],
};

const fields = [
  {
    name: "belt version",
    path: ["version"],
    encode: (version) => version,
  },
  {
    name: "unscoped npm origin",
    path: ["items", 1, "package"],
    encode: (version) => `npm:sample-tools@${version}`,
  },
  {
    name: "scoped npm origin",
    path: ["items", 1, "package"],
    encode: (version) => `npm:@example-org/sample-tools@${version}`,
  },
  {
    name: "OCI origin",
    path: ["items", 1, "package"],
    encode: (version) => `oci:ghcr.io/example-org/sample-tools@${version}`,
  },
];

// Each bad component has a nearby accepted spelling. Numeric prerelease
// identifiers cannot have leading zeroes; alphanumeric identifiers can.
const grammarCases = [
  { rule: "major leading zero", valid: "0.2.3", invalid: "01.2.3" },
  { rule: "minor leading zero", valid: "1.0.3", invalid: "1.02.3" },
  { rule: "patch leading zero", valid: "1.2.0", invalid: "1.2.03" },
  {
    rule: "numeric prerelease leading zero",
    valid: "1.2.3-rc.1",
    invalid: "1.2.3-rc.01",
  },
  {
    rule: "alphanumeric prerelease leading zero",
    valid: "1.2.3-rc.01a",
    invalid: "1.2.3-rc.01",
  },
  {
    rule: "empty internal prerelease identifier",
    valid: "1.2.3-alpha.a.beta",
    invalid: "1.2.3-alpha..beta",
  },
  {
    rule: "empty internal build identifier",
    valid: "1.2.3+build.meta",
    invalid: "1.2.3+build..meta",
    withoutOci: true,
  },
  {
    rule: "zeroes in build metadata",
    valid: "1.2.3+0.00.000",
    invalid: "1.2.3+0..000",
    withoutOci: true,
  },
  {
    rule: "multiple suffix separators",
    valid: "1.2.3-alpha+build.2",
    invalid: "1.2.3-alpha+build+other",
    withoutOci: true,
  },
];

function setPath(value, path, replacement) {
  let target = value;
  for (const key of path.slice(0, -1)) target = target[key];
  target[path.at(-1)] = replacement;
}

function assertFieldFailure(validate, belt, field, context) {
  assert.equal(validate(belt), false, context);
  assert.ok(
    validate.errors?.some((error) => error.instancePath === field),
    `${context} should fail at ${field}; got ${JSON.stringify(validate.errors)}`,
  );
}

test("shared SemVer grammar agrees at every version position and schema mode", () => {
  for (const grammarCase of grammarCases) {
    for (const field of fields) {
      if (grammarCase.withoutOci && field.name === "OCI origin") continue;
      for (const [mode, validate] of [
        ["local", validateLocal],
        ["portable", validatePortable],
      ]) {
        for (const [label, version, expected] of [
          ["positive neighbor", grammarCase.valid, true],
          ["rejected value", grammarCase.invalid, false],
        ]) {
          const belt = structuredClone(baseBelt);
          setPath(belt, field.path, field.encode(version));
          const context = `${mode} ${field.name}: ${grammarCase.rule} ${label} ${version}`;
          if (expected) {
            assert.equal(validate(belt), true, context);
          } else {
            assertFieldFailure(
              validate,
              belt,
              `/${field.path.join("/")}`,
              context,
            );
          }
        }
      }
    }
  }
});

test("OCI tag restrictions stay distinct from shared SemVer grammar", () => {
  const validTags = [
    `oci:ghcr.io/example-org/sample-tools@1.2.3-${"a".repeat(122)}`,
    "oci:ghcr.io/example-org/sample-tools@1.2.3-rc.1",
  ];
  const invalidTags = [
    // Build metadata is valid shared SemVer but '+' is forbidden in OCI tags.
    "oci:ghcr.io/example-org/sample-tools@1.2.3+build.1",
    // OCI distribution tags have a maximum length of 128 characters.
    `oci:ghcr.io/example-org/sample-tools@1.2.3-${"a".repeat(123)}`,
  ];

  for (const [mode, validate] of [
    ["local", validateLocal],
    ["portable", validatePortable],
  ]) {
    for (const origin of validTags) {
      const belt = structuredClone(baseBelt);
      belt.items[1].package = origin;
      assert.equal(validate(belt), true, `${mode} accepts OCI tag ${origin}`);
    }
    for (const origin of invalidTags) {
      const belt = structuredClone(baseBelt);
      belt.items[1].package = origin;
      assertFieldFailure(
        validate,
        belt,
        "/items/1/package",
        `${mode} rejects OCI tag constraint ${origin}`,
      );
    }
  }
});
