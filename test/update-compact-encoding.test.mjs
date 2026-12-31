import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const MAX_BELT_BYTES = 256 * 1024;
const textEncoder = new TextEncoder();
const byteLength = (text) => textEncoder.encode(text).length;

const COMMIT_A = "a".repeat(40);
const sha256 = (label) =>
  `sha256:${createHash("sha256").update(label).digest("hex")}`;

function makeTool(serverIndex, toolIndex, nameLength = 110) {
  const prefix = `s${String(serverIndex).padStart(2, "0")}_t${String(toolIndex).padStart(2, "0")}_`;
  const name = prefix + "x".repeat(Math.max(0, nameLength - prefix.length));
  return {
    name,
    fingerprint: sha256(`${serverIndex}:${toolIndex}:${name}`),
  };
}

function makeServer(serverIndex, toolCount, nameLength = 110) {
  return {
    kind: "tool",
    server: `group-server-${String(serverIndex).padStart(2, "0")}`,
    package: `npm:@example-org/group-server-${String(serverIndex).padStart(2, "0")}@1.2.3`,
    tools: Array.from({ length: toolCount }, (_, toolIndex) =>
      makeTool(serverIndex, toolIndex, nameLength),
    ),
  };
}

function makeLargeBelt({
  name = "compact-large-belt",
  version = "1.2.3",
  serverCount = 40,
  toolsPerServer = 27,
  nameLength = 110,
} = {}) {
  const items = [
    {
      kind: "skill",
      name: "release-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/release-check",
      commit: COMMIT_A,
    },
    ...Array.from({ length: serverCount }, (_, serverIndex) =>
      makeServer(serverIndex, toolsPerServer, nameLength),
    ),
  ];
  return {
    format_version: 1,
    name,
    version,
    description:
      "Grouped tool belt with multibyte metadata: 工具箱检查 · café · 🔧",
    license: "CC-BY-4.0",
    tasks: ["检查发布前链接 🔗", "vérifier les outils groupés"],
    category: "testing-and-quality",
    items,
  };
}

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "update-compact-encoding-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5 + tick++)),
  });
  return { root, library };
}

test("large compact belt update keeps compact JSON, all fields, version bump, and exact pins", async (t) => {
  const { library } = await sandbox(t);
  const belt = makeLargeBelt();
  const initialText = JSON.stringify(belt);
  assert.ok(
    byteLength(initialText) <= MAX_BELT_BYTES,
    `expected initial compact text <= ${MAX_BELT_BYTES}, got ${byteLength(initialText)}`,
  );
  assert.ok(
    byteLength(JSON.stringify(belt, null, 2)) > MAX_BELT_BYTES,
    "expected pretty-printed initial belt to exceed 256 KiB",
  );
  assert.ok(
    byteLength(belt.description) > belt.description.length,
    "expected multibyte description",
  );

  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const addedTool = {
    name: "newly_added_link_check",
    fingerprint: sha256("added:newly_added_link_check"),
  };
  const added = [
    {
      kind: "tool",
      server: "group-server-00",
      package: "npm:@example-org/group-server-00@1.2.3",
      tools: [addedTool],
    },
  ];

  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["group-server-00/newly_added_link_check"]);
  assert.deepEqual(offer.conflicts, []);
  assert.equal(offer.nextVersion, "1.3.0");

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "updated");
  assert.equal(result.entry.id, stored.entry.id);
  assert.equal(result.entry.origin, "imported");
  assert.equal(result.entry.name, "compact-large-belt");
  assert.equal(result.entry.version, "1.3.0");

  const updatedText = result.entry.text;
  assert.ok(!updatedText.includes("\n"), "expected compact JSON output");
  assert.ok(byteLength(updatedText) <= MAX_BELT_BYTES);

  const readBack = readBelt(updatedText, "portable");
  assert.equal(readBack.ok, true);
  const parsed = readBack.belt;
  assert.ok(byteLength(JSON.stringify(parsed, null, 2)) > MAX_BELT_BYTES);
  assert.equal(parsed.name, belt.name);
  assert.equal(parsed.version, "1.3.0");
  assert.equal(parsed.description, belt.description);
  assert.equal(parsed.license, belt.license);
  assert.deepEqual(parsed.tasks, belt.tasks);
  assert.equal(parsed.category, belt.category);
  assert.equal(parsed.items.length, belt.items.length);

  const reread = await library.get(stored.entry.id);
  assert.ok(reread);
  assert.equal(reread.text, updatedText);

  const skillItem = parsed.items.find((item) => item.kind === "skill");
  assert.deepEqual(skillItem, belt.items[0]);

  const server0 = parsed.items.find(
    (item) => item.kind === "tool" && item.server === "group-server-00",
  );
  assert.ok(server0);
  assert.equal(server0.package, "npm:@example-org/group-server-00@1.2.3");
  assert.equal(server0.tools.length, 28);
  assert.deepEqual(server0.tools.at(-1), addedTool);
  assert.deepEqual(server0.tools.slice(0, 27), belt.items[1].tools);
});

test("large compact belt save-as-new keeps compact JSON and leaves original unchanged", async (t) => {
  const { library } = await sandbox(t);
  const belt = makeLargeBelt();
  const initialText = JSON.stringify(belt);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const addedTool = {
    name: "newly_added_save_copy_check",
    fingerprint: sha256("added:newly_added_save_copy_check"),
  };
  const added = [
    {
      kind: "tool",
      server: "group-server-01",
      package: "npm:@example-org/group-server-01@1.2.3",
      tools: [addedTool],
    },
  ];

  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "compact-large-belt-copy" },
    library,
  });
  assert.equal(result.status, "saved");
  assert.notEqual(result.entry.id, stored.entry.id);
  assert.equal(result.entry.origin, "saved");
  assert.equal(result.entry.name, "compact-large-belt-copy");
  assert.equal(result.entry.version, "1.0.0");

  const original = await library.get(stored.entry.id);
  assert.ok(original);
  assert.equal(original.text, initialText);
  assert.equal(original.origin, "imported");
  assert.equal(original.version, "1.2.3");

  const savedText = result.entry.text;
  assert.ok(!savedText.includes("\n"), "expected compact JSON output");
  assert.ok(byteLength(savedText) <= MAX_BELT_BYTES);

  const readBack = readBelt(savedText, "local");
  assert.equal(readBack.ok, true);
  const parsed = readBack.belt;
  assert.ok(byteLength(JSON.stringify(parsed, null, 2)) > MAX_BELT_BYTES);
  assert.equal(parsed.name, "compact-large-belt-copy");
  assert.equal(parsed.version, "1.0.0");
  assert.equal(parsed.description, belt.description);
  assert.equal(parsed.license, belt.license);
  assert.deepEqual(parsed.tasks, belt.tasks);
  assert.equal(parsed.category, belt.category);

  const server1 = parsed.items.find(
    (item) => item.kind === "tool" && item.server === "group-server-01",
  );
  assert.ok(server1);
  assert.equal(server1.package, "npm:@example-org/group-server-01@1.2.3");
  assert.equal(server1.tools.length, 28);
  assert.deepEqual(server1.tools.at(-1), addedTool);
});

test("pretty layout is retained when the document fits within 256 KiB", async (t) => {
  const { library } = await sandbox(t);
  const belt = makeLargeBelt({
    name: "small-pretty-belt",
    serverCount: 1,
    toolsPerServer: 2,
    nameLength: 24,
  });
  const initialText = JSON.stringify(belt, null, 2);
  assert.ok(byteLength(initialText) <= MAX_BELT_BYTES);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const added = [
    {
      kind: "tool",
      server: "group-server-00",
      package: "npm:@example-org/group-server-00@1.2.3",
      tools: [
        { name: "extra_check", fingerprint: sha256("added:extra_check") },
      ],
    },
  ];
  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);

  const saved = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "small-pretty-belt-copy" },
    library,
  });
  assert.equal(saved.status, "saved");
  assert.equal(
    saved.entry.text,
    JSON.stringify(JSON.parse(saved.entry.text), null, 2),
  );

  const updated = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(
    updated.entry.text,
    JSON.stringify(JSON.parse(updated.entry.text), null, 2),
  );
});

test("compact document that still exceeds 256 KiB is rejected without side effects", async (t) => {
  const { library } = await sandbox(t);
  const belt = makeLargeBelt({
    name: "near-limit-belt",
    serverCount: 43,
    toolsPerServer: 27,
    nameLength: 120,
  });
  // Sanity-check initial belt fits under the 256 KiB limit in compact form.
  const initialText = JSON.stringify(belt);
  assert.ok(
    byteLength(initialText) <= MAX_BELT_BYTES,
    `expected initial compact belt <= ${MAX_BELT_BYTES}, got ${byteLength(initialText)}`,
  );
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  // Adding a full server pushes even compact JSON over 256 KiB.
  const oversizedServer = makeServer(43, 40, 120);
  const offer = offerBeltUpdate(stored.entry, belt, [oversizedServer]);
  assert.ok(offer);

  const updated = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "invalid");
  assert.ok(
    updated.problems.some(
      (problem) =>
        problem &&
        typeof problem === "object" &&
        "message" in problem &&
        problem.message === "Belt exceeds the maximum size.",
    ),
  );

  const saved = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "near-limit-belt-copy" },
    library,
  });
  assert.equal(saved.status, "invalid");
  assert.ok(
    saved.problems.some(
      (problem) =>
        problem &&
        typeof problem === "object" &&
        "message" in problem &&
        problem.message === "Belt exceeds the maximum size.",
    ),
  );

  const listing = await library.list();
  assert.equal(listing.entries.length, 1);
  assert.equal(listing.entries[0].id, stored.entry.id);
  assert.equal(listing.entries[0].text, initialText);
});

test("competing edit on a large compact belt returns changed and preserves the newer entry", async (t) => {
  const { library } = await sandbox(t);
  const belt = makeLargeBelt({ name: "competing-compact-belt" });
  const initialText = JSON.stringify(belt);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, belt, [
    {
      kind: "tool",
      server: "group-server-00",
      package: "npm:@example-org/group-server-00@1.2.3",
      tools: [
        { name: "stale_offer_tool", fingerprint: sha256("stale_offer_tool") },
      ],
    },
  ]);
  assert.ok(offer);

  const competingBelt = {
    ...belt,
    description: "Competing edit with multibyte note: 已更新 ✨",
  };
  const competingText = JSON.stringify(competingBelt);
  assert.ok(byteLength(competingText) <= MAX_BELT_BYTES);
  const replaced = await library.put(competingText, "imported", {
    replace: true,
  });
  assert.equal(replaced.status, "stored");

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.deepEqual(result, { status: "changed" });

  const current = await library.get(stored.entry.id);
  assert.ok(current);
  assert.equal(current.text, competingText);
  assert.equal(current.version, "1.2.3");
});
