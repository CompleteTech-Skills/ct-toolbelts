import test from "node:test";
import assert from "node:assert/strict";
import {
  createBeltInlineErrorNavigation,
  orderBeltInlineErrorStops,
} from "../packages/core/src/belt-inline-error-navigation.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function assertStop(stop, field, column, fixMatch) {
  assert.equal(stop?.field, field);
  assert.equal(stop?.column, column);
  assert.match(stop?.fix ?? "", fixMatch);
}

function column(text, key, occurrence = 1) {
  let offset = -1;
  let from = 0;
  for (let i = 0; i < occurrence; i++) {
    offset = text.indexOf(key, from);
    assert.notEqual(offset, -1);
    from = offset + key.length;
  }
  return [...text.slice(0, offset)].length + 1;
}

test("steps through compact JSON errors on one line and reparses every correction", () => {
  const before =
    '{"format_version":1,"name":"json-errors","version":"1.0.0","description":"🧰","items":[{"kind":"tool","server":"s","package":"npm:@example-org/s@1.0.0","tools":[{"name":"bad name","fingerprint":"short"},{"name":"also bad","fingerprint":"bad"}]}]}';
  const nav = createBeltInlineErrorNavigation(before, "portable");
  assert.equal(nav.state().ok, false);
  assert.equal(Object.hasOwn(nav.state(), "belt"), false);
  assertStop(
    nav.state().current,
    "items[0].tools[0].name",
    column(before, '"name":', 2),
    /documented belt format/i,
  );

  let state = nav.next();
  assertStop(
    state.current,
    "items[0].tools[0].fingerprint",
    column(before, '"fingerprint":'),
    /sha256/i,
  );
  state = nav.next();
  assertStop(
    state.current,
    "items[0].tools[1].name",
    column(before, '"name":', 3),
    /documented belt format/i,
  );
  state = nav.next();
  assertStop(
    state.current,
    "items[0].tools[1].fingerprint",
    column(before, '"fingerprint":', 2),
    /sha256/i,
  );

  const afterOneFix = before.replace('"bad name"', '"good_name"');
  state = nav.update(afterOneFix);
  assert.equal(state.ok, false);
  assert.equal(Object.hasOwn(state, "belt"), false);
  assertStop(
    state.current,
    "items[0].tools[0].fingerprint",
    column(afterOneFix, '"fingerprint":'),
    /sha256/i,
  );
  assert.equal(state.problems.length, 3);

  const valid = afterOneFix
    .replace('"short"', `"${VALID_FINGERPRINT}"`)
    .replace('"also bad"', '"also_good"')
    .replace('"bad"', `"${VALID_FINGERPRINT}"`);
  state = nav.update(valid);
  assert.equal(state.ok, true);
  assert.deepEqual(state.problems, []);
  assert.equal(state.current, null);
  assert.equal(state.belt.items[0].tools.length, 2);
});

test("orders YAML flow problems by source location across repeated item fields and Unicode", () => {
  const line = `items: [{kind: tool, server: "s1", package: "npm:@example-org/s1@1.0.0", tools: [{name: "bad one", fingerprint: "short"}]}, {kind: tool, server: "s2", package: "npm:@example-org/s2@1.0.0", tools: [{name: "bad two", fingerprint: "also-bad"}]}]`;
  const text = [
    "format_version: 1",
    "name: yaml-errors",
    "version: 1.0.0",
    'tasks: ["🧰"]',
    line,
    "description: 3",
  ].join("\n");
  const nav = createBeltInlineErrorNavigation(text, "portable");
  const first = nav.state();
  assert.equal(first.current?.line, 5);
  assert.equal(first.current?.field, "items[0].tools[0].name");
  assert.equal(first.current?.column, column(line, "name:"));
  assert.match(first.current?.fix ?? "", /documented belt format/i);

  const stops = [first.current];
  for (let i = 0; i < 3; i++) stops.push(nav.next().current);
  assert.deepEqual(
    stops.map((stop) => stop?.field),
    [
      "items[0].tools[0].name",
      "items[0].tools[0].fingerprint",
      "items[1].tools[0].name",
      "items[1].tools[0].fingerprint",
    ],
  );
  nav.next();
  assert.equal(nav.state().current?.line, 6);
  assert.equal(nav.state().current?.field, "description");
});

test("keeps distinct diagnostics at a shared location and marks unknown columns unresolved", () => {
  const shared = {
    line: 1,
    column: 9,
    field: "name",
    message: "first",
    fix: "fix first",
  };
  const problems = orderBeltInlineErrorStops([
    { ...shared, message: "second", fix: "fix second" },
    { line: 1, field: "version", message: "unknown", fix: "fix unknown" },
    shared,
  ]);
  assert.equal(problems.length, 3);
  assert.deepEqual(
    problems.map((problem) => problem.message),
    ["second", "first", "unknown"],
  );
  assert.ok(
    problems.slice(0, 2).every((problem) => problem.position.kind === "column"),
  );
  assert.equal(problems[2].position.kind, "unresolved");
  assert.equal(problems[2].column, undefined);
});
