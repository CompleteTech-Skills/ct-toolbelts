import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";

const fp = (letter) => `sha256:${letter.repeat(64)}`;

function belt(name, items, description = `Synthetic ${name} belt.`) {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      description,
      license: "CC-BY-4.0",
      items,
    }),
  };
}

function server(name, packageName, tools) {
  return {
    kind: "tool",
    server: name,
    package: `npm:${packageName}`,
    tools: tools.map(([toolName, fingerprint]) => ({
      name: toolName,
      fingerprint,
    })),
  };
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function records(files) {
  return files.flatMap(({ name, items }) =>
    items.flatMap((item) =>
      item.kind === "tool"
        ? item.tools.map(({ name: tool, fingerprint }) => ({
            belt: `belts/${name}.yaml`,
            server: item.server,
            tool,
            fingerprint,
            address:
              item.package !== undefined
                ? `package:${item.package}`
                : `url:${item.url}`,
          }))
        : [],
    ),
  );
}

function independentlyExpectedDrift(beforeFiles, afterFiles) {
  const before = new Map(
    records(beforeFiles).map((entry) => [
      JSON.stringify([entry.belt, entry.server, entry.tool]),
      entry,
    ]),
  );
  const after = new Map(
    records(afterFiles).map((entry) => [
      JSON.stringify([entry.belt, entry.server, entry.tool]),
      entry,
    ]),
  );
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const tools = [];
  const addresses = [];
  for (const key of keys) {
    const oldEntry = before.get(key);
    const newEntry = after.get(key);
    const entry = newEntry ?? oldEntry;
    if (oldEntry && newEntry && oldEntry.address !== newEntry.address) {
      const previous = oldEntry.address.startsWith("package:")
        ? `package:${oldEntry.address.slice("package:".length)}`
        : oldEntry.address;
      const current = newEntry.address.startsWith("package:")
        ? `package:${newEntry.address.slice("package:".length)}`
        : newEntry.address;
      addresses.push({
        belt: entry.belt,
        server: entry.server,
        oldAddress: previous,
        newAddress: current,
      });
    }
    if (oldEntry?.fingerprint === newEntry?.fingerprint) continue;
    tools.push({
      belt: entry.belt,
      server: entry.server,
      tool: entry.tool,
      change:
        oldEntry === undefined
          ? "added"
          : newEntry === undefined
            ? "removed"
            : "changed",
      ...(oldEntry ? { oldFingerprint: oldEntry.fingerprint } : {}),
      ...(newEntry ? { newFingerprint: newEntry.fingerprint } : {}),
    });
  }
  return { tools, addresses };
}

function pinProjection(inventory) {
  assert.equal(inventory.status, "changed");
  return inventory.files
    .flatMap((file) => [
      ...file.tools.added.map((item) => ({
        belt: file.file,
        server: item.server,
        tool: item.name,
        change: "added",
        newFingerprint: item.fingerprint,
      })),
      ...file.tools.removed.map((item) => ({
        belt: file.file,
        server: item.server,
        tool: item.name,
        change: "removed",
        oldFingerprint: item.fingerprint,
      })),
      ...file.tools.fingerprintChanged.map((item) => ({
        belt: file.file,
        server: item.server,
        tool: item.name,
        change: "changed",
        oldFingerprint: item.previousFingerprint,
        newFingerprint: item.currentFingerprint,
      })),
    ])
    .sort((a, b) =>
      JSON.stringify([a.belt, a.server, a.tool]).localeCompare(
        JSON.stringify([b.belt, b.server, b.tool]),
      ),
    );
}

function normalizedToolDrift(drift) {
  return [...drift.tools].sort((a, b) =>
    JSON.stringify([a.belt, a.server, a.tool]).localeCompare(
      JSON.stringify([b.belt, b.server, b.tool]),
    ),
  );
}

test("per-file pins and cross-list drift agree as a shared tool moves in stages", () => {
  const before = [
    {
      name: "alpha",
      items: [
        server("shared", "shared@1.0.0", [
          ["moving", fp("a")],
          ["alpha-only", fp("c")],
        ]),
      ],
    },
    {
      name: "bravo",
      items: [server("shared", "shared@1.0.0", [["moving", fp("a")]])],
    },
  ];
  const stageOne = [
    {
      name: "alpha",
      items: [server("shared", "shared@1.0.0", [["moving", fp("b")]])],
    },
    {
      name: "bravo",
      items: [
        server("shared", "shared@1.0.0", [
          ["moving", fp("a")],
          ["bravo-only", fp("d")],
        ]),
      ],
    },
  ];
  const stageTwo = [
    {
      name: "alpha",
      items: [server("shared", "shared@1.0.0", [["moving", fp("b")]])],
    },
    {
      name: "bravo",
      items: [
        server("shared", "shared@1.0.0", [
          ["moving", fp("b")],
          ["bravo-only", fp("d")],
        ]),
      ],
    },
  ];
  const oldList = build(before.map(({ name, items }) => belt(name, items)));
  const middleList = build(
    stageOne.map(({ name, items }) => belt(name, items)),
  );
  const newList = build(stageTwo.map(({ name, items }) => belt(name, items)));

  const firstInventory = inventoryPublicListPinChanges(
    oldList.text,
    middleList,
  );
  const firstDrift = comparePublicListToolDrift(oldList.list, middleList.list);
  assert.deepEqual(
    pinProjection(firstInventory),
    normalizedToolDrift(firstDrift),
  );
  assert.deepEqual(
    normalizedToolDrift(firstDrift),
    independentlyExpectedDrift(before, stageOne).tools,
  );
  assert.deepEqual(firstDrift.tools, [
    {
      belt: "belts/alpha.yaml",
      server: "shared",
      tool: "alpha-only",
      change: "removed",
      oldFingerprint: fp("c"),
    },
    {
      belt: "belts/alpha.yaml",
      server: "shared",
      tool: "moving",
      change: "changed",
      oldFingerprint: fp("a"),
      newFingerprint: fp("b"),
    },
    {
      belt: "belts/bravo.yaml",
      server: "shared",
      tool: "bravo-only",
      change: "added",
      newFingerprint: fp("d"),
    },
  ]);

  const secondInventory = inventoryPublicListPinChanges(
    middleList.text,
    newList,
  );
  const secondDrift = comparePublicListToolDrift(middleList.list, newList.list);
  assert.deepEqual(
    pinProjection(secondInventory),
    normalizedToolDrift(secondDrift),
  );
  assert.deepEqual(
    normalizedToolDrift(secondDrift),
    independentlyExpectedDrift(stageOne, stageTwo).tools,
  );
  assert.deepEqual(secondDrift.tools, [
    {
      belt: "belts/bravo.yaml",
      server: "shared",
      tool: "moving",
      change: "changed",
      oldFingerprint: fp("a"),
      newFingerprint: fp("b"),
    },
  ]);
  assert.equal(
    records(stageTwo).some(
      (entry) =>
        entry.server === "shared" &&
        entry.tool === "moving" &&
        entry.fingerprint === fp("a"),
    ),
    false,
    "the final old reference disappears after the second belt adopts the new pin",
  );

  const reverseOld = build(
    [...before].reverse().map(({ name, items }) => belt(name, items)),
  );
  const reverseMiddle = build(
    [...stageOne].reverse().map(({ name, items }) => belt(name, items)),
  );
  const reverseNew = build(
    [...stageTwo].reverse().map(({ name, items }) => belt(name, items)),
  );
  assert.equal(reverseOld.text, oldList.text);
  assert.equal(reverseMiddle.text, middleList.text);
  assert.equal(reverseNew.text, newList.text);
  assert.deepEqual(
    inventoryPublicListPinChanges(reverseOld.text, reverseMiddle),
    firstInventory,
  );
  assert.deepEqual(
    comparePublicListToolDrift(reverseOld.list, reverseMiddle.list),
    firstDrift,
  );
});

test("address-only changes stay separate while unchanged pins still fail freshness", () => {
  const oldFiles = [
    {
      name: "remote",
      items: [
        {
          kind: "tool",
          server: "remote",
          url: "https://old.example.test/mcp",
          tools: [{ name: "lookup", fingerprint: fp("e") }],
        },
      ],
    },
  ];
  const newFiles = [
    {
      name: "remote",
      items: [
        {
          kind: "tool",
          server: "remote",
          url: "https://new.example.test/mcp",
          tools: [{ name: "lookup", fingerprint: fp("e") }],
        },
      ],
    },
  ];
  const oldList = build(oldFiles.map(({ name, items }) => belt(name, items)));
  const newList = build(newFiles.map(({ name, items }) => belt(name, items)));
  const inventory = inventoryPublicListPinChanges(oldList.text, newList);
  const drift = comparePublicListToolDrift(oldList.list, newList.list);

  assert.deepEqual(pinProjection(inventory), []);
  assert.deepEqual(inventory.files[0].tools.originChanged, [
    {
      server: "remote",
      name: "lookup",
      previousOrigin: { url: "https://old.example.test/mcp" },
      currentOrigin: { url: "https://new.example.test/mcp" },
    },
  ]);
  assert.deepEqual(drift, {
    tools: [],
    addresses: [
      {
        belt: "belts/remote.yaml",
        server: "remote",
        oldAddress: "url:https://old.example.test/mcp",
        newAddress: "url:https://new.example.test/mcp",
      },
    ],
  });
  assert.deepEqual(drift, independentlyExpectedDrift(oldFiles, newFiles));
  assert.equal(isListCurrent(oldList.text, newList.text), false);

  const metadataOnly = build([
    belt(
      "remote",
      newFiles[0].items,
      "Updated description with identical pins.",
    ),
  ]);
  const metadataInventory = inventoryPublicListPinChanges(
    newList.text,
    metadataOnly,
  );
  assert.deepEqual(metadataInventory, {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [
      { file: "belts/remote.yaml", reasons: ["sha256", "metadata"] },
    ],
    formattingDrift: false,
  });
  assert.equal(isListCurrent(newList.text, metadataOnly.text), false);
  assert.deepEqual(
    comparePublicListToolDrift(newList.list, metadataOnly.list),
    { tools: [], addresses: [] },
  );
});
