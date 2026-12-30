import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(index) {
  return [
    `  - kind: skill`,
    `    name: skill-${index}`,
    `    repo: github.com/example/skills-${index}`,
    `    path: skill-${index}`,
    `    commit: "${commit}"`,
  ].join("\n");
}

function tool(index) {
  return [
    `      - name: tool-${index}`,
    `        fingerprint: ${fingerprint}`,
  ].join("\n");
}

function belt(body) {
  return [
    "format_version: 1",
    "name: diagnostics",
    'version: "1.0.0"',
    body,
    "",
  ].join("\n");
}

function lineOf(text, field) {
  return text.split("\n").findIndex((line) => line.startsWith(`${field}:`)) + 1;
}

function expectCollectionProblem(text, field, line, maximum) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(result.belt, undefined);
  const problem = result.problems.find((entry) => entry.field === field);
  assert.ok(problem, `expected a diagnostic for ${field}`);
  assert.equal(problem.line, line);
  assert.match(problem.message, /list length/i);
  assert.match(problem.fix, new RegExp(`${maximum} entries`, "i"));
  return result;
}

test("reports the tasks limit on its field line between valid siblings", () => {
  const atLimit = belt(
    `description: before\ntasks:\n${Array.from({ length: 20 }, (_, i) => `  - task-${i}`).join("\n")}\nlicense: after\nitems:\n${skill(0)}`,
  );
  assert.equal(readBelt(atLimit, "local").ok, true);

  const overLimit = belt(
    `description: before\ntasks:\n${Array.from({ length: 21 }, (_, i) => `  - task-${i}`).join("\n")}\nlicense: after\nitems:\n${skill(0)}`,
  );
  expectCollectionProblem(overLimit, "tasks", lineOf(overLimit, "tasks"), 20);
});

test("reports the found_on limit without duplicate masking", () => {
  const foundOn = (count) =>
    `    found_on:\n${Array.from({ length: count }, (_, i) => `      - source-${i}`).join("\n")}`;
  const withFoundOn = (count) =>
    belt(
      `description: before\nitems:\n  - kind: skill\n    name: discovered\n    repo: github.com/example/discovered\n    path: discovered\n    commit: "${commit}"\n${foundOn(count)}\nlicense: after`,
    );

  assert.equal(readBelt(withFoundOn(5), "local").ok, true);
  const text = withFoundOn(6);
  const line =
    text.split("\n").findIndex((entry) => entry.trim() === "found_on:") + 1;
  expectCollectionProblem(text, "items[0].found_on", line, 5);
});

test("reports a tool server's tools limit at the tools field line", () => {
  const server = (count) =>
    [
      "description: before",
      "items:",
      "  - kind: tool",
      "    server: diagnostics-server",
      "    tools:",
      ...Array.from({ length: count }, (_, i) => tool(i)),
    ].join("\n");
  const base = (count) => belt(`${server(count)}\n${skill(0)}\nlicense: after`);

  assert.equal(readBelt(base(50), "local").ok, true);
  const text = base(51);
  expectCollectionProblem(
    text,
    "items[0].tools",
    text.split("\n").findIndex((entry) => entry.trim() === "tools:") + 1,
    50,
  );
});

test("accepts 50 top-level items and diagnoses the 51st at items", () => {
  const items = (count) =>
    `description: before\nitems:\n${Array.from({ length: count }, (_, i) => skill(i)).join("\n")}\nlicense: after`;

  assert.equal(readBelt(belt(items(50)), "local").ok, true);
  const text = belt(items(51));
  expectCollectionProblem(text, "items", lineOf(text, "items"), 50);
});

test("reports both oversized nested collections and returns no partial belt", () => {
  const text = belt(
    [
      "description: before",
      "tasks:",
      ...Array.from({ length: 21 }, (_, i) => `  - task-${i}`),
      "items:",
      "  - kind: skill",
      "    name: nested-overflow",
      "    repo: github.com/example/nested-overflow",
      "    path: nested-overflow",
      `    commit: "${commit}"`,
      "    found_on:",
      ...Array.from({ length: 6 }, (_, i) => `      - source-${i}`),
      "license: after",
    ].join("\n"),
  );

  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(result.belt, undefined);
  const tasks = result.problems.find((problem) => problem.field === "tasks");
  const foundOn = result.problems.find(
    (problem) => problem.field === "items[0].found_on",
  );
  assert.ok(tasks);
  assert.equal(tasks.line, lineOf(text, "tasks"));
  assert.match(tasks.fix, /20 entries/i);
  assert.ok(foundOn);
  assert.equal(
    foundOn.line,
    text.split("\n").findIndex((entry) => entry.trim() === "found_on:") + 1,
  );
  assert.match(foundOn.fix, /5 entries/i);
});
