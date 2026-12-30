import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const commit = "0123456789abcdef0123456789abcdef01234567";
const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;
const fpC = `sha256:${"c".repeat(64)}`;

const beltVersionMax = schema.properties.version.maxLength;
const packageMax = schema.$defs.toolServer.properties.package.maxLength;
const ociTagMax = 128;

function lineOf(text, needle, occurrence = 1) {
  const lines = text.split(/\r?\n/);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      seen++;
      if (seen === occurrence) return i + 1;
    }
  }
  throw new Error(`Could not find occurrence ${occurrence} of ${needle}`);
}

function makeMixedBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "version-diagnostics-belt",
    version: "2.3.4",
    items: [
      {
        kind: "skill",
        name: "release-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/release-check",
        commit,
      },
      {
        kind: "tool",
        server: "npm-tools",
        package: "npm:@example-org/site-tools@0.4.2-rc.1+build.01",
        tools: [{ name: "check_links", fingerprint: fpA }],
      },
      {
        kind: "tool",
        server: "oci-tools",
        package: "oci:ghcr.io/example-org/site-tools@3.1.0-alpha.0",
        tools: [{ name: "render_preview", fingerprint: fpB }],
      },
    ],
    ...overrides,
  };
}

function toYaml(belt) {
  const lines = [
    `format_version: ${typeof belt.format_version === "string" ? JSON.stringify(belt.format_version) : belt.format_version}`,
    `name: ${belt.name}`,
    `version: ${typeof belt.version === "string" ? JSON.stringify(belt.version) : belt.version}`,
    "items:",
  ];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      lines.push(
        "  - kind: skill",
        `    name: ${item.name}`,
        `    repo: ${item.repo}`,
        `    path: ${item.path}`,
        `    commit: ${JSON.stringify(item.commit)}`,
      );
    } else {
      lines.push("  - kind: tool", `    server: ${item.server}`);
      if ("package" in item) {
        lines.push(
          `    package: ${typeof item.package === "string" ? JSON.stringify(item.package) : item.package}`,
        );
      }
      lines.push("    tools:");
      for (const tool of item.tools) {
        lines.push(
          `      - name: ${tool.name}`,
          `        fingerprint: ${tool.fingerprint}`,
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}

function assertRejected(result, field, expectedLine, fixPattern) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0);
  const matching = result.problems.filter((p) => p.field === field);
  assert.ok(
    matching.length > 0,
    `Expected problem for field ${field}, got: ${JSON.stringify(result.problems)}`,
  );
  const problem = matching[0];
  assert.equal(
    problem.line,
    expectedLine,
    `Expected ${field} at line ${expectedLine}, got: ${JSON.stringify(problem)}`,
  );
  assert.equal(typeof problem.message, "string");
  assert.ok(problem.message.length > 0);
  assert.equal(typeof problem.fix, "string");
  assert.ok(problem.fix.length > 0);
  if (fixPattern) {
    assert.match(problem.fix, fixPattern);
  }
  return problem;
}

test("accepts distinct format_version, belt version, scoped npm and OCI versions intact in local and portable modes", () => {
  const belt = makeMixedBelt();
  const yamlText = toYaml(belt);
  const jsonText = JSON.stringify(belt, null, 2);
  const crlfYaml = yamlText.replaceAll("\n", "\r\n");

  for (const mode of ["local", "portable"]) {
    for (const text of [yamlText, jsonText, crlfYaml]) {
      const result = readBelt(text, mode);
      assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
      assert.strictEqual(result.belt.format_version, 1);
      assert.strictEqual(result.belt.version, "2.3.4");
      assert.strictEqual(
        result.belt.items[1].package,
        "npm:@example-org/site-tools@0.4.2-rc.1+build.01",
      );
      assert.strictEqual(
        result.belt.items[2].package,
        "oci:ghcr.io/example-org/site-tools@3.1.0-alpha.0",
      );
      assert.deepEqual(result.belt, belt);
    }
  }
});

test("keeps local and portable origin rules unchanged while validating versions in both modes", () => {
  const localOnly = makeMixedBelt();
  localOnly.items.push({
    kind: "tool",
    server: "local-helper",
    tools: [{ name: "ping", fingerprint: fpC }],
  });
  const text = toYaml(localOnly);

  const localResult = readBelt(text, "local");
  assert.equal(localResult.ok, true);
  assert.strictEqual(localResult.belt.items[3].server, "local-helper");
  assert.equal("package" in localResult.belt.items[3], false);

  const portableResult = readBelt(text, "portable");
  assertRejected(
    portableResult,
    "items[3]",
    lineOf(text, "  - kind: tool", 3),
    /origin/i,
  );
});

test("accepts prerelease, build metadata, alphanumeric leading zeroes and exact schema length limits intact", () => {
  assert.equal(beltVersionMax, 64);
  assert.equal(packageMax, 256);

  const maxBeltVersion = `1.0.0-${"a".repeat(beltVersionMax - 6)}`;
  assert.equal(maxBeltVersion.length, beltVersionMax);

  const npmPrefix = "npm:@example-org/site-tools@1.2.3-0a.01a+build.";
  const maxNpmPkg = `${npmPrefix}${"9".repeat(packageMax - npmPrefix.length)}`;
  assert.equal(maxNpmPkg.length, packageMax);

  const ociTagPrefix = "1.2.3-0a.01a.";
  const maxOciTag = `${ociTagPrefix}${"x".repeat(ociTagMax - ociTagPrefix.length)}`;
  assert.equal(maxOciTag.length, ociTagMax);
  const maxOciTagPkg = `oci:ghcr.io/example-org/site-tools@${maxOciTag}`;
  assert.ok(maxOciTagPkg.length <= packageMax);

  const ociLongNamePrefix = "oci:ghcr.io/example-org/";
  const ociLongSuffix = "@1.2.3-alpha.1";
  const maxOciTotalPkg = `${ociLongNamePrefix}${"s".repeat(
    packageMax - ociLongNamePrefix.length - ociLongSuffix.length,
  )}${ociLongSuffix}`;
  assert.equal(maxOciTotalPkg.length, packageMax);

  const belt = {
    format_version: 1,
    name: "boundary-versions",
    version: maxBeltVersion,
    items: [
      {
        kind: "tool",
        server: "npm-max",
        package: maxNpmPkg,
        tools: [{ name: "run_npm", fingerprint: fpA }],
      },
      {
        kind: "tool",
        server: "oci-tag-max",
        package: maxOciTagPkg,
        tools: [{ name: "run_oci_tag", fingerprint: fpB }],
      },
      {
        kind: "tool",
        server: "oci-total-max",
        package: maxOciTotalPkg,
        tools: [{ name: "run_oci_total", fingerprint: fpC }],
      },
    ],
  };

  for (const mode of ["local", "portable"]) {
    const result = readBelt(JSON.stringify(belt), mode);
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
    assert.strictEqual(result.belt.version, maxBeltVersion);
    assert.strictEqual(result.belt.items[0].package, maxNpmPkg);
    assert.strictEqual(result.belt.items[1].package, maxOciTagPkg);
    assert.strictEqual(result.belt.items[2].package, maxOciTotalPkg);
  }
});

test("accepts belt version build metadata and prerelease variations including unquoted YAML SemVer", () => {
  const versions = [
    "0.0.0",
    "1.0.0-0",
    "1.0.0-alpha.01a",
    "1.0.0+001",
    "1.0.0-beta.2+sha.00123",
  ];
  for (const version of versions) {
    const belt = makeMixedBelt({ version });
    const yaml = toYaml(belt);
    const result = readBelt(yaml, "portable");
    assert.equal(result.ok, true, `${version}: ${JSON.stringify(result)}`);
    assert.strictEqual(result.belt.version, version);
  }
  const unquoted = toYaml(makeMixedBelt({ version: "1.2.3" })).replace(
    'version: "1.2.3"',
    "version: 1.2.3",
  );
  const result = readBelt(unquoted, "portable");
  assert.equal(result.ok, true);
  assert.strictEqual(result.belt.version, "1.2.3");
});

test("rejects invalid format_version with field, line, fix and no partial belt", () => {
  const cases = [
    { value: 2, fix: /\b1\b/ },
    { value: 0, fix: /\b1\b/ },
    { value: 1.5, fix: /\b1\b/ },
    { value: "1", fix: /\b1\b/ },
    { value: null, fix: /\b1\b/ },
  ];
  for (const { value, fix } of cases) {
    const belt = makeMixedBelt({ format_version: value });
    const jsonText = JSON.stringify(belt, null, 2);
    const yamlText = toYaml(belt);
    for (const mode of ["local", "portable"]) {
      assertRejected(
        readBelt(jsonText, mode),
        "format_version",
        lineOf(jsonText, '"format_version"'),
        fix,
      );
      assertRejected(
        readBelt(yamlText, mode),
        "format_version",
        lineOf(yamlText, "format_version:"),
        fix,
      );
    }
  }
});

test("rejects invalid belt SemVer including leading zeroes, empty segments and over-limit length", () => {
  const overMaxBeltVersion = `1.0.0-${"b".repeat(beltVersionMax - 5)}`;
  assert.equal(overMaxBeltVersion.length, beltVersionMax + 1);

  const cases = [
    { value: "01.0.0", fix: /SemVer/i },
    { value: "1.02.0", fix: /SemVer/i },
    { value: "1.0.03", fix: /SemVer/i },
    { value: "1.0.0-01", fix: /SemVer/i },
    { value: "1.0.0-alpha.01", fix: /SemVer/i },
    { value: "1.0.0-", fix: /SemVer/i },
    { value: "1.0.0+", fix: /SemVer/i },
    { value: "v1.0.0", fix: /SemVer/i },
    { value: "^1.0.0", fix: /SemVer/i },
    { value: "1.0", fix: /SemVer/i },
    {
      value: overMaxBeltVersion,
      fix: new RegExp(`0 to ${beltVersionMax} Unicode code points`, "i"),
    },
  ];

  for (const { value, fix } of cases) {
    const belt = makeMixedBelt({ version: value });
    const text = toYaml(belt);
    for (const mode of ["local", "portable"]) {
      const problem = assertRejected(
        readBelt(text, mode),
        "version",
        lineOf(text, `version: ${JSON.stringify(value)}`),
        fix,
      );
      assert.equal(problem.fix.includes(value), false);
    }
  }

  const unquotedFloat = toYaml(makeMixedBelt()).replace(
    'version: "2.3.4"',
    "version: 2.3",
  );
  assertRejected(
    readBelt(unquotedFloat, "local"),
    "version",
    lineOf(unquotedFloat, "version: 2.3"),
    /quote/i,
  );
});

test("rejects invalid package versions on a later server after valid items with exact line and no partial belt", () => {
  const npmPrefix = "npm:@example-org/site-tools@1.2.3-rc.";
  const overMaxNpmPkg = `${npmPrefix}${"1".repeat(packageMax + 1 - npmPrefix.length)}`;
  assert.equal(overMaxNpmPkg.length, packageMax + 1);

  const ociTagOver = `1.2.3-${"z".repeat(ociTagMax - 5)}`;
  assert.equal(ociTagOver.length, ociTagMax + 1);
  const overOciTagPkg = `oci:ghcr.io/example-org/site-tools@${ociTagOver}`;
  assert.ok(overOciTagPkg.length <= packageMax);

  const ociTotalPrefix = "oci:ghcr.io/example-org/";
  const ociTotalSuffix = "@1.2.3";
  const overOciTotalPkg = `${ociTotalPrefix}${"r".repeat(
    packageMax + 1 - ociTotalPrefix.length - ociTotalSuffix.length,
  )}${ociTotalSuffix}`;
  assert.equal(overOciTotalPkg.length, packageMax + 1);

  const badPackages = [
    "npm:@example-org/site-tools@latest",
    "npm:@example-org/site-tools@^1.2.3",
    "npm:@example-org/site-tools@01.2.3",
    "npm:@example-org/site-tools@1.02.3",
    "npm:@example-org/site-tools@1.2.03",
    "npm:@example-org/site-tools@1.2.3-01",
    "npm:@example-org/site-tools@1.2.3-rc.01",
    overMaxNpmPkg,
    "oci:ghcr.io/example-org/site-tools@latest",
    "oci:ghcr.io/example-org/site-tools@1.2.3+build.1",
    "oci:ghcr.io/example-org/site-tools@01.2.3",
    "oci:ghcr.io/example-org/site-tools@1.2.3-01",
    overOciTagPkg,
    overOciTotalPkg,
  ];

  for (const pkg of badPackages) {
    const belt = makeMixedBelt();
    belt.items.push({
      kind: "tool",
      server: "later-server",
      package: pkg,
      tools: [{ name: "later_tool", fingerprint: fpC }],
    });
    const text = toYaml(belt);
    const expectedLine = lineOf(text, "package:", 3);
    const expectedFix =
      pkg.length > packageMax
        ? new RegExp(`0 to ${packageMax} Unicode code points`, "i")
        : /belt format/i;

    for (const mode of ["local", "portable"]) {
      const result = readBelt(text, mode);
      const problem = assertRejected(
        result,
        "items[3].package",
        expectedLine,
        expectedFix,
      );
      assert.equal(
        result.problems.some(
          (p) =>
            p.field.startsWith("items[0]") ||
            p.field.startsWith("items[1]") ||
            p.field.startsWith("items[2]"),
        ),
        false,
        `Unexpected error on earlier valid item for ${pkg}: ${JSON.stringify(result.problems)}`,
      );
      assert.equal(problem.fix.includes(pkg), false);
    }
  }
});
