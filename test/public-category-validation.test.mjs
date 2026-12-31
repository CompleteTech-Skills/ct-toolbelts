import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import {
  checkPublicBelt,
  checkPublicBeltForSubmission,
} from "../packages/core/src/public-belt-file.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function makeToolBelt({
  name = "example",
  license = "CC-BY-4.0",
  category,
  includeOrigin = true,
} = {}) {
  const lines = ["format_version: 1", `name: ${name}`, 'version: "1.0.0"'];
  if (license !== null) lines.push(`license: ${license}`);
  if (category !== undefined) lines.push(`category: ${category}`);
  lines.push(
    "items:",
    "  - kind: tool",
    "    server: example",
    ...(includeOrigin ? ["    url: https://example.org/mcp"] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  );
  return lines.join("\n");
}

function makeMixedBelt(category) {
  const lines = [
    "format_version: 1",
    "name: mixed-belt",
    'version: "1.0.0"',
    "description: Skill and tool server in one public belt.",
    "license: CC-BY-4.0",
  ];
  if (category !== undefined) lines.push(`category: ${category}`);
  lines.push(
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example-org/site-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  );
  return lines.join("\n");
}

test("accepts omitted category and every supported category including other", () => {
  const omitted = checkPublicBeltForSubmission("example.yaml", makeToolBelt());
  assert.equal(omitted.ok, true);
  if (omitted.ok) assert.equal(omitted.belt.category, undefined);

  assert.ok(CATEGORIES.includes("other"));
  for (const category of CATEGORIES) {
    const result = checkPublicBeltForSubmission(
      "example.yaml",
      makeToolBelt({ category }),
    );
    assert.equal(result.ok, true, `expected ${category} to be accepted`);
    if (result.ok) assert.equal(result.belt.category, category);
  }
});

test("accepts a valid mixed belt with omitted, explicit other, and supported category", () => {
  for (const category of [undefined, "other", "testing-and-quality"]) {
    const result = checkPublicBeltForSubmission(
      "mixed-belt.yaml",
      makeMixedBelt(category),
    );
    assert.equal(result.ok, true, `expected ${String(category)} to pass`);
    if (result.ok) assert.equal(result.belt.category, category);
  }
});

test("refuses unrecognized categories including spelling, case, and whitespace mismatches", () => {
  const invalid = [
    "web-development",
    "software_development",
    "Software-Development",
    "TESTING-AND-QUALITY",
    "software-dev",
    "others",
    '" security"',
    '"security "',
    "security-and-privacy",
    "unknown",
    "toString",
    "constructor",
  ];

  for (const category of invalid) {
    const result = checkPublicBeltForSubmission(
      "example.yaml",
      makeToolBelt({ category }),
    );
    assert.equal(result.ok, false, `expected ${category} to be refused`);
    if (!result.ok) {
      assert.equal(result.problems.length, 1);
      const [problem] = result.problems;
      assert.equal(problem.field, "category");
      assert.equal(problem.line, 5);
      assert.ok(problem.message.length > 0);
      for (const supported of CATEGORIES) {
        assert.ok(
          problem.fix.includes(supported),
          `fix should mention ${supported}: ${problem.fix}`,
        );
      }
    }
  }
});

test("refuses an unrecognized category on a mixed belt", () => {
  const result = checkPublicBeltForSubmission(
    "mixed-belt.yaml",
    makeMixedBelt("web-development"),
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.problems.map((problem) => problem.field),
      ["category"],
    );
  }
});

test("preserves simultaneous license, name, and category errors", () => {
  const badCategoryAndLicense = checkPublicBeltForSubmission(
    "example.yaml",
    makeToolBelt({ license: "MIT", category: "web-development" }),
  );
  assert.equal(badCategoryAndLicense.ok, false);
  if (!badCategoryAndLicense.ok) {
    assert.deepEqual(
      badCategoryAndLicense.problems.map((problem) => problem.field),
      ["license", "category"],
    );
  }

  const badCategoryAndName = checkPublicBeltForSubmission(
    "different.yaml",
    makeToolBelt({ category: "web-development" }),
  );
  assert.equal(badCategoryAndName.ok, false);
  if (!badCategoryAndName.ok) {
    assert.deepEqual(
      badCategoryAndName.problems.map((problem) => problem.field),
      ["name", "category"],
    );
  }

  const allThreeBad = checkPublicBeltForSubmission(
    "different.yaml",
    makeToolBelt({ license: null, category: "Security" }),
  );
  assert.equal(allThreeBad.ok, false);
  if (!allThreeBad.ok) {
    assert.deepEqual(
      allThreeBad.problems.map((problem) => problem.field),
      ["license", "name", "category"],
    );
    assert.deepEqual(
      allThreeBad.problems.map((problem) => problem.line),
      [1, 2, 4],
    );
    assert.ok(allThreeBad.problems.every((problem) => problem.fix.length > 0));
  }
});

test("returns portable reader problems unchanged for already invalid portable input", () => {
  const missingOrigin = makeToolBelt({
    category: "web-development",
    includeOrigin: false,
  });
  const portableResult = readBelt(missingOrigin, "portable");
  assert.equal(portableResult.ok, false);
  const publicResult = checkPublicBelt("example.yaml", missingOrigin);
  assert.deepEqual(publicResult, portableResult);

  for (const category of ['""', "123", "a".repeat(65)]) {
    const invalidShape = makeToolBelt({ category });
    const readerResult = readBelt(invalidShape, "portable");
    assert.equal(readerResult.ok, false, `expected ${category} to fail reader`);
    assert.deepEqual(
      checkPublicBelt("example.yaml", invalidShape),
      readerResult,
    );
  }
});

test("leaves local and portable belt parsing accepting non-vocabulary category strings", () => {
  const text = makeToolBelt({ category: "web-development" });
  const publicBelt = checkPublicBelt("example.yaml", text);
  assert.equal(publicBelt.ok, true);
  for (const mode of ["local", "portable"]) {
    const result = readBelt(text, mode);
    assert.equal(result.ok, true, `expected ${mode} mode to accept string`);
    if (result.ok) assert.equal(result.belt.category, "web-development");
  }
});

test("handles JSON input and CRLF line endings through checkPublicBelt", () => {
  const jsonText = JSON.stringify({
    format_version: 1,
    name: "example",
    version: "1.0.0",
    license: "CC-BY-4.0",
    category: "web-development",
    items: [
      {
        kind: "tool",
        server: "example",
        url: "https://example.org/mcp",
        tools: [{ name: "inspect", fingerprint: FINGERPRINT }],
      },
    ],
  });
  const jsonResult = checkPublicBeltForSubmission("example.yaml", jsonText);
  assert.equal(jsonResult.ok, false);
  if (!jsonResult.ok) {
    assert.deepEqual(
      jsonResult.problems.map((problem) => problem.field),
      ["category"],
    );
  }

  const crlfValid = makeToolBelt({ category: "security" }).replace(
    /\n/g,
    "\r\n",
  );
  assert.equal(
    checkPublicBeltForSubmission("example.yaml", crlfValid).ok,
    true,
  );

  const crlfInvalid = makeToolBelt({ category: "Security" }).replace(
    /\n/g,
    "\r\n",
  );
  const crlfResult = checkPublicBeltForSubmission("example.yaml", crlfInvalid);
  assert.equal(crlfResult.ok, false);
  if (!crlfResult.ok) {
    assert.deepEqual(
      crlfResult.problems.map((problem) => problem.field),
      ["category"],
    );
  }
});
