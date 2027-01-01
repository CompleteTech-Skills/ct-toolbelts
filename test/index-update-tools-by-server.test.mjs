import assert from "node:assert/strict";
import test from "node:test";
import { beltUpdateDestination } from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";

const REPO_A = "github.com/example-org/alpha-skills";
const REPO_B = "github.com/example-org/beta-skills";
const COMMIT_1 = "1".repeat(40);
const COMMIT_2 = "2".repeat(40);
const COMMIT_3 = "3".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

const skill = (name, repo, path, commit) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const toolServer = (
  server,
  tools,
  pkg = `npm:@example-org/${server}@1.0.0`,
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const cloneTool = (tool) => ({
  name: tool.name,
  fingerprint: tool.fingerprint,
});

const cloneItem = (item) => {
  if (item.kind === "skill") {
    const copy = {
      kind: "skill",
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    };
    if (item.found_on !== undefined) copy.found_on = [...item.found_on];
    return copy;
  }
  const copy = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map(cloneTool),
  };
  if (item.package !== undefined) copy.package = item.package;
  if (item.url !== undefined) copy.url = item.url;
  return copy;
};

/**
 * Small linear-scan reference matching mergeBeltItems semantics.
 */
function referenceMergeBeltItems(existing, added) {
  const items = [];
  const gained = [];
  const gainedItems = [];
  const conflicts = [];

  const pushUnique = (list, label) => {
    if (!list.includes(label)) list.push(label);
  };

  const apply = (source, trackGained) => {
    if (source.kind === "skill") {
      const current = items.find(
        (item) =>
          item.kind === "skill" &&
          item.repo === source.repo &&
          item.path === source.path,
      );
      if (!current) {
        const copy = cloneItem(source);
        items.push(copy);
        if (trackGained) {
          pushUnique(gained, copy.name);
          gainedItems.push(copy);
        }
      } else if (current.commit !== source.commit) {
        pushUnique(conflicts, current.name);
      }
      return;
    }

    let currentServer = items.find(
      (item) => item.kind === "tool" && item.server === source.server,
    );
    if (!currentServer) {
      currentServer = cloneItem({ ...source, tools: [] });
      items.push(currentServer);
    } else if (
      currentServer.package !== source.package ||
      currentServer.url !== source.url
    ) {
      if (source.tools.length === 0) {
        pushUnique(conflicts, currentServer.server);
      } else {
        for (const tool of source.tools) {
          pushUnique(conflicts, `${currentServer.server}/${tool.name}`);
        }
      }
      return;
    }

    for (const tool of source.tools) {
      const existingTool = currentServer.tools.find(
        (candidate) => candidate.name === tool.name,
      );
      if (!existingTool) {
        currentServer.tools.push(cloneTool(tool));
        if (trackGained) {
          pushUnique(gained, `${currentServer.server}/${tool.name}`);
          gainedItems.push({
            kind: "tool",
            server: currentServer.server,
            tools: [cloneTool(tool)],
          });
        }
      } else if (existingTool.fingerprint !== tool.fingerprint) {
        pushUnique(conflicts, `${currentServer.server}/${tool.name}`);
      }
    }
  };

  for (const item of existing) apply(item, false);
  for (const item of added) apply(item, true);

  return { items, gained, gainedItems, conflicts };
}

test("mergeBeltItems matches reference across all partitions of mixed items, duplicates, origin conflicts, and unchanged skills", () => {
  const sequence = [
    skill("shared-skill", REPO_A, "skills/shared", COMMIT_1),
    toolServer("alpha", [
      { name: "read", fingerprint: FP_A },
      { name: "write", fingerprint: FP_A },
      { name: "read", fingerprint: FP_B },
    ]),
    toolServer("beta", [
      { name: "read", fingerprint: FP_B },
      { name: "list", fingerprint: FP_A },
    ]),
    skill("shared-skill", REPO_A, "skills/shared", COMMIT_1),
    toolServer("alpha", [
      { name: "write", fingerprint: FP_C },
      { name: "delete", fingerprint: FP_C },
      { name: "delete", fingerprint: FP_A },
    ]),
    toolServer(
      "alpha",
      [
        { name: "read", fingerprint: FP_A },
        { name: "extra", fingerprint: FP_B },
      ],
      "npm:@example-org/alpha@2.0.0",
    ),
    toolServer("alpha", [], "npm:@example-org/alpha@2.0.0"),
    toolServer("beta", [
      { name: "read", fingerprint: FP_B },
      { name: "stat", fingerprint: FP_C },
    ]),
    skill("shared-skill", REPO_B, "skills/shared", COMMIT_2),
  ];

  for (let split = 0; split <= sequence.length; split++) {
    const existing = sequence.slice(0, split).map(cloneItem);
    const added = sequence.slice(split).map(cloneItem);
    const existingBefore = structuredClone(existing);
    const addedBefore = structuredClone(added);

    const actual = mergeBeltItems(existing, added);
    const expected = referenceMergeBeltItems(existing, added);

    assert.deepEqual(actual, expected, `mismatch at partition split=${split}`);
    assert.deepEqual(existing, existingBefore);
    assert.deepEqual(added, addedBefore);
  }
});

test("mergeBeltItems keeps first-seen definitions, origin conflicts, and gained order", () => {
  const existing = [
    skill("keep", REPO_A, "skills/keep", COMMIT_1),
    toolServer("srv", [{ name: "ping", fingerprint: FP_A }]),
  ];
  const added = [
    skill("keep", REPO_A, "skills/keep", COMMIT_1),
    toolServer("srv", [
      { name: "ping", fingerprint: FP_B },
      { name: "pong", fingerprint: FP_A },
      { name: "pong", fingerprint: FP_C },
    ]),
    toolServer(
      "srv",
      [{ name: "other", fingerprint: FP_B }],
      "npm:@example-org/srv@1.1.0",
    ),
    toolServer("srv2", [
      { name: "ping", fingerprint: FP_C },
      { name: "ping", fingerprint: FP_A },
    ]),
  ];

  const result = mergeBeltItems(existing, added);
  assert.deepEqual(result.gained, ["srv/pong", "srv2/ping"]);
  assert.deepEqual(result.conflicts, [
    "srv/ping",
    "srv/pong",
    "srv/other",
    "srv2/ping",
  ]);
  assert.deepEqual(result.gainedItems, [
    {
      kind: "tool",
      server: "srv",
      tools: [{ name: "pong", fingerprint: FP_A }],
    },
    {
      kind: "tool",
      server: "srv2",
      tools: [{ name: "ping", fingerprint: FP_C }],
    },
  ]);

  const srv = result.items.find((i) => i.kind === "tool" && i.server === "srv");
  assert.ok(srv);
  assert.equal(srv.package, "npm:@example-org/srv@1.0.0");
  assert.deepEqual(srv.tools, [
    { name: "ping", fingerprint: FP_A },
    { name: "pong", fingerprint: FP_A },
  ]);

  const srv2 = result.items.find(
    (i) => i.kind === "tool" && i.server === "srv2",
  );
  assert.ok(srv2);
  assert.deepEqual(srv2.tools, [{ name: "ping", fingerprint: FP_C }]);
});

test("wide server initial creation and subsequent additions perform bounded name reads", () => {
  const count = 1500;
  let initialReads = 0;
  let addedReads = 0;

  const makeTrackedTool = (index, fingerprint, onRead) => {
    const name = `tool_${index}`;
    return {
      get name() {
        onRead();
        return name;
      },
      fingerprint,
    };
  };

  const initialTools = [];
  for (let i = 0; i < count; i++) {
    initialTools.push(makeTrackedTool(i, FP_A, () => initialReads++));
  }
  // Duplicate with changed fingerprint inside initial server creation.
  initialTools.push(makeTrackedTool(0, FP_B, () => initialReads++));

  const addedTools = [];
  for (let i = 0; i < count; i++) {
    addedTools.push(makeTrackedTool(i + count, FP_A, () => addedReads++));
  }
  // Duplicate of an existing tool with changed fingerprint on subsequent addition.
  addedTools.push(makeTrackedTool(1, FP_C, () => addedReads++));

  const initialServer = {
    kind: "tool",
    server: "wide",
    package: "npm:@example-org/wide@1.0.0",
    tools: initialTools,
  };
  const addedServer = {
    kind: "tool",
    server: "wide",
    package: "npm:@example-org/wide@1.0.0",
    tools: addedTools,
  };

  // Both initial creation (in added, no existing server) and subsequent addition.
  const fromScratch = mergeBeltItems([], [initialServer, addedServer]);
  assert.equal(fromScratch.items.length, 1);
  assert.equal(fromScratch.items[0].tools.length, count * 2);
  assert.equal(fromScratch.items[0].tools[0].fingerprint, FP_A);
  assert.equal(fromScratch.items[0].tools[1].fingerprint, FP_A);
  assert.deepEqual(fromScratch.conflicts, ["wide/tool_0", "wide/tool_1"]);
  assert.equal(fromScratch.gained.length, count * 2);
  assert.equal(fromScratch.gained[0], "wide/tool_0");
  assert.equal(fromScratch.gained[count * 2 - 1], `wide/tool_${count * 2 - 1}`);

  const maxReadsPerTool = 4;
  assert.ok(
    initialReads <= initialTools.length * maxReadsPerTool,
    `expected bounded initial name reads, got ${initialReads} for ${initialTools.length} tools`,
  );
  assert.ok(
    addedReads <= addedTools.length * maxReadsPerTool,
    `expected bounded added name reads, got ${addedReads} for ${addedTools.length} tools`,
  );
});

test("offerDistinctBeltUpdate and beltUpdateDestination preview update and save-as-new without modifying the original belt", () => {
  const belt = {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      skill("audit", REPO_A, "skills/audit-core", COMMIT_1),
      toolServer("alpha", [{ name: "check", fingerprint: FP_A }]),
    ],
  };
  const originalBelt = structuredClone(belt);
  const entry = {
    id: "sample-belt",
    name: "sample-belt",
    version: "1.2.3",
    origin: "imported",
    text: JSON.stringify(belt, null, 2),
    savedAt: "2026-01-02T03:04:05.000Z",
  };
  const originalEntry = structuredClone(entry);

  const added = [
    skill("audit", REPO_A, "skills/audit-core", COMMIT_1),
    skill("audit", REPO_B, "skills/audit-extra", COMMIT_2),
    toolServer("alpha", [
      { name: "check", fingerprint: FP_B },
      { name: "scan", fingerprint: FP_A },
      { name: "scan", fingerprint: FP_C },
    ]),
    toolServer("beta", [{ name: "check", fingerprint: FP_C }]),
    toolServer(
      "alpha",
      [{ name: "versioned", fingerprint: FP_A }],
      "npm:@example-org/alpha@2.0.0",
    ),
  ];

  const offer = offerDistinctBeltUpdate(entry, belt, added);
  assert.ok(offer);
  assert.equal(offer.nextVersion, "1.3.0");
  assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);
  assert.deepEqual(offer.gained, [
    `audit (${REPO_B}/skills/audit-extra)`,
    "alpha/scan",
    "beta/check",
  ]);
  assert.deepEqual(offer.conflicts, [
    "alpha/check",
    "alpha/scan",
    "alpha/versioned",
  ]);

  const updatePreview = beltUpdateDestination(offer, belt);
  assert.equal(updatePreview.origin, "imported");
  const updateDoc = JSON.parse(updatePreview.text);
  assert.equal(updateDoc.name, "sample-belt");
  assert.equal(updateDoc.version, "1.3.0");
  assert.equal(updateDoc.items.length, 4);
  const updateAlpha = updateDoc.items.find(
    (item) => item.kind === "tool" && item.server === "alpha",
  );
  assert.equal(updateAlpha.package, "npm:@example-org/alpha@1.0.0");
  assert.deepEqual(updateAlpha.tools, [
    { name: "check", fingerprint: FP_A },
    { name: "scan", fingerprint: FP_A },
  ]);

  const copyPreview = beltUpdateDestination(offer, belt, "sample-belt-copy");
  assert.equal(copyPreview.origin, "saved");
  const copyDoc = JSON.parse(copyPreview.text);
  assert.equal(copyDoc.name, "sample-belt-copy");
  assert.equal(copyDoc.version, "1.0.0");
  assert.deepEqual(copyDoc.items, updateDoc.items);

  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(entry, originalEntry);
});
