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

function makeBelt() {
  return {
    format_version: 1,
    name: "package-tag-boundaries",
    version: "7.8.9+local.build",
    description: "Exercise npm and OCI package version rules.",
    license: "MIT",
    tasks: ["check package tags"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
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

function assertPackage(belt, accepted, label) {
  const text = JSON.stringify(belt);
  for (const mode of modes) {
    const validate = validators[mode];
    assert.equal(
      validate(belt),
      accepted,
      `${mode}: ${label}; got ${JSON.stringify(validate.errors)}`,
    );
    const result = readBelt(text, mode);
    assert.equal(
      result.ok,
      accepted,
      `${mode}: readBelt ${label}; got ${JSON.stringify(result.ok ? null : result.problems)}`,
    );
    if (!accepted) {
      assert.equal(
        result.problems.length,
        1,
        `${mode}: only package should fail`,
      );
      assert.equal(result.problems[0].field, "items[1].package");
      assert.ok(
        validate.errors.some(
          (error) => error.instancePath === "/items/1/package",
        ),
        `${mode}: Ajv should identify the package field`,
      );
    }
  }
}

test("npm and OCI versions obey separate exact tag rules", () => {
  const ociTag = (prerelease) => `1.2.3-${prerelease}`;
  const exactTag = ociTag("a".repeat(122));
  const overTag = ociTag("a".repeat(123));
  assert.equal(exactTag.length, 128);
  assert.equal(overTag.length, 129);

  const valid = [
    "npm:@example-org/site-tools@1.2.3-alpha.1+build.7",
    "npm:site-tools@1.2.3-01a",
    "npm:site-tools@1.2.3-0",
    `oci:localhost:5000/${"long/".repeat(12)}site-tools@${exactTag}`,
    "oci:localhost:5000/org/site-tools@1.2.3-rc.1",
    "oci:org/site-tools@1.2.3-01a",
    "oci:org/site-tools@1.2.3-0",
  ];
  const invalid = [
    "npm:site-tools@1.2.3-01",
    "oci:org/site-tools@1.2.3-01",
    `oci:localhost:5000/org/site-tools@${overTag}`,
    "oci:localhost:5000/org/site-tools@1.2.3-rc.1+build.7",
  ];

  for (const packageRef of valid) {
    const belt = makeBelt();
    belt.items[1].package = packageRef;
    assertPackage(belt, true, `accept ${packageRef}`);
  }
  for (const packageRef of invalid) {
    const belt = makeBelt();
    belt.items[1].package = packageRef;
    assertPackage(belt, false, `reject ${packageRef}`);
  }

  const withPort = "oci:localhost:5000/org/site-tools@1.2.3-rc.1";
  const afterAt = withPort.slice(withPort.lastIndexOf("@") + 1);
  assert.equal(afterAt.length, "1.2.3-rc.1".length);
  assert.equal(makeBelt().version, "7.8.9+local.build");
});
