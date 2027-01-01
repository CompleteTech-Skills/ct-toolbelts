import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { comparePublicListToolAddressReach } from "../packages/core/src/public-list-tool-address-reach.ts";

const FP =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function toolItem({ server, pkg, url, fingerprint = FP }) {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    pkg === undefined ? `    url: ${url}` : `    package: ${pkg}`,
    "    tools:",
    "      - name: lookup",
    `        fingerprint: ${fingerprint}`,
  ].join("\n");
}

function beltFile(name, items) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      "description: Address reach fixture.",
      "license: CC-BY-4.0",
      "items:",
      ...items,
      "",
    ].join("\n"),
  };
}

function built(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("groups belts by exact old origin and server name across address changes", () => {
  const oldPackage = "npm:@org/shared@1.0.0";
  const newPackage = "npm:@org/shared@2.0.0";
  const before = built([
    beltFile("move-a", [toolItem({ server: "docs", pkg: oldPackage })]),
    beltFile("move-b", [toolItem({ server: "docs", pkg: oldPackage })]),
    beltFile("stay", [toolItem({ server: "docs", pkg: oldPackage })]),
    beltFile("remove", [toolItem({ server: "docs", pkg: oldPackage })]),
    beltFile("other-server", [toolItem({ server: "search", pkg: oldPackage })]),
  ]);
  const after = built([
    beltFile("move-a", [toolItem({ server: "docs", pkg: newPackage })]),
    beltFile("move-b", [toolItem({ server: "docs", pkg: newPackage })]),
    beltFile("stay", [toolItem({ server: "docs", pkg: oldPackage })]),
    beltFile("other-server", [toolItem({ server: "search", pkg: oldPackage })]),
  ]);

  const result = comparePublicListToolAddressReach(before, after);
  assert.deepEqual(result, {
    groups: [
      {
        server: "docs",
        previousOrigin: oldPackage,
        movedTogether: [
          {
            origin: newPackage,
            belts: ["belts/move-a.yaml", "belts/move-b.yaml"],
          },
        ],
        stayedBehind: ["belts/stay.yaml"],
        removedServer: ["belts/remove.yaml"],
      },
    ],
  });
});

test("treats HTTPS path changes as distinct exact origins without fingerprint drift", () => {
  const before = built([
    beltFile("moved", [
      toolItem({ server: "api", url: "https://tools.example/mcp/v1" }),
    ]),
    beltFile("stayed", [
      toolItem({ server: "api", url: "https://tools.example/mcp/v1" }),
    ]),
  ]);
  const after = built([
    beltFile("moved", [
      toolItem({ server: "api", url: "https://tools.example/mcp/v2" }),
    ]),
    beltFile("stayed", [
      toolItem({ server: "api", url: "https://tools.example/mcp/v1" }),
    ]),
  ]);

  assert.deepEqual(comparePublicListToolAddressReach(before, after), {
    groups: [
      {
        server: "api",
        previousOrigin: "https://tools.example/mcp/v1",
        movedTogether: [
          {
            origin: "https://tools.example/mcp/v2",
            belts: ["belts/moved.yaml"],
          },
        ],
        stayedBehind: ["belts/stayed.yaml"],
        removedServer: [],
      },
    ],
  });
});

test("returns stable output when either validated snapshot input is permuted", () => {
  const beforeFiles = [
    beltFile("a", [
      toolItem({ server: "docs", url: "https://old.example/mcp" }),
    ]),
    beltFile("b", [
      toolItem({ server: "docs", url: "https://old.example/mcp" }),
    ]),
    beltFile("c", [
      toolItem({ server: "other", url: "https://old.example/mcp" }),
    ]),
  ];
  const afterFiles = [
    beltFile("a", [
      toolItem({ server: "docs", url: "https://new.example/mcp" }),
    ]),
    beltFile("b", [
      toolItem({ server: "docs", url: "https://old.example/mcp" }),
    ]),
    beltFile("c", [
      toolItem({ server: "other", url: "https://old.example/mcp" }),
    ]),
  ];
  const expected = comparePublicListToolAddressReach(
    built(beforeFiles),
    built(afterFiles),
  );
  const permuted = comparePublicListToolAddressReach(
    built([...beforeFiles].reverse()),
    built([...afterFiles].reverse()),
  );
  assert.deepEqual(permuted, expected);
});

test("rejects unsuccessful buildBeltList snapshots", () => {
  const valid = built([]);
  const invalid = buildBeltList([{ name: "bad.yaml", text: "no: [" }]);
  assert.equal(invalid.ok, false);
  assert.throws(
    () => comparePublicListToolAddressReach(invalid, valid),
    TypeError,
  );
  assert.throws(
    () => comparePublicListToolAddressReach(valid, invalid),
    TypeError,
  );
});
