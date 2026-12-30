import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const COMMIT_A = "1".repeat(40);

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function makeBelt({ name, version, server = "local-tools", packageRef, url }) {
  const toolItem = {
    kind: "tool",
    server,
    tools: [{ name: "inspect_item", fingerprint: FINGERPRINT_A }],
  };
  if (packageRef !== undefined) toolItem.package = packageRef;
  if (url !== undefined) toolItem.url = url;
  return JSON.stringify({
    format_version: 1,
    name,
    version,
    description: "Synthetic belt for portable replacement checks.",
    items: [
      {
        kind: "skill",
        name: "check-step",
        repo: "github.com/example-org/sample-skills",
        path: "skills/check-step",
        commit: COMMIT_A,
      },
      toolItem,
    ],
  });
}

async function sandbox(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "belt-portable-replace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createClock(timestamps) {
  let index = 0;
  return () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]);
}

function openAgent(root, timestamps) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: createClock(timestamps),
  });
}

test("saved belt gains a portable address while keeping id, origin, and independent agent views", async (t) => {
  const root = await sandbox(t);
  const savedLocalText = makeBelt({
    name: "portable-flow",
    version: "1.0.0",
  });
  const savedPortableText = makeBelt({
    name: "portable-flow",
    version: "1.1.0",
    packageRef: "npm:@example-org/local-tools@1.2.3",
  });
  const importedPortableText = makeBelt({
    name: "portable-flow",
    version: "2.0.0",
    url: "https://mcp.example.org/tools",
  });
  const importedLocalOnlyText = makeBelt({
    name: "portable-flow",
    version: "2.1.0",
  });

  // Confirm validation mode boundary before touching the library.
  assert.equal(readBelt(savedLocalText, "local").ok, true);
  assert.equal(readBelt(savedLocalText, "portable").ok, false);
  assert.equal(readBelt(savedPortableText, "local").ok, true);
  assert.equal(readBelt(savedPortableText, "portable").ok, true);
  assert.equal(readBelt(importedPortableText, "portable").ok, true);
  assert.equal(readBelt(importedLocalOnlyText, "local").ok, true);
  assert.equal(readBelt(importedLocalOnlyText, "portable").ok, false);

  const agentA = openAgent(root, [
    "2026-03-01T10:00:00.000Z",
    "2026-03-01T10:05:00.000Z",
  ]);
  const agentB = openAgent(root, [
    "2026-03-01T10:01:00.000Z",
    "2026-03-01T10:06:00.000Z",
  ]);

  // Step 1: Agent A stores a local saved belt with an addressless server.
  const initialSaved = await agentA.put(savedLocalText, "saved");
  assert.equal(initialSaved.status, "stored");
  assert.equal(initialSaved.entry.origin, "saved");
  assert.equal(initialSaved.entry.version, "1.0.0");

  // Both simulated agents read the same id, origin, and addressless text.
  const beforeFromA = await agentA.get(initialSaved.entry.id);
  const beforeFromB = await agentB.get(initialSaved.entry.id);
  assert.deepEqual(beforeFromA, initialSaved.entry);
  assert.deepEqual(beforeFromB, initialSaved.entry);
  assert.equal(beforeFromA.id, beforeFromB.id);
  assert.equal(beforeFromA.origin, "saved");
  assert.equal(beforeFromB.origin, "saved");
  assert.equal(readBelt(beforeFromA.text, "portable").ok, false);
  assert.equal(readBelt(beforeFromB.text, "portable").ok, false);

  // Step 2: Replace the saved belt with a version that adds a portable address.
  const replacedSaved = await agentB.replaceIfUnchanged(
    initialSaved.entry.id,
    savedLocalText,
    savedPortableText,
    "saved",
  );
  assert.equal(replacedSaved.status, "stored");
  assert.equal(replacedSaved.entry.id, initialSaved.entry.id);
  assert.equal(replacedSaved.entry.origin, "saved");
  assert.equal(replacedSaved.entry.version, "1.1.0");

  // Both readers observe the same id, saved origin, and portable-valid text.
  const afterFromA = await agentA.get(initialSaved.entry.id);
  const afterFromB = await agentB.get(initialSaved.entry.id);
  assert.deepEqual(afterFromA, replacedSaved.entry);
  assert.deepEqual(afterFromB, replacedSaved.entry);
  assert.equal(afterFromA.id, initialSaved.entry.id);
  assert.equal(afterFromB.id, initialSaved.entry.id);
  assert.equal(afterFromA.origin, "saved");
  assert.equal(afterFromB.origin, "saved");
  assert.equal(readBelt(afterFromA.text, "portable").ok, true);
  assert.equal(readBelt(afterFromB.text, "portable").ok, true);

  // Step 3: Store a separate imported entry and reject local-only replacements.
  const initialImported = await agentA.put(importedPortableText, "imported");
  assert.equal(initialImported.status, "stored");
  assert.equal(initialImported.entry.origin, "imported");
  assert.notEqual(initialImported.entry.id, initialSaved.entry.id);

  const rejectedReplace = await agentB.replaceIfUnchanged(
    initialImported.entry.id,
    importedPortableText,
    importedLocalOnlyText,
    "imported",
  );
  assert.equal(rejectedReplace.status, "invalid");
  assert.ok(rejectedReplace.problems.length > 0);

  const rejectedPut = await agentA.put(importedLocalOnlyText, "imported", {
    replace: true,
  });
  assert.equal(rejectedPut.status, "invalid");
  assert.ok(rejectedPut.problems.length > 0);

  // Last portable version remains untouched for both agents.
  assert.deepEqual(
    await agentA.get(initialImported.entry.id),
    initialImported.entry,
  );
  assert.deepEqual(
    await agentB.get(initialImported.entry.id),
    initialImported.entry,
  );

  // Step 4: Reopen the library independently and compare list vs individual reads.
  const reopened = openAgent(root, ["2026-03-01T11:00:00.000Z"]);
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);

  for (const listedEntry of listed.entries) {
    const readIndividually = await reopened.get(listedEntry.id);
    assert.deepEqual(readIndividually, listedEntry);
    // Origin metadata lives in the library envelope, outside the belt document.
    const doc = JSON.parse(listedEntry.text);
    assert.equal("origin" in doc, false);
    const envelope = JSON.parse(
      await readFile(join(root, `${listedEntry.id}.json`), "utf8"),
    );
    assert.equal(envelope.format, 1);
    assert.equal(envelope.origin, listedEntry.origin);
    assert.equal(envelope.storedAt, listedEntry.storedAt);
    assert.equal(envelope.text, listedEntry.text);
  }

  const savedAfterReopen = await reopened.get(initialSaved.entry.id);
  const importedAfterReopen = await reopened.get(initialImported.entry.id);
  assert.deepEqual(savedAfterReopen, replacedSaved.entry);
  assert.deepEqual(importedAfterReopen, initialImported.entry);

  // Verify no stray temporary files remain on disk.
  assert.deepEqual(
    (await readdir(root)).sort(),
    [
      `${initialSaved.entry.id}.json`,
      `${initialImported.entry.id}.json`,
    ].sort(),
  );
});

test("imported belt accepts a valid portable replacement and keeps origin outside the document", async (t) => {
  const root = await sandbox(t);
  const firstPortable = makeBelt({
    name: "imported-upgrade",
    version: "1.0.0",
    packageRef: "npm:@example-org/local-tools@1.0.0",
  });
  const secondPortable = JSON.stringify({
    format_version: 1,
    name: "imported-upgrade",
    version: "1.1.0",
    items: [
      {
        kind: "tool",
        server: "local-tools",
        url: "https://mcp.example.org/upgraded",
        tools: [{ name: "inspect_item", fingerprint: FINGERPRINT_B }],
      },
    ],
  });
  const localOnly = makeBelt({
    name: "imported-upgrade",
    version: "1.2.0",
  });

  const writer = openAgent(root, [
    "2026-03-02T08:00:00.000Z",
    "2026-03-02T08:05:00.000Z",
  ]);
  const stored = await writer.put(firstPortable, "imported");
  assert.equal(stored.status, "stored");

  const upgraded = await writer.replaceIfUnchanged(
    stored.entry.id,
    firstPortable,
    secondPortable,
    "imported",
  );
  assert.equal(upgraded.status, "stored");
  assert.equal(upgraded.entry.id, stored.entry.id);
  assert.equal(upgraded.entry.origin, "imported");

  const denied = await writer.replaceIfUnchanged(
    stored.entry.id,
    secondPortable,
    localOnly,
    "imported",
  );
  assert.equal(denied.status, "invalid");
  assert.ok(denied.problems.length > 0);

  const reopened = openAgent(root, ["2026-03-02T09:00:00.000Z"]);
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 1);
  assert.deepEqual(listed.entries[0], upgraded.entry);
  assert.deepEqual(await reopened.get(stored.entry.id), upgraded.entry);
  assert.equal("origin" in JSON.parse(listed.entries[0].text), false);
});
