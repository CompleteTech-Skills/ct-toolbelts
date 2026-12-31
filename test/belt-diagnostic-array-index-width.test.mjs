import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const ids = Array.from({ length: 12 }, (_, index) => `server-${index}`);
const toolNames = Array.from({ length: 12 }, (_, index) => `tool-${index}`);

function beltFor(itemIds = ids, repaired = new Set()) {
  return {
    format_version: 1,
    name: "array-index-width",
    version: "1.0.0",
    items: itemIds.map((id) => ({
      kind: "tool",
      server: id,
      package: "npm:example-tools@1.0.0",
      tools: toolNames.map((name) => ({
        name:
          id === "server-9" && name === "tool-10" && !repaired.has("name")
            ? "bad name"
            : name,
        fingerprint:
          id === "server-10" &&
          name === "tool-9" &&
          !repaired.has("fingerprint")
            ? "short"
            : fingerprint,
      })),
    })),
  };
}

function blockYaml(belt) {
  const lines = [
    "format_version: 1",
    "name: array-index-width",
    "version: 1.0.0",
    "items:",
  ];
  const fieldLines = new Map();
  for (const item of belt.items) {
    lines.push("  - kind: tool");
    lines.push(`    server: ${item.server}`);
    lines.push(`    package: ${item.package}`);
    lines.push("    tools:");
    item.tools.forEach((tool, index) => {
      lines.push(`      - name: ${JSON.stringify(tool.name)}`);
      fieldLines.set(
        `items[${belt.items.indexOf(item)}].tools[${index}].name`,
        lines.length,
      );
      lines.push(`        fingerprint: ${JSON.stringify(tool.fingerprint)}`);
      fieldLines.set(
        `items[${belt.items.indexOf(item)}].tools[${index}].fingerprint`,
        lines.length,
      );
    });
  }
  return { text: `${lines.join("\n")}\n`, fieldLines };
}

function representations(belt) {
  const block = blockYaml(belt);
  const json = JSON.stringify(belt);
  const flow = `format_version: 1\nname: array-index-width\nversion: 1.0.0\nitems: [${belt.items
    .map(
      (item) =>
        `{kind: tool, server: ${item.server}, package: ${item.package}, tools: [${item.tools
          .map(
            (tool) =>
              `{name: ${JSON.stringify(tool.name)}, fingerprint: ${JSON.stringify(tool.fingerprint)}}`,
          )
          .join(", ")}]}`,
    )
    .join(", ")}]\n`;
  return [
    { name: "block YAML", text: block.text, fieldLines: block.fieldLines },
    { name: "compact JSON", text: json, fieldLines: new Map() },
    { name: "flow YAML", text: flow, fieldLines: new Map() },
  ];
}

function expectedFields(itemIds, repaired = new Set()) {
  const expected = [];
  const firstItem = itemIds.indexOf("server-9");
  if (firstItem !== -1 && !repaired.has("name"))
    expected.push(`items[${firstItem}].tools[10].name`);
  const secondItem = itemIds.indexOf("server-10");
  if (secondItem !== -1 && !repaired.has("fingerprint"))
    expected.push(`items[${secondItem}].tools[9].fingerprint`);
  return expected;
}

function assertRead(text, expected, fieldLines, label) {
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false, label);
  assert.equal(
    "belt" in result,
    false,
    `${label}: invalid belt must not be returned`,
  );
  assert.deepEqual(
    result.problems.map(({ field }) => field),
    expected,
    label,
  );
  for (const problem of result.problems) {
    assert.match(problem.message, /Text does not match/);
    assert.ok(problem.fix.length > 0);
    if (fieldLines.has(problem.field))
      assert.equal(problem.line, fieldLines.get(problem.field), problem.field);
  }
  for (const problem of result.problems) {
    if (problem.field.endsWith(".name"))
      assert.match(problem.fix, /Use text matching the documented belt format/);
    if (problem.field.endsWith(".fingerprint"))
      assert.match(
        problem.fix,
        /sha256: followed by exactly 64 lowercase hexadecimal characters/,
      );
  }
  return result;
}

test("readBelt locates nested array diagnostics across one and two digit indexes", async (t) => {
  const initial = beltFor();
  const expectedInitial = expectedFields(ids);
  for (const rep of representations(initial)) {
    await t.test(rep.name, () => {
      assertRead(rep.text, expectedInitial, rep.fieldLines, rep.name);
    });
  }

  const insertedIds = [...ids.slice(0, 4), "inserted-valid", ...ids.slice(4)];
  const inserted = beltFor(insertedIds);
  for (const rep of representations(inserted)) {
    await t.test(`${rep.name} after inserting an earlier valid row`, () => {
      assertRead(
        rep.text,
        expectedFields(insertedIds),
        rep.fieldLines,
        rep.name,
      );
    });
  }

  const removedIds = insertedIds.filter((id) => id !== "inserted-valid");
  const removed = beltFor(removedIds);
  for (const rep of representations(removed)) {
    await t.test(`${rep.name} after removing that row`, () => {
      assertRead(
        rep.text,
        expectedFields(removedIds),
        rep.fieldLines,
        rep.name,
      );
    });
  }

  const partiallyRepaired = beltFor(removedIds, new Set(["name"]));
  for (const rep of representations(partiallyRepaired)) {
    await t.test(`${rep.name} after repairing one problem`, () => {
      assertRead(
        rep.text,
        expectedFields(removedIds, new Set(["name"])),
        rep.fieldLines,
        rep.name,
      );
    });
  }
});
