import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import {
  submitUpdateBelt,
  UPDATE_BELT_ACTION,
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const BASE_SKILL = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-check",
  commit: COMMIT,
};
const BASE_TOOL = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};
const GAINED_TOOL = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
  tools: [{ name: "audit_redirects", fingerprint: FP_2 }],
};

function baseBelt() {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website", "review links"],
    category: "testing-and-quality",
    items: [BASE_SKILL, BASE_TOOL],
  };
}

function memoryEventFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  return {
    async mkdir() {},
    async read(path) {
      return files.get(path) ?? null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      files.set(
        path,
        Buffer.from(files.get(path) ?? "", "utf8")
          .subarray(0, byteLength)
          .toString("utf8"),
      );
    },
    async withLock(_path, action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

async function fixture(t, label) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `belt-rediscovery-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = (text, origin) =>
    readBelt(text, origin === "imported" ? "portable" : "local");
  const writer = openBeltLibrary({
    root,
    read,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const reader = openBeltLibrary({
    root,
    read,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const belt = baseBelt();
  const stored = await writer.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");
  const session = await openSessionEvents({
    root: join(root, "events"),
    sessionId: `rediscovery-${label}`,
    files: memoryEventFiles(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const beltItems = [
    { kind: "skill", id: "site-check" },
    { kind: "tool", id: "site-tools/check_links" },
  ];
  await session.record({ type: "load", item: beltItems[0], cause: "user" });
  await session.record({ type: "load", item: beltItems[1], cause: "user" });
  await session.record({
    type: "load",
    item: { kind: "tool", id: "site-tools/audit_redirects" },
    cause: "user",
  });
  await session.record({ type: "round-end" });
  const proposal = await offerUpdateFromSession({
    library: writer,
    loaded: { id: stored.entry.id, version: stored.entry.version },
    beltItems,
    events: session.list(),
    candidates: [
      {
        ref: { kind: "tool", id: "site-tools/audit_redirects" },
        item: GAINED_TOOL,
      },
    ],
  });
  assert.equal(proposal.status, "offered");
  assert.deepEqual(proposal.offer.gained, ["site-tools/audit_redirects"]);
  return { belt, writer, reader, stored, proposal };
}

async function findByOriginalTask(library) {
  const discovery = await discoverBelts({
    needs: ["review links"],
    library,
  });
  assert.equal(discovery.matches.length, 1);
  return discovery.matches[0];
}

test("updated belt is rediscovered by task through another handle with grouped tool fingerprints", async (t) => {
  const { belt, writer, reader, stored, proposal } = await fixture(t, "update");
  const submitted = await submitUpdateBelt(
    proposal.offer,
    belt,
    { action: [UPDATE_BELT_ACTION], choice: ["update"] },
    writer,
  );
  assert.equal(submitted.result.status, "updated");
  assert.equal(submitted.result.entry.version, "1.3.0");

  const match = await findByOriginalTask(reader);
  assert.equal(match.candidate.entry.id, stored.entry.id);
  assert.equal(match.candidate.entry.version, "1.3.0");
  const listing = await reader.list();
  const resolved = resolveBeltMatch({ match, libraryEntries: listing.entries });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.belt.name, "sample-belt");
  assert.equal(resolved.belt.version, "1.3.0");
  assert.equal(resolved.belt.description, belt.description);
  assert.deepEqual(resolved.belt.tasks, belt.tasks);
  assert.deepEqual(resolved.belt.items, [
    BASE_SKILL,
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_1 },
        { name: "audit_redirects", fingerprint: FP_2 },
      ],
    },
  ]);
});

test("saving as new leaves the original discovery result resolving to original contents", async (t) => {
  const { belt, writer, reader, stored, proposal } = await fixture(
    t,
    "save-new",
  );
  const oldMatch = await findByOriginalTask(reader);
  const submitted = await submitUpdateBelt(
    proposal.offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt-plus"],
    },
    writer,
  );
  assert.equal(submitted.result.status, "saved");

  const listing = await reader.list();
  const resolved = resolveBeltMatch({
    match: oldMatch,
    libraryEntries: listing.entries,
  });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.id, stored.entry.id);
  assert.equal(resolved.belt.name, "sample-belt");
  assert.equal(resolved.belt.version, "1.2.3");
  assert.equal(resolved.belt.description, belt.description);
  assert.deepEqual(resolved.belt.tasks, belt.tasks);
  assert.deepEqual(resolved.belt.items, belt.items);
});
