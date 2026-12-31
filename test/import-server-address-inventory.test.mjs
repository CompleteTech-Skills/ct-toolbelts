import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importServerAddressInventory,
  resolveImportServerAddressInventoryRow,
} from "../packages/picker/src/import-server-address-inventory.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

async function filePreview(text) {
  const bytes = new TextEncoder().encode(text);
  return previewImport(
    { kind: "file", path: "/synthetic/import.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("file preview must not fetch");
      },
    },
  );
}

const belt = (tools) => `format_version: 1
name: inventory-sample
version: 1.0.0
items:
${tools}
`;

test("groups shared exact addresses with distinct servers and locates duplicate names", async () => {
  const preview = await filePreview(
    belt(`  - kind: tool
    server: first-server
    package: npm:example@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_A}
      - name: inspect-details
        fingerprint: ${FP_B}
  - kind: tool
    server: second-server
    package: npm:example@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_C}`),
  );
  assert.equal(preview.status, "preview");

  const inventory = importServerAddressInventory(preview);
  assert.equal(inventory.approval, "none");
  assert.equal(inventory.groups.length, 1);
  assert.equal(inventory.groups[0].address, "npm:example@1.0.0");
  assert.deepEqual(
    inventory.groups[0].servers.map(({ name, tools }) => ({
      name,
      tools: tools.map(({ tool, fingerprint, rowIndex }) => ({
        tool,
        fingerprint,
        rowIndex,
      })),
    })),
    [
      {
        name: "first-server",
        tools: [
          { tool: "inspect", fingerprint: FP_A, rowIndex: 0 },
          { tool: "inspect-details", fingerprint: FP_B, rowIndex: 1 },
        ],
      },
      {
        name: "second-server",
        tools: [{ tool: "inspect", fingerprint: FP_C, rowIndex: 2 }],
      },
    ],
  );
  assert.equal(
    resolveImportServerAddressInventoryRow(inventory, preview, 1),
    preview.rows[1],
  );
  assert.equal(
    resolveImportServerAddressInventoryRow(inventory, preview, 2),
    preview.rows[2],
  );
});

test("keeps package versions and addressless servers in separate groups", async () => {
  const preview = await filePreview(
    belt(`  - kind: tool
    server: package-v1
    package: npm:example@1.0.0
    tools:
      - name: run
        fingerprint: ${FP_A}
  - kind: tool
    server: package-v2
    package: npm:example@2.0.0
    tools:
      - name: run
        fingerprint: ${FP_B}
  - kind: tool
    server: local-one
    tools:
      - name: run
        fingerprint: ${FP_A}
  - kind: tool
    server: local-two
    tools:
      - name: run
        fingerprint: ${FP_B}`),
  );
  assert.equal(preview.status, "preview");

  const inventory = importServerAddressInventory(preview);
  assert.deepEqual(
    inventory.groups.map(({ address, servers }) => [
      address,
      servers.map(({ name }) => name),
    ]),
    [
      ["npm:example@1.0.0", ["package-v1"]],
      ["npm:example@2.0.0", ["package-v2"]],
      [null, ["local-one"]],
      [null, ["local-two"]],
    ],
  );
});

test("returns an empty inventory for a skills-only file", async () => {
  const preview = await filePreview(`format_version: 1
name: skills-only
version: 1.0.0
items:
  - kind: skill
    name: sample-skill
    repo: github.com/example/skills
    path: skills/sample
    commit: 0123456789abcdef0123456789abcdef01234567
`);
  assert.equal(preview.status, "preview");
  const inventory = importServerAddressInventory(preview);
  assert.deepEqual(inventory.groups, []);
});

test("refuses row lookup when a replacement preview changes an address", async () => {
  const original = await filePreview(
    belt(`  - kind: tool
    server: sample-server
    package: npm:example@1.0.0
    tools:
      - name: run
        fingerprint: ${FP_A}`),
  );
  const replacement = await filePreview(
    belt(`  - kind: tool
    server: sample-server
    package: npm:example@2.0.0
    tools:
      - name: run
        fingerprint: ${FP_A}`),
  );
  assert.equal(original.status, "preview");
  assert.equal(replacement.status, "preview");

  const inventory = importServerAddressInventory(original);
  assert.equal(
    resolveImportServerAddressInventoryRow(inventory, replacement, 0),
    null,
  );
  assert.equal(
    resolveImportServerAddressInventoryRow(inventory, original, 0),
    original.rows[0],
  );
});
