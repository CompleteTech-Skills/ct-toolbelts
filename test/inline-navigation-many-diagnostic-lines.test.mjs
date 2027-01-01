import assert from "node:assert/strict";
import test from "node:test";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { createBeltInlineErrorNavigation } from "../packages/core/src/belt-inline-error-navigation.ts";

function manyErrors() {
  const lines = [
    "format_version: 1",
    "name: many-lines",
    "version: 1.0.0",
    "tasks: [1, 1]",
    "items:",
  ];
  // Each pair has a missing fingerprint and two errors on the second name.
  const pairs = Array.from(
    { length: 25 },
    (_, i) =>
      `      {name: "bad name ${i}"}, {name: "bad name ${i}", fingerprint: short},`,
  );
  for (let i = 0; i < 40; i++) {
    lines.push(
      "  - kind: tool",
      `    server: server-${i}`,
      `    package: npm:server-${i}@1.0.0`,
      "    tools: [",
      ...pairs,
      "    ]",
    );
  }
  return lines.join("\n");
}

function expectedState(text) {
  assert.ok(Buffer.byteLength(text) < 256 * 1024);
  const result = readBeltWithDiagnosticColumns(text, "portable");
  assert.equal(result.ok, false);
  // A stable sort of the whole list leaves ties in reader order.
  const problems = result.problems
    .toSorted(
      (a, b) =>
        a.line - b.line ||
        (a.column ?? Number.MAX_SAFE_INTEGER) -
          (b.column ?? Number.MAX_SAFE_INTEGER),
    )
    .map((problem) => ({
      ...problem,
      position:
        problem.column === undefined
          ? { kind: "unresolved" }
          : { kind: "column", column: problem.column },
    }));
  return {
    ok: false,
    current: problems[0],
    problems,
    index: 1,
    total: problems.length,
  };
}

test("inline navigation preserves every location and fix across many lines and edits", () => {
  const text = manyErrors();
  const before = expectedState(text);
  assert.equal(new Set(before.problems.map((p) => p.line)).size, 1001);
  assert.equal(before.total, 5003);
  const nav = createBeltInlineErrorNavigation(text, "portable");
  const initial = nav.state();
  assert.deepEqual(initial, before);

  const snapshot = nav.state();
  snapshot.current.position.column = 0;
  assert.deepEqual(snapshot.problems[0], before.current);
  snapshot.problems[0].fix = "";
  snapshot.problems[0].position.column = 0;
  snapshot.problems.pop();
  assert.deepEqual(nav.state(), before);

  // Cross the tasks list, both stops on the duplicate name and the missing field.
  for (let i = 1; i <= 8; i++) {
    const next = nav.next();
    assert.equal(next.index, i + 1);
    assert.equal(next.total, before.total);
    assert.deepEqual(next.current, before.problems[i]);
  }

  const edited = text
    .replace("tasks: [1, 1]", "tasks: [check]\ndescription: Check tools")
    .replace('}, {name: "bad name 0"', '},\n      {name: "bad name 0"');
  const after = expectedState(edited);
  assert.equal(after.total, 5000);
  assert.deepEqual(nav.update(edited), after);
  assert.deepEqual(nav.next().current, after.problems[1]);
  assert.deepEqual(initial, before);

  const valid = [
    "format_version: 1",
    "name: many-lines",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: server-0",
    "    package: npm:server-0@1.0.0",
    `    tools: [{name: check, fingerprint: "sha256:${"a".repeat(64)}"}]`,
  ].join("\n");
  const read = readBeltWithDiagnosticColumns(valid, "portable");
  assert.equal(read.ok, true);
  const clean = { ...read, current: null, problems: [], index: 0, total: 0 };
  const final = nav.update(valid);
  assert.deepEqual(final, clean);
  final.belt.items[0].tools[0].name = "changed";
  assert.deepEqual(nav.next(), clean);
});
