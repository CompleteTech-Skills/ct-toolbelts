import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;

function problemsFor(text) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  return result.problems;
}

test("gives a targeted correction for each constrained belt string format", () => {
  const value = {
    format_version: 1,
    name: "sample",
    version: "1.0",
    description: "description",
    items: [
      {
        kind: "skill",
        name: "skill",
        repo: "https://github.com/example/repo",
        path: "../outside",
        commit: "bad-commit-value",
      },
      {
        kind: "tool",
        server: "tools",
        tools: [{ name: "lookup", fingerprint: "sha256:BAD" }],
      },
    ],
  };
  const problems = problemsFor(JSON.stringify(value));
  const byField = new Map(problems.map((problem) => [problem.field, problem]));

  assert.match(byField.get("version").fix, /SemVer/i);
  assert.match(
    byField.get("items[0].commit").fix,
    /40 or 64 lowercase hexadecimal/i,
  );
  assert.match(
    byField.get("items[0].repo").fix,
    /github\.com\/owner\/repository/i,
  );
  assert.match(byField.get("items[0].path").fix, /relative skill folder/i);
  assert.match(
    byField.get("items[1].tools[0].fingerprint").fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  for (const problem of problems) {
    assert.equal(
      problem.fix.includes("https://github.com/example/repo"),
      false,
    );
    assert.equal(problem.fix.includes("bad-commit-value"), false);
    assert.equal(problem.fix.includes("../outside"), false);
  }
});

test("reports length bounds and keeps equivalent JSON and YAML field locations", () => {
  const yaml = [
    "format_version: 1",
    "name: sample",
    'version: "1.0.0"',
    `description: ${"x".repeat(501)}`,
    "items:",
    "  - kind: tool",
    "    server: tools",
    "    tools:",
    "      - name: lookup",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
  const jsonObject = {
    format_version: 1,
    name: "sample",
    version: "1.0.0",
    description: "x".repeat(501),
    items: [
      {
        kind: "tool",
        server: "tools",
        tools: [{ name: "lookup", fingerprint }],
      },
    ],
  };
  const json = JSON.stringify(jsonObject, null, 2);
  const yamlProblems = problemsFor(yaml);
  const jsonProblems = problemsFor(json);
  const yamlDescription = yamlProblems.find(
    (problem) => problem.field === "description",
  );
  const jsonDescription = jsonProblems.find(
    (problem) => problem.field === "description",
  );
  assert.equal(yamlDescription.line, 4);
  assert.equal(jsonDescription.line, 5);
  assert.match(yamlDescription.fix, /1 to 500 Unicode code points/i);
  assert.match(jsonDescription.fix, /1 to 500 Unicode code points/i);
  assert.deepEqual(
    yamlProblems.map(({ field }) => field),
    jsonProblems.map(({ field }) => field),
  );
  assert.equal(
    yamlProblems.some(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ),
    false,
  );
});

test("counts Unicode code points at the inclusive schema length boundary", () => {
  const description = "😀".repeat(500);
  const valid = {
    format_version: 1,
    name: "sample",
    version: "1.0.0",
    description,
    items: [
      {
        kind: "skill",
        name: "skill",
        repo: "github.com/example/repo",
        path: ".",
        commit,
      },
    ],
  };
  assert.equal(readBelt(JSON.stringify(valid), "local").ok, true);
  const tooLong = { ...valid, description: `${description}😀` };
  const issue = problemsFor(JSON.stringify(tooLong)).find(
    (problem) => problem.field === "description",
  );
  assert.match(issue.fix, /1 to 500 Unicode code points/i);
  assert.equal(issue.fix.includes(tooLong.description), false);

  const tooShort = { ...valid, description: "" };
  const shortIssue = problemsFor(JSON.stringify(tooShort)).find(
    (problem) => problem.field === "description",
  );
  assert.match(shortIssue.fix, /1 to 500 Unicode code points/i);
});
