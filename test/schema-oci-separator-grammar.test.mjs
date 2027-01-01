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
const FIXED_VERSION = "1.2.3";

function makeMixedBelt(packageRef) {
  return {
    format_version: 1,
    name: "oci-separator-grammar",
    version: "1.0.0",
    description: "Exercise OCI repository component separator rules.",
    license: "MIT",
    tasks: ["check OCI repository separators"],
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
        package: packageRef,
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
      {
        kind: "tool",
        server: "remote-tools",
        url: "https://mcp.example.org/tools",
        tools: [
          {
            name: "list_pages",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function assertFixedVersion(packageRef) {
  const at = packageRef.lastIndexOf("@");
  assert.ok(at > 0, `expected exact version separator in ${packageRef}`);
  assert.equal(
    packageRef.slice(at + 1),
    FIXED_VERSION,
    `expected fixed version ${FIXED_VERSION} on ${packageRef}`,
  );
}

const SKILL_REQUIRED = new Set(["name", "repo", "path", "commit"]);
const TOOL_ONLY_PROPS = new Set(["server", "package", "tools"]);

function isPackageFailureError(error) {
  if (
    error.instancePath === "/items/1/package" &&
    error.keyword === "pattern"
  ) {
    return true;
  }
  if (error.instancePath === "/items/1") {
    if (error.keyword === "oneOf") return true;
    if (
      error.keyword === "required" &&
      SKILL_REQUIRED.has(error.params.missingProperty)
    ) {
      return true;
    }
    if (
      error.keyword === "additionalProperties" &&
      TOOL_ONLY_PROPS.has(error.params.additionalProperty)
    ) {
      return true;
    }
  }
  if (
    error.instancePath === "/items/1/kind" &&
    error.keyword === "const" &&
    error.params.allowedValue === "skill"
  ) {
    return true;
  }
  if (error.instancePath === "" && error.keyword === "allOf") {
    return true;
  }
  return false;
}

function assertPackage(packageRef, accepted, label) {
  assertFixedVersion(packageRef);
  const belt = makeMixedBelt(packageRef);
  const text = JSON.stringify(belt);

  for (const mode of modes) {
    const validate = validators[mode];
    assert.equal(
      validate(belt),
      accepted,
      `${mode}: Ajv ${label} (${packageRef}); got ${JSON.stringify(validate.errors)}`,
    );

    const result = readBelt(text, mode);
    assert.equal(
      result.ok,
      accepted,
      `${mode}: readBelt ${label} (${packageRef}); got ${JSON.stringify(result.ok ? null : result.problems)}`,
    );

    if (!accepted) {
      assert.equal(
        result.problems.length,
        1,
        `${mode}: expected single readBelt problem for ${packageRef}, got ${JSON.stringify(result.problems)}`,
      );
      assert.equal(
        result.problems[0].field,
        "items[1].package",
        `${mode}: expected readBelt field items[1].package for ${packageRef}`,
      );
      assert.ok(
        validate.errors.some(
          (error) =>
            error.instancePath === "/items/1/package" &&
            error.keyword === "pattern",
        ),
        `${mode}: expected Ajv pattern error at /items/1/package for ${packageRef}, got ${JSON.stringify(validate.errors)}`,
      );
      assert.ok(
        validate.errors.every(isPackageFailureError),
        `${mode}: unexpected errors outside items[1].package for ${packageRef}: ${JSON.stringify(validate.errors)}`,
      );
    }
  }
}

test("accepts valid OCI repository separators and mixed nested components", () => {
  const valid = [
    // Single and double underscores
    `oci:a_b@${FIXED_VERSION}`,
    `oci:a__b@${FIXED_VERSION}`,
    `oci:org_name/tool_name@${FIXED_VERSION}`,
    `oci:org__name/tool__name@${FIXED_VERSION}`,
    `oci:org/a_b__c_d@${FIXED_VERSION}`,
    // Single hyphens and runs of hyphens
    `oci:a-b@${FIXED_VERSION}`,
    `oci:a--b@${FIXED_VERSION}`,
    `oci:a---b@${FIXED_VERSION}`,
    `oci:org-a/tool--b@${FIXED_VERSION}`,
    `oci:org/a----b@${FIXED_VERSION}`,
    // Dot separators
    `oci:a.b@${FIXED_VERSION}`,
    `oci:org.name/tool.name@${FIXED_VERSION}`,
    `oci:registry.example/org.team/tool.v2@${FIXED_VERSION}`,
    // Mixed nested components (with and without registry host/port)
    `oci:org_1/team__2/tool--3.v4@${FIXED_VERSION}`,
    `oci:registry.example.org:5000/org_1/team__2/tool---3.v4@${FIXED_VERSION}`,
    `oci:localhost:5000/a.b/c_d__e---f.g@${FIXED_VERSION}`,
    `oci:a1.b2-c3/d4_e5__f6-g7--h8/i9.j0@${FIXED_VERSION}`,
    // Single-character components
    `oci:a/b/c@${FIXED_VERSION}`,
    `oci:a_b_c/d.e.f/g-h--i@${FIXED_VERSION}`,
  ];

  for (const packageRef of valid) {
    assertPackage(packageRef, true, "accept valid OCI separator pattern");
  }
});

test("rejects invalid OCI empty components, trailing separators and unsupported combinations", () => {
  const invalid = [
    // Empty components
    `oci:@${FIXED_VERSION}`,
    `oci:/tool@${FIXED_VERSION}`,
    `oci:org/@${FIXED_VERSION}`,
    `oci:org//tool@${FIXED_VERSION}`,
    `oci:registry.example:5000/@${FIXED_VERSION}`,
    `oci:registry.example:5000//tool@${FIXED_VERSION}`,
    `oci:org/team//tool@${FIXED_VERSION}`,
    // Leading separators
    `oci:_tool@${FIXED_VERSION}`,
    `oci:__tool@${FIXED_VERSION}`,
    `oci:.tool@${FIXED_VERSION}`,
    `oci:-tool@${FIXED_VERSION}`,
    `oci:org/_tool@${FIXED_VERSION}`,
    `oci:org/__tool@${FIXED_VERSION}`,
    `oci:org/.tool@${FIXED_VERSION}`,
    `oci:org/-tool@${FIXED_VERSION}`,
    `oci:_org/tool@${FIXED_VERSION}`,
    `oci:.org/tool@${FIXED_VERSION}`,
    `oci:-org/tool@${FIXED_VERSION}`,
    // Trailing separators
    `oci:tool_@${FIXED_VERSION}`,
    `oci:tool__@${FIXED_VERSION}`,
    `oci:tool.@${FIXED_VERSION}`,
    `oci:tool-@${FIXED_VERSION}`,
    `oci:tool--@${FIXED_VERSION}`,
    `oci:org/tool_@${FIXED_VERSION}`,
    `oci:org/tool__@${FIXED_VERSION}`,
    `oci:org/tool.@${FIXED_VERSION}`,
    `oci:org/tool-@${FIXED_VERSION}`,
    `oci:org/tool--@${FIXED_VERSION}`,
    `oci:org_/tool@${FIXED_VERSION}`,
    `oci:org__/tool@${FIXED_VERSION}`,
    `oci:org./tool@${FIXED_VERSION}`,
    `oci:org-/tool@${FIXED_VERSION}`,
    // Unsupported separator counts and combinations
    `oci:a___b@${FIXED_VERSION}`,
    `oci:org/a___b@${FIXED_VERSION}`,
    `oci:a..b@${FIXED_VERSION}`,
    `oci:org/a..b@${FIXED_VERSION}`,
    `oci:org/a._b@${FIXED_VERSION}`,
    `oci:org/a_.b@${FIXED_VERSION}`,
    `oci:org/a.-b@${FIXED_VERSION}`,
    `oci:org/a-.b@${FIXED_VERSION}`,
    `oci:org/a_-b@${FIXED_VERSION}`,
    `oci:org/a-_b@${FIXED_VERSION}`,
    `oci:org/a.__b@${FIXED_VERSION}`,
    `oci:org/a__-b@${FIXED_VERSION}`,
    `oci:org/a--_b@${FIXED_VERSION}`,
    // Registry host/port rejects repository-only separators
    `oci:a_b:5000/tool@${FIXED_VERSION}`,
    `oci:a--b:5000/tool@${FIXED_VERSION}`,
    `oci:a..b:5000/tool@${FIXED_VERSION}`,
  ];

  for (const packageRef of invalid) {
    assertPackage(packageRef, false, "reject invalid OCI separator pattern");
  }
});

test("contrasts npm package names where separator and nesting rules differ", () => {
  // Trailing separators, triple underscores, double dots, and mixed adjacent
  // separators are accepted in npm package names but rejected in OCI repos.
  const npmAllowedOciRejected = [
    ["a___b", "a___b"],
    ["a..b", "a..b"],
    ["a._b", "a._b"],
    ["a_.b", "a_.b"],
    ["a.-b", "a.-b"],
    ["a-.b", "a-.b"],
    ["a_-b", "a_-b"],
    ["a-_b", "a-_b"],
    ["tool_", "tool_"],
    ["tool__", "tool__"],
    ["tool.", "tool."],
    ["tool-", "tool-"],
    ["@org_/tool", "org_/tool"],
    ["@org./tool", "org./tool"],
    ["@org-/tool", "org-/tool"],
    ["@org/a___b", "org/a___b"],
    ["@org/a..b", "org/a..b"],
  ];

  for (const [npmName, ociRepo] of npmAllowedOciRejected) {
    assertPackage(
      `npm:${npmName}@${FIXED_VERSION}`,
      true,
      "accept npm separator form rejected by OCI",
    );
    assertPackage(
      `oci:${ociRepo}@${FIXED_VERSION}`,
      false,
      "reject OCI separator form accepted by npm",
    );
  }

  // Unscoped nested paths are accepted for OCI repositories but rejected for npm.
  const ociAllowedNpmRejected = ["org/tool", "org/team/tool", "a_b/c__d/e--f"];
  for (const repo of ociAllowedNpmRejected) {
    assertPackage(
      `oci:${repo}@${FIXED_VERSION}`,
      true,
      "accept nested OCI repository",
    );
    assertPackage(
      `npm:${repo}@${FIXED_VERSION}`,
      false,
      "reject unscoped nested npm package",
    );
  }
});
