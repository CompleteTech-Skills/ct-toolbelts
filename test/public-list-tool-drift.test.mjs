import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";

const fp = (letter) => `sha256:${letter.repeat(64)}`;

function belt(name, items, version = "1.0.0") {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version,
      license: "CC-BY-4.0",
      items,
    }),
  };
}

function server(name, address, tools) {
  return { kind: "tool", server: name, ...address, tools };
}

function list(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

test("compares tool definitions by belt, server, and tool name", () => {
  const oldShared = server("shared", { package: "npm:shared@1.0.0" }, [
    { name: "keep", fingerprint: fp("a") },
    { name: "edit", fingerprint: fp("b") },
    { name: "remove", fingerprint: fp("c") },
  ]);
  const newShared = server("shared", { package: "npm:shared@1.0.0" }, [
    { name: "add", fingerprint: fp("d") },
    { name: "edit", fingerprint: fp("e") },
    { name: "keep", fingerprint: fp("a") },
  ]);
  const oldLists = list([
    belt("alpha", [oldShared]),
    belt("bravo", [oldShared]),
    belt("charlie", [
      server("other", { url: "https://other.example.test/mcp" }, [
        { name: "edit", fingerprint: fp("f") },
      ]),
    ]),
  ]);
  const newLists = list([
    belt("alpha", [newShared]),
    belt("bravo", [newShared]),
    belt("charlie", [
      server("other", { url: "https://other.example.test/mcp" }, [
        { name: "edit", fingerprint: fp("f") },
      ]),
    ]),
  ]);

  assert.deepEqual(comparePublicListToolDrift(oldLists.list, newLists.list), {
    tools: [
      {
        belt: "belts/alpha.yaml",
        server: "shared",
        tool: "add",
        change: "added",
        newFingerprint: fp("d"),
      },
      {
        belt: "belts/alpha.yaml",
        server: "shared",
        tool: "edit",
        change: "changed",
        oldFingerprint: fp("b"),
        newFingerprint: fp("e"),
      },
      {
        belt: "belts/alpha.yaml",
        server: "shared",
        tool: "remove",
        change: "removed",
        oldFingerprint: fp("c"),
      },
      {
        belt: "belts/bravo.yaml",
        server: "shared",
        tool: "add",
        change: "added",
        newFingerprint: fp("d"),
      },
      {
        belt: "belts/bravo.yaml",
        server: "shared",
        tool: "edit",
        change: "changed",
        oldFingerprint: fp("b"),
        newFingerprint: fp("e"),
      },
      {
        belt: "belts/bravo.yaml",
        server: "shared",
        tool: "remove",
        change: "removed",
        oldFingerprint: fp("c"),
      },
    ],
    addresses: [],
  });
});

test("tool order, unchanged versions, and same names on distinct servers do not cross-match", () => {
  const first = server("first", { package: "npm:first@2.0.0" }, [
    { name: "shared_name", fingerprint: fp("a") },
    { name: "other", fingerprint: fp("b") },
  ]);
  const second = server("second", { package: "npm:second@2.0.0" }, [
    { name: "shared_name", fingerprint: fp("c") },
  ]);
  const oldList = list([belt("same", [first, second])]);
  const newList = list([
    belt(
      "same",
      [
        server("first", { package: "npm:first@2.0.0" }, [
          { name: "other", fingerprint: fp("b") },
          { name: "shared_name", fingerprint: fp("a") },
        ]),
        second,
      ],
      "1.0.0",
    ),
  ]);
  assert.deepEqual(comparePublicListToolDrift(oldList.list, newList.list), {
    tools: [],
    addresses: [],
  });
});

test("reports address drift separately when tool definitions stay unchanged", () => {
  const oldList = list([
    belt("same", [
      server("remote", { url: "https://old.example.test/mcp" }, [
        { name: "lookup", fingerprint: fp("a") },
      ]),
    ]),
  ]);
  const newList = list([
    belt("same", [
      server("remote", { url: "https://new.example.test/mcp" }, [
        { name: "lookup", fingerprint: fp("a") },
      ]),
    ]),
  ]);
  assert.deepEqual(comparePublicListToolDrift(oldList.list, newList.list), {
    tools: [],
    addresses: [
      {
        belt: "belts/same.yaml",
        server: "remote",
        oldAddress: "url:https://old.example.test/mcp",
        newAddress: "url:https://new.example.test/mcp",
      },
    ],
  });
});

test("format-only source changes remain outside definition drift; list currency stays authoritative", () => {
  const compact =
    '{"format_version":1,"name":"same","version":"1.0.0","license":"CC-BY-4.0","items":[{"kind":"tool","server":"remote","url":"https://same.example.test/mcp","tools":[{"name":"lookup","fingerprint":"' +
    fp("a") +
    '"}]}]}';
  const formatted = [
    "format_version: 1",
    "name: same",
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    "    server: remote",
    "    url: https://same.example.test/mcp",
    "    tools:",
    "      - name: lookup",
    `        fingerprint: ${fp("a")}`,
    "",
  ].join("\n");
  const oldList = list([{ name: "same.yaml", text: compact }]);
  const newList = list([{ name: "same.yaml", text: formatted }]);
  assert.deepEqual(comparePublicListToolDrift(oldList.list, newList.list), {
    tools: [],
    addresses: [],
  });
  assert.equal(isListCurrent(oldList.text, newList.text), false);
  assert.equal(isListCurrent(newList.text, newList.text), true);
});
