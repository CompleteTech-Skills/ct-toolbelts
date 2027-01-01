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
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "docs/belt-format.md contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const schemaValidators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const modes = ["local", "portable"];

const OCI_TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const NPM_PREFIX = "npm:@example-org/site-tools@";
const OCI_PREFIX = "oci:ghcr.io/example-org/oci-tools@";

function makeMixedBelt() {
  return {
    format_version: 1,
    name: "version-limits-build-tags",
    version: "1.2.3",
    description:
      "Compare belt, npm, and OCI version rules in one mixed manifest.",
    license: "MIT",
    tasks: ["compare version rules"],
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
        package: `${NPM_PREFIX}1.2.3`,
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
      {
        kind: "tool",
        server: "oci-tools",
        package: `${OCI_PREFIX}1.2.3`,
        tools: [
          {
            name: "inspect_image",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
      {
        kind: "tool",
        server: "team-preview",
        url: "https://mcp.example.org/team-preview",
        tools: [
          {
            name: "preview_site",
            fingerprint: `sha256:${"c".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function isWrapperError(error, targetPath) {
  if (error.instancePath === "" && error.keyword === "allOf") return true;
  const itemMatch = targetPath.match(/^\/items\/(\d+)\//);
  if (!itemMatch) return false;
  const itemPath = `/items/${itemMatch[1]}`;
  if (error.instancePath === `${itemPath}/kind`) {
    return error.keyword === "const" && error.params?.allowedValue === "skill";
  }
  if (error.instancePath !== itemPath) return false;
  if (error.keyword === "oneOf") return true;
  if (error.keyword === "additionalProperties") {
    return ["server", "package", "tools"].includes(
      error.params?.additionalProperty,
    );
  }
  return (
    error.keyword === "required" &&
    ["name", "repo", "path", "commit"].includes(error.params?.missingProperty)
  );
}

function assertCase(
  belt,
  { valid, targetPath, readBeltField, keyword, label },
) {
  const text = JSON.stringify(belt);
  for (const mode of modes) {
    const schemaValidate = schemaValidators[mode];
    const ok = validateBelt(belt, schemaValidate);
    const errors = schemaValidate.errors ?? [];
    assert.equal(
      ok,
      valid,
      `${mode}: ${label}; errors=${JSON.stringify(errors)}`,
    );

    const parsed = readBelt(text, mode);
    assert.equal(
      parsed.ok,
      valid,
      `${mode}: readBelt ${label}; problems=${JSON.stringify(parsed.ok ? null : parsed.problems)}`,
    );

    if (valid) {
      assert.equal(errors.length, 0, `${mode}: expected no Ajv errors`);
    } else {
      assert.ok(
        errors.some(
          (error) =>
            error.instancePath === targetPath && error.keyword === keyword,
        ),
        `${mode}: expected ${keyword} at ${targetPath} for ${label}; got ${JSON.stringify(errors)}`,
      );
      assert.ok(
        errors.every(
          (error) =>
            error.instancePath === targetPath ||
            isWrapperError(error, targetPath),
        ),
        `${mode}: unexpected error outside ${targetPath} for ${label}; got ${JSON.stringify(errors)}`,
      );
      assert.equal(
        parsed.problems.length,
        1,
        `${mode}: readBelt should report exactly one problem for ${label}; got ${JSON.stringify(parsed.problems)}`,
      );
      assert.equal(
        parsed.problems[0].field,
        readBeltField,
        `${mode}: readBelt field mismatch for ${label}`,
      );
    }
  }
}

function ociTagOf(packageRef) {
  const at = packageRef.lastIndexOf("@");
  const mapped = `${packageRef.slice(4, at)}:${packageRef.slice(at + 1)}`;
  return mapped.slice(mapped.lastIndexOf(":") + 1);
}

test("baseline mixed manifest passes strict Ajv and readBelt in both modes", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assertCase(makeMixedBelt(), {
    valid: true,
    label: "baseline mixed manifest",
  });
});

test("prerelease numeric identifiers behave identically on belt, npm, and OCI versions", () => {
  const validVersions = [
    "1.2.3-0",
    "1.2.3-0.1.2",
    "1.2.3-01a",
    "1.2.3-0a",
    "1.2.3-alpha.0",
    "1.2.3-alpha.1",
  ];
  const invalidVersions = [
    "1.2.3-01",
    "1.2.3-00",
    "1.2.3-alpha.01",
    "1.2.3-0.01",
    "1.2.3-1.00",
  ];

  const targets = [
    {
      name: "belt",
      targetPath: "/version",
      readBeltField: "version",
      apply(belt, version) {
        belt.version = version;
      },
    },
    {
      name: "npm",
      targetPath: "/items/1/package",
      readBeltField: "items[1].package",
      apply(belt, version) {
        belt.items[1].package = `${NPM_PREFIX}${version}`;
      },
    },
    {
      name: "oci",
      targetPath: "/items/2/package",
      readBeltField: "items[2].package",
      apply(belt, version) {
        belt.items[2].package = `${OCI_PREFIX}${version}`;
      },
    },
  ];

  for (const target of targets) {
    for (const version of validVersions) {
      const belt = makeMixedBelt();
      target.apply(belt, version);
      assertCase(belt, {
        valid: true,
        label: `${target.name} accepts prerelease ${version}`,
      });
    }
    for (const version of invalidVersions) {
      const belt = makeMixedBelt();
      target.apply(belt, version);
      assertCase(belt, {
        valid: false,
        targetPath: target.targetPath,
        readBeltField: target.readBeltField,
        keyword: "pattern",
        label: `${target.name} rejects numeric prerelease ${version}`,
      });
    }
  }
});

test("build identifiers with leading zeros are allowed on belt and npm but excluded on OCI", () => {
  const buildSuffixes = [
    "+01",
    "+001.00",
    "-0+001",
    "-rc.1+007.build",
    "-01a+000.meta",
  ];

  for (const suffix of buildSuffixes) {
    const version = `1.2.3${suffix}`;

    const beltWithBuild = makeMixedBelt();
    beltWithBuild.version = version;
    assertCase(beltWithBuild, {
      valid: true,
      label: `belt accepts leading-zero build metadata ${version}`,
    });

    const npmWithBuild = makeMixedBelt();
    npmWithBuild.items[1].package = `${NPM_PREFIX}${version}`;
    assertCase(npmWithBuild, {
      valid: true,
      label: `npm accepts leading-zero build metadata ${version}`,
    });

    const ociRef = `${OCI_PREFIX}${version}`;
    assert.doesNotMatch(
      ociTagOf(ociRef),
      OCI_TAG_PATTERN,
      `documented OCI tag rule excludes ${version}`,
    );
    const ociWithBuild = makeMixedBelt();
    ociWithBuild.items[2].package = ociRef;
    assertCase(ociWithBuild, {
      valid: false,
      targetPath: "/items/2/package",
      readBeltField: "items[2].package",
      keyword: "pattern",
      label: `OCI rejects legal npm build metadata ${version}`,
    });
  }
});

test("belt 64-character version limit is independent from npm and OCI package rules", () => {
  const exact64Build = `1.2.3+00${"a".repeat(56)}`;
  const over65Build = `1.2.3+00${"a".repeat(57)}`;
  const exact64Pre = `1.2.3-0.${"a".repeat(56)}`;
  const over65Pre = `1.2.3-0.${"a".repeat(57)}`;
  const exact128Oci = `1.2.3-0.${"a".repeat(120)}`;
  const over129Oci = `1.2.3-0.${"a".repeat(121)}`;

  assert.equal(exact64Build.length, 64);
  assert.equal(over65Build.length, 65);
  assert.equal(exact64Pre.length, 64);
  assert.equal(over65Pre.length, 65);
  assert.equal(exact128Oci.length, 128);
  assert.equal(over129Oci.length, 129);

  for (const [version, accepted] of [
    [exact64Build, true],
    [over65Build, false],
    [exact64Pre, true],
    [over65Pre, false],
  ]) {
    const belt = makeMixedBelt();
    belt.version = version;
    assertCase(belt, {
      valid: accepted,
      targetPath: "/version",
      readBeltField: "version",
      keyword: "maxLength",
      label: `belt version length ${version.length} (${accepted ? "accept" : "reject"})`,
    });
  }

  for (const version of [
    exact64Build,
    over65Build,
    exact64Pre,
    over65Pre,
    exact128Oci,
    over129Oci,
  ]) {
    const belt = makeMixedBelt();
    belt.items[1].package = `${NPM_PREFIX}${version}`;
    assert.ok(belt.items[1].package.length <= 256);
    assertCase(belt, {
      valid: true,
      label: `npm accepts version length ${version.length}`,
    });
  }

  for (const [version, accepted] of [
    [exact64Pre, true],
    [over65Pre, true],
    [exact128Oci, true],
    [over129Oci, false],
    [exact64Build, false],
    [over65Build, false],
  ]) {
    const ociRef = `${OCI_PREFIX}${version}`;
    const tag = ociTagOf(ociRef);
    assert.equal(
      OCI_TAG_PATTERN.test(tag),
      accepted,
      `documented OCI tag rule for length ${version.length}`,
    );
    const belt = makeMixedBelt();
    belt.items[2].package = ociRef;
    assertCase(belt, {
      valid: accepted,
      targetPath: "/items/2/package",
      readBeltField: "items[2].package",
      keyword: "pattern",
      label: `OCI version length ${version.length} (${accepted ? "accept" : "reject"})`,
    });
  }
});

test("combined boundary manifest stays valid and isolates each single-field failure", () => {
  const combined = makeMixedBelt();
  combined.version = `1.2.3+00${"a".repeat(56)}`;
  combined.items[1].package = `${NPM_PREFIX}1.2.3-0+001.${"b".repeat(55)}`;
  combined.items[2].package = `${OCI_PREFIX}1.2.3-0.${"c".repeat(120)}`;
  assert.equal(combined.version.length, 64);
  assert.equal(combined.items[1].package.slice(NPM_PREFIX.length).length, 67);
  assert.equal(combined.items[2].package.slice(OCI_PREFIX.length).length, 128);
  assertCase(combined, {
    valid: true,
    label: "combined belt 64 / npm 67+build / OCI 128",
  });

  const badBeltLen = structuredClone(combined);
  badBeltLen.version += "a";
  assertCase(badBeltLen, {
    valid: false,
    targetPath: "/version",
    readBeltField: "version",
    keyword: "maxLength",
    label: "only belt version overflows 64 chars",
  });

  const badNpmPre = structuredClone(combined);
  badNpmPre.items[1].package = `${NPM_PREFIX}1.2.3-01+001.${"b".repeat(55)}`;
  assertCase(badNpmPre, {
    valid: false,
    targetPath: "/items/1/package",
    readBeltField: "items[1].package",
    keyword: "pattern",
    label: "only npm prerelease has leading zero",
  });

  const badOciBuild = structuredClone(combined);
  badOciBuild.items[2].package = `${OCI_PREFIX}1.2.3-rc.1+007.build`;
  assertCase(badOciBuild, {
    valid: false,
    targetPath: "/items/2/package",
    readBeltField: "items[2].package",
    keyword: "pattern",
    label: "only OCI reference carries npm build metadata",
  });
});

test("strict Ajv rejects unknown keywords and local-only server diverges outside the common subset", () => {
  const brokenSchema = structuredClone(schema);
  delete brokenSchema.$id;
  brokenSchema.properties.version.maxLenght =
    brokenSchema.properties.version.maxLength;
  delete brokenSchema.properties.version.maxLength;
  assert.throws(
    () => ajv.compile(brokenSchema),
    /unknown keyword: "maxLenght"/,
  );

  const localOnly = makeMixedBelt();
  delete localOnly.items[1].package;
  assert.equal(validateBelt(localOnly, schemaValidators.local), true);
  assert.equal(readBelt(JSON.stringify(localOnly), "local").ok, true);
  assert.equal(validateBelt(localOnly, schemaValidators.portable), false);
  const portableResult = readBelt(JSON.stringify(localOnly), "portable");
  assert.equal(portableResult.ok, false);
  assert.equal(portableResult.problems[0].field, "items[1]");
});
