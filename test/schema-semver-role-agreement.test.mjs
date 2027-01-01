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
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const modes = ["local", "portable"];

const ROLES = {
  belt: {
    ajvPath: "/version",
    readerField: "version",
    apply(belt, version) {
      belt.version = version;
    },
  },
  npm: {
    ajvPath: "/items/1/package",
    readerField: "items[1].package",
    apply(belt, version, prefix = "npm:t@") {
      belt.items[1].package = `${prefix}${version}`;
    },
  },
  oci: {
    ajvPath: "/items/2/package",
    readerField: "items[2].package",
    apply(belt, version, prefix = "oci:org/t@") {
      belt.items[2].package = `${prefix}${version}`;
    },
  },
};

function makeBelt({
  version = "1.2.3",
  npmVersion = "1.2.3",
  ociVersion = "1.2.3",
  npmPrefix = "npm:t@",
  ociPrefix = "oci:org/t@",
} = {}) {
  return {
    format_version: 1,
    name: "semver-role-agreement",
    version,
    description:
      "Compare SemVer spelling across belt version, npm package, and OCI tag.",
    license: "MIT",
    tasks: ["check semver role agreement"],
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
        server: "npm-tools",
        package: `${npmPrefix}${npmVersion}`,
        tools: [
          {
            name: "check_npm",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
      {
        kind: "tool",
        server: "oci-tools",
        package: `${ociPrefix}${ociVersion}`,
        tools: [
          {
            name: "check_oci",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function isWrapperError(error, ajvPath) {
  if (error.keyword === "allOf" && error.instancePath === "") return true;
  const itemMatch = ajvPath.match(/^(\/items\/\d+)\//);
  if (!itemMatch) return false;
  const itemPath = itemMatch[1];
  // When a toolServer item fails its own branch, Ajv allErrors also reports
  // why the sibling skill branch in items.items.oneOf did not match.
  return (
    (error.keyword === "oneOf" && error.instancePath === itemPath) ||
    (error.keyword === "const" &&
      error.instancePath === `${itemPath}/kind` &&
      error.params.allowedValue === "skill") ||
    (error.keyword === "required" &&
      error.instancePath === itemPath &&
      ["name", "repo", "path", "commit"].includes(
        error.params.missingProperty,
      )) ||
    (error.keyword === "additionalProperties" &&
      error.instancePath === itemPath &&
      ["server", "package", "tools"].includes(error.params.additionalProperty))
  );
}

function assertBelt(belt, accepted, label, { role, expectedKeyword } = {}) {
  const json = JSON.stringify(belt);
  for (const mode of modes) {
    const validate = validators[mode];
    const valid = validate(belt);
    assert.equal(
      valid,
      accepted,
      `${mode}: Ajv ${label}; errors=${JSON.stringify(validate.errors)}`,
    );

    const parsed = readBelt(json, mode);
    assert.equal(
      parsed.ok,
      accepted,
      `${mode}: readBelt ${label}; problems=${JSON.stringify(parsed.ok ? null : parsed.problems)}`,
    );

    if (accepted) {
      assert.equal(validate.errors, null, `${mode}: expected no Ajv errors`);
      continue;
    }

    const { ajvPath, readerField } = ROLES[role];
    const targetErrors = validate.errors.filter(
      (error) => error.instancePath === ajvPath,
    );
    assert.ok(
      targetErrors.length > 0,
      `${mode}: expected Ajv error at ${ajvPath} for ${label}; got ${JSON.stringify(validate.errors)}`,
    );
    if (expectedKeyword) {
      assert.ok(
        targetErrors.some((error) => error.keyword === expectedKeyword),
        `${mode}: expected ${expectedKeyword} at ${ajvPath} for ${label}; got ${JSON.stringify(targetErrors)}`,
      );
    }
    assert.ok(
      validate.errors.every(
        (error) =>
          error.instancePath === ajvPath || isWrapperError(error, ajvPath),
      ),
      `${mode}: unexpected Ajv errors outside ${ajvPath} for ${label}: ${JSON.stringify(validate.errors)}`,
    );

    assert.equal(
      parsed.problems.length,
      1,
      `${mode}: expected exactly 1 readBelt problem for ${label}; got ${JSON.stringify(parsed.problems)}`,
    );
    assert.equal(
      parsed.problems[0].field,
      readerField,
      `${mode}: expected readBelt field ${readerField} for ${label}`,
    );
  }
}

function checkRolePair(
  role,
  { accepted, rejected, keyword = "pattern", prefix, baseline },
) {
  const control = makeBelt(baseline);
  ROLES[role].apply(control, accepted, prefix);
  assertBelt(control, true, `accept ${role}=${JSON.stringify(accepted)}`);

  const candidate = makeBelt(baseline);
  ROLES[role].apply(candidate, rejected, prefix);
  assertBelt(candidate, false, `reject ${role}=${JSON.stringify(rejected)}`, {
    role,
    expectedKeyword: keyword,
  });
}

test("same valid release and prerelease components agree across all three roles", () => {
  const shared = [
    "0.0.0",
    "1.2.3",
    "10.20.30",
    "1.2.3-0",
    "1.2.3-1",
    "1.2.3-alpha",
    "1.2.3-alpha.1",
    "1.2.3-0a",
    "1.2.3-01a",
    "1.2.3-0.01a",
    "1.2.3-00-",
    "1.2.3--",
    "1.2.3-1-2.0-",
    "1.2.3-rc.1",
  ];
  for (const version of shared) {
    assertBelt(
      makeBelt({ version, npmVersion: version, ociVersion: version }),
      true,
      `all roles accept ${JSON.stringify(version)}`,
    );
  }
});

test("shared invalid release, prerelease, and syntax forms fail one role at a time", () => {
  const pairs = [
    { rejected: "01.2.3", accepted: "1.2.3" },
    { rejected: "1.02.3", accepted: "1.2.3" },
    { rejected: "1.2.03", accepted: "1.2.3" },
    { rejected: "1.2", accepted: "1.2.3" },
    { rejected: "1.2.3.4", accepted: "1.2.3" },
    { rejected: "v1.2.3", accepted: "1.2.3" },
    { rejected: "1.2.3-", accepted: "1.2.3-a" },
    { rejected: "1.2.3-.a", accepted: "1.2.3-a" },
    { rejected: "1.2.3-a.", accepted: "1.2.3-a" },
    { rejected: "1.2.3-a..b", accepted: "1.2.3-a.b" },
    { rejected: "1.2.3-a_b", accepted: "1.2.3-a-b" },
    { rejected: "1.2.3\n", accepted: "1.2.3" },
    { rejected: "latest", accepted: "1.2.3" },
    { rejected: "^1.2.3", accepted: "1.2.3" },
    { rejected: "~1.2.3", accepted: "1.2.3" },
  ];
  for (const role of Object.keys(ROLES)) {
    for (const pair of pairs) {
      checkRolePair(role, pair);
    }
  }
});

test("numeric prerelease leading zeros are rejected while alphanumeric identifiers are accepted", () => {
  const pairs = [
    { rejected: "1.2.3-00", accepted: "1.2.3-0" },
    { rejected: "1.2.3-01", accepted: "1.2.3-01a" },
    { rejected: "1.2.3-alpha.01", accepted: "1.2.3-alpha.01a" },
    { rejected: "1.2.3-01.alpha", accepted: "1.2.3-01a.alpha" },
    { rejected: "1.2.3-00.1", accepted: "1.2.3-00-.1" },
  ];
  for (const role of Object.keys(ROLES)) {
    for (const pair of pairs) {
      checkRolePair(role, pair);
    }
  }
});

test("build metadata and leading zeros in build identifiers are accepted on belt and npm but rejected on OCI", () => {
  const withBuild = [
    "1.2.3+0",
    "1.2.3+00",
    "1.2.3+01",
    "1.2.3+001.002",
    "1.2.3-0+001",
    "1.2.3-01a+00.01",
    "1.2.3+01-build",
    "1.2.3-rc.1+007.exp-sha.5114f85",
  ];
  for (const version of withBuild) {
    const core = version.split("+")[0];
    // Belt and npm accept the same build metadata together while OCI uses the core version.
    assertBelt(
      makeBelt({ version, npmVersion: version, ociVersion: core }),
      true,
      `belt and npm accept ${JSON.stringify(version)} while oci keeps ${JSON.stringify(core)}`,
    );
    // Keeping the accepted build metadata on belt and npm isolates OCI rejection.
    assertBelt(
      makeBelt({ version, npmVersion: version, ociVersion: version }),
      false,
      `oci rejects ${JSON.stringify(version)} even when belt and npm accept it`,
      { role: "oci", expectedKeyword: "pattern" },
    );
  }
});

test("malformed build metadata is rejected on belt and npm with valid controls", () => {
  const pairs = [
    { rejected: "1.2.3+", accepted: "1.2.3+0" },
    { rejected: "1.2.3+.01", accepted: "1.2.3+01" },
    { rejected: "1.2.3+01.", accepted: "1.2.3+01" },
    { rejected: "1.2.3+01..02", accepted: "1.2.3+01.02" },
    { rejected: "1.2.3+a_b", accepted: "1.2.3+a-b" },
    { rejected: "1.2.3+a+b", accepted: "1.2.3+a.b" },
  ];
  for (const role of ["belt", "npm"]) {
    for (const pair of pairs) {
      checkRolePair(role, pair);
    }
  }
});

test("each role enforces its separate length ceiling independently", () => {
  // Belt version ceiling is 64 characters.
  const len64Pre = `1.2.3-${"a".repeat(58)}`;
  const len65Pre = `1.2.3-${"a".repeat(59)}`;
  const len64Build = `1.2.3+${"0".repeat(58)}`;
  const len65Build = `1.2.3+${"0".repeat(59)}`;
  assert.equal(len64Pre.length, 64);
  assert.equal(len65Pre.length, 65);
  assert.equal(len64Build.length, 64);
  assert.equal(len65Build.length, 65);

  checkRolePair("belt", {
    accepted: len64Pre,
    rejected: len65Pre,
    keyword: "maxLength",
  });
  checkRolePair("belt", {
    accepted: len64Build,
    rejected: len65Build,
    keyword: "maxLength",
  });
  // npm and OCI both accept the 65-char prerelease that belt rejects.
  assertBelt(
    makeBelt({ version: len64Pre, npmVersion: len65Pre, ociVersion: len65Pre }),
    true,
    "npm and oci accept 65-char prerelease while belt stays at 64",
  );
  // npm accepts the 65-char build metadata that belt rejects.
  assertBelt(
    makeBelt({
      version: len64Build,
      npmVersion: len65Build,
      ociVersion: "1.2.3",
    }),
    true,
    "npm accepts 65-char build metadata while belt stays at 64",
  );

  // OCI tag ceiling is 128 characters (enforced by pattern lookahead).
  const len128 = `1.2.3-${"a".repeat(122)}`;
  const len129 = `1.2.3-${"a".repeat(123)}`;
  assert.equal(len128.length, 128);
  assert.equal(len129.length, 129);

  checkRolePair("oci", {
    accepted: len128,
    rejected: len129,
    keyword: "pattern",
    baseline: { version: "1.2.3", npmVersion: len129 },
  });
  // With a registry port before /, the tag ceiling still applies only after @.
  checkRolePair("oci", {
    accepted: len128,
    rejected: len129,
    keyword: "pattern",
    prefix: "oci:localhost:5000/org/t@",
  });
  // npm accepts the 129-char prerelease that OCI rejects.
  assertBelt(
    makeBelt({ version: "1.2.3", npmVersion: len129, ociVersion: len128 }),
    true,
    "npm accepts 129-char prerelease while oci stays at 128",
  );

  // Full package maxLength is 256 for both npm and oci.
  const ociMaxImage = "a".repeat(123);
  const ociPrefix256 = `oci:${ociMaxImage}@`;
  const ociPrefix257 = `oci:${ociMaxImage}b@`;
  assert.equal(`${ociPrefix256}${len128}`.length, 256);
  assert.equal(`${ociPrefix257}${len128}`.length, 257);
  assertBelt(
    makeBelt({ ociPrefix: ociPrefix256, ociVersion: len128 }),
    true,
    "oci accepts 256-char full package with 128-char tag",
  );
  assertBelt(
    makeBelt({ ociPrefix: ociPrefix257, ociVersion: len128 }),
    false,
    "oci rejects 257-char full package even with 128-char tag",
    { role: "oci", expectedKeyword: "maxLength" },
  );

  const npmPrefix = "npm:a@";
  const npmPre250 = `1.2.3-${"a".repeat(244)}`;
  const npmPre251 = `1.2.3-${"a".repeat(245)}`;
  const npmBuild250 = `1.2.3+${"0".repeat(244)}`;
  const npmBuild251 = `1.2.3+${"0".repeat(245)}`;
  assert.equal(`${npmPrefix}${npmPre250}`.length, 256);
  assert.equal(`${npmPrefix}${npmPre251}`.length, 257);
  assert.equal(`${npmPrefix}${npmBuild250}`.length, 256);
  assert.equal(`${npmPrefix}${npmBuild251}`.length, 257);

  checkRolePair("npm", {
    accepted: npmPre250,
    rejected: npmPre251,
    keyword: "maxLength",
    prefix: npmPrefix,
  });
  checkRolePair("npm", {
    accepted: npmBuild250,
    rejected: npmBuild251,
    keyword: "maxLength",
    prefix: npmPrefix,
  });
});
