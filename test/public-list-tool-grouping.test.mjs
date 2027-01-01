import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

function beltText(name, items) {
  return JSON.stringify({
    format_version: 1,
    name,
    version: "1.0.0",
    license: "CC-BY-4.0",
    items,
  });
}

function toolItem(server, address, tools) {
  return { kind: "tool", server, ...address, tools };
}

function toolPairs(item) {
  return item.tools.map(({ name, fingerprint: value }) => [name, value]);
}

test("public list keeps same named tools grouped with each server and address", () => {
  const inputs = [
    toolItem("package-tools", { package: "npm:@example/package-tools@1.2.3" }, [
      { name: "lookup", fingerprint: fingerprint("a") },
      { name: "inspect", fingerprint: fingerprint("b") },
    ]),
    toolItem("remote-tools", { url: "https://example.test/mcp" }, [
      { name: "lookup", fingerprint: fingerprint("c") },
      { name: "inspect", fingerprint: fingerprint("d") },
    ]),
    toolItem(
      "second-package-tools",
      { package: "npm:@example/second-package-tools@2.0.0" },
      [
        { name: "lookup", fingerprint: fingerprint("e") },
        { name: "summarize", fingerprint: fingerprint("f") },
      ],
    ),
  ];
  const expected = inputs.map((item) => ({
    server: item.server,
    address: item.package ? { package: item.package } : { url: item.url },
    tools: toolPairs(item),
  }));

  const built = buildBeltList([
    { name: "grouped.yaml", text: beltText("grouped", inputs) },
  ]);
  assert.equal(built.ok, true);

  const list = JSON.parse(built.text);
  assert.equal(list.belts.length, 1);
  const parsed = readBelt(JSON.stringify(list.belts[0].belt), "portable");
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.belt.items.map((item) => ({
      server: item.server,
      address: item.package ? { package: item.package } : { url: item.url },
      tools: toolPairs(item),
    })),
    expected,
  );
});

test("public list build rejects duplicate tool names within one server", () => {
  const duplicateServer = toolItem(
    "duplicate-tools",
    { package: "npm:@example/duplicate-tools@1.2.3" },
    [
      { name: "lookup", fingerprint: fingerprint("a") },
      { name: "lookup", fingerprint: fingerprint("b") },
    ],
  );

  const built = buildBeltList([
    { name: "duplicate.yaml", text: beltText("duplicate", [duplicateServer]) },
  ]);

  assert.equal(built.ok, false);
  assert.ok(
    built.problems.some((problem) => problem.file === "belts/duplicate.yaml"),
  );
});
