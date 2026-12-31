import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function fixture(toolName = "invalid tool") {
  return [
    "# --- this is a leading comment, not a document start",
    "# ... marker text in another leading comment",
    "format_version: 1",
    "name: marker-diagnostic",
    'version: "1.0.0"',
    'description: "Quoted marker text: --- and ...; indented separators:\\n  ---\\n  ..."',
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example-org/sample-tools@1.0.0",
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "",
  ].join("\n");
}

test("marker text does not shift a real nested tool diagnostic", () => {
  const yaml = fixture();
  const result = readBeltWithDiagnosticByteLocations(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const problem = result.problems.find(
    (entry) => entry.field === "items[1].tools[0].name",
  );
  assert.ok(problem);
  assert.equal(problem.line, 17);
  assert.match(problem.message, /does not match/);
  assert.equal(problem.fix, "Use text matching the documented belt format.");

  if (problem.byteOffset !== undefined) {
    const expectedPrefix = yaml.slice(0, yaml.indexOf("name: invalid tool"));
    assert.equal(problem.byteOffset, Buffer.byteLength(expectedPrefix, "utf8"));
    assert.equal(
      Buffer.from(yaml, "utf8")
        .subarray(problem.byteOffset)
        .toString("utf8")
        .startsWith("name: invalid tool"),
      true,
    );
  }
});

test("a genuine second YAML document rejects the complete file", () => {
  const firstDocument = fixture();
  const separatorLine = firstDocument.split("\n").length;
  const yaml = `${firstDocument}---\nname: second-document\n`;
  const result = readBeltWithDiagnosticByteLocations(yaml, "portable");

  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.ok(
    result.problems.some(
      (problem) => problem.field === "$" && problem.line === separatorLine,
    ),
    JSON.stringify(result.problems),
  );
});

test("explicit YAML start and end markers reject the complete file", () => {
  const firstDocument = fixture("valid_tool");
  const markerCases = [
    { yaml: `---\n${firstDocument}`, line: 1 },
    {
      yaml: `${firstDocument}...\n`,
      line: firstDocument.split("\n").length,
    },
  ];

  for (const { yaml, line } of markerCases) {
    const result = readBeltWithDiagnosticByteLocations(yaml, "portable");
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "belt"), false);
    assert.ok(
      result.problems.some(
        (problem) => problem.field === "$" && problem.line === line,
      ),
      JSON.stringify(result.problems),
    );
  }
});

test("the corrected portable fixture passes local and portable validation", () => {
  const yaml = fixture("valid_tool");
  for (const mode of ["local", "portable"]) {
    const result = readBeltWithDiagnosticByteLocations(yaml, mode);
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
    assert.equal(Object.hasOwn(result, "problems"), false);
    assert.equal(result.belt.name, "marker-diagnostic");
  }
});
