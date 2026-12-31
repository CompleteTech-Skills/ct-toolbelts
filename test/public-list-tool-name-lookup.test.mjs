import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { buildPublicListToolNameLookup } from "../packages/core/src/public-list-tool-name-lookup.ts";

const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

function beltText(name, version, items) {
  return JSON.stringify({
    format_version: 1,
    name,
    version,
    license: "CC-BY-4.0",
    items,
  });
}

function toolServer(server, tools) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools,
  };
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.text;
}

test("indexes validated public tools by exact server and name after JSON roundtrip", () => {
  const shared = fingerprint("a");
  const files = [
    {
      name: "alpha.yaml",
      text: beltText("alpha", "1.2.0", [
        toolServer("server-one", [
          { name: "lookup", fingerprint: shared },
          { name: "shared", fingerprint: shared },
        ]),
        toolServer("server-two", [
          { name: "lookup", fingerprint: fingerprint("b") },
        ]),
      ]),
    },
    {
      name: "beta.yaml",
      text: beltText("beta", "3.4.0", [
        toolServer("server-one", [
          { name: "lookup", fingerprint: fingerprint("c") },
        ]),
        toolServer("server-three", [{ name: "lookup", fingerprint: shared }]),
      ]),
    },
  ];
  const text = build(files);
  const lookup = buildPublicListToolNameLookup(
    JSON.stringify(JSON.parse(text)),
  );

  assert.deepEqual(lookup.lookup("server-one", "lookup"), [
    {
      beltFile: "belts/alpha.yaml",
      beltVersion: "1.2.0",
      server: "server-one",
      toolName: "lookup",
      fingerprint: shared,
    },
    {
      beltFile: "belts/beta.yaml",
      beltVersion: "3.4.0",
      server: "server-one",
      toolName: "lookup",
      fingerprint: fingerprint("c"),
    },
  ]);

  assert.deepEqual(lookup.lookupByName("lookup"), [
    {
      beltFile: "belts/alpha.yaml",
      beltVersion: "1.2.0",
      server: "server-one",
      toolName: "lookup",
      fingerprint: shared,
    },
    {
      beltFile: "belts/alpha.yaml",
      beltVersion: "1.2.0",
      server: "server-two",
      toolName: "lookup",
      fingerprint: fingerprint("b"),
    },
    {
      beltFile: "belts/beta.yaml",
      beltVersion: "3.4.0",
      server: "server-one",
      toolName: "lookup",
      fingerprint: fingerprint("c"),
    },
    {
      beltFile: "belts/beta.yaml",
      beltVersion: "3.4.0",
      server: "server-three",
      toolName: "lookup",
      fingerprint: shared,
    },
  ]);
  assert.deepEqual(lookup.lookup("Server-One", "lookup"), []);
});

test("removed belts and changed fingerprints are reflected; input order is stable", () => {
  const alpha = {
    name: "alpha.yaml",
    text: beltText("alpha", "1.0.0", [
      toolServer("tools", [{ name: "lookup", fingerprint: fingerprint("a") }]),
    ]),
  };
  const beta = {
    name: "beta.yaml",
    text: beltText("beta", "2.0.0", [
      toolServer("tools", [{ name: "lookup", fingerprint: fingerprint("b") }]),
    ]),
  };
  const initial = buildPublicListToolNameLookup(build([alpha, beta]));
  const reversed = buildPublicListToolNameLookup(build([beta, alpha]));
  assert.deepEqual(
    reversed.lookupByName("lookup"),
    initial.lookupByName("lookup"),
  );

  const updated = buildPublicListToolNameLookup(
    build([
      {
        ...alpha,
        text: beltText("alpha", "1.1.0", [
          toolServer("tools", [
            { name: "lookup", fingerprint: fingerprint("c") },
          ]),
        ]),
      },
    ]),
  );
  assert.deepEqual(updated.lookupByName("lookup"), [
    {
      beltFile: "belts/alpha.yaml",
      beltVersion: "1.1.0",
      server: "tools",
      toolName: "lookup",
      fingerprint: fingerprint("c"),
    },
  ]);
});

test("rejects invalid public lists using the public list validator", () => {
  assert.throws(() => buildPublicListToolNameLookup("not json"), /valid JSON/);
  const invalid = {
    list_version: 1,
    belts: [
      {
        file: "belts/bad.yaml",
        sha256: "0".repeat(64),
        belt: {
          format_version: 1,
          name: "bad",
          version: "1.0.0",
          items: [
            toolServer("tools", [
              { name: "lookup", fingerprint: "not-a-fingerprint" },
            ]),
          ],
        },
      },
    ],
  };
  assert.throws(
    () => buildPublicListToolNameLookup(JSON.stringify(invalid)),
    /invalid/,
  );
});
