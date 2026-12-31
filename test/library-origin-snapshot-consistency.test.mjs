import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "origin-snapshot-belt";
const VERSION = "1.2.3";
const FINGERPRINTS = ["a", "b", "c", "d"].map(
  (letter) => `sha256:${letter.repeat(64)}`,
);

function makeYaml(origin, toolName, fingerprint) {
  const server =
    origin === "saved"
      ? ["    server: local-review"]
      : [
          "    server: portable-review",
          "    package: npm:@example-org/portable-review@1.0.0",
        ];
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    `description: ${JSON.stringify(`${origin} YAML belt`)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`review ${origin} changes`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    ...server,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function makeJson(origin, toolName, fingerprint) {
  return `${JSON.stringify(
    {
      format_version: 1,
      name: NAME,
      version: VERSION,
      description: `${origin} JSON belt`,
      license: "CC-BY-4.0",
      tasks: [`review ${origin} changes`],
      category: "testing-and-quality",
      items: [
        {
          kind: "tool",
          server: origin === "saved" ? "local-review" : "portable-review",
          ...(origin === "imported"
            ? { package: "npm:@example-org/portable-review@1.0.0" }
            : {}),
          tools: [{ name: toolName, fingerprint }],
        },
      ],
    },
    null,
    2,
  )}\n`;
}

function openHandle(root, date) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(date),
  });
}

function readMode(origin) {
  return origin === "saved" ? "local" : "portable";
}

function assertEntryDescribesItsText(entry) {
  const parsed = readBelt(entry.text, readMode(entry.origin));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, entry.name);
  assert.equal(parsed.belt.version, entry.version);
  assert.equal(entry.version, VERSION);
}

test("returned entries and listings keep their own text and origin across replacements", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-origin-snapshot-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const writerA = openHandle(root, "2026-12-30T12:00:00.000Z");
  const writerB = openHandle(root, "2026-12-30T12:01:00.000Z");
  const initial = {
    saved: makeYaml("saved", "inspect_saved", FINGERPRINTS[0]),
    imported: makeYaml("imported", "inspect_imported", FINGERPRINTS[1]),
  };
  const stored = {
    saved: await writerA.put(initial.saved, "saved"),
    imported: await writerB.put(initial.imported, "imported"),
  };

  assert.equal(stored.saved.status, "stored");
  assert.equal(stored.imported.status, "stored");
  assert.notEqual(stored.saved.entry.id, stored.imported.entry.id);

  const history = [];
  async function retainAndCheck(handle, label) {
    const listed = await handle.list();
    assert.deepEqual(listed.unreadable, [], label);
    assert.equal(listed.entries.length, 2, label);
    const retainedListing = structuredClone(listed);
    const retainedEntries = {};

    for (const origin of ["saved", "imported"]) {
      const id = stored[origin].entry.id;
      const entry = await handle.get(id);
      assert.ok(entry, `${label}: missing ${origin}`);
      assert.equal(entry.origin, origin, label);
      assertEntryDescribesItsText(entry);
      assert.deepEqual(
        listed.entries.find((candidate) => candidate.id === id),
        entry,
        `${label}: listing and get disagree for ${origin}`,
      );
      retainedEntries[origin] = entry;
    }

    history.push({ label, listing: retainedListing, entries: retainedEntries });
  }

  await retainAndCheck(openHandle(root, "2026-12-30T12:02:00.000Z"), "initial");

  const replacements = [
    {
      origin: "saved",
      from: initial.saved,
      text: makeJson("saved", "inspect_saved", FINGERPRINTS[0]),
    },
    {
      origin: "imported",
      from: initial.imported,
      text: makeYaml("imported", "inspect_imported", FINGERPRINTS[1]),
    },
    {
      origin: "saved",
      from: makeJson("saved", "inspect_saved", FINGERPRINTS[0]),
      text: makeJson("saved", "inspect_saved_corrected", FINGERPRINTS[2]),
    },
    {
      origin: "imported",
      from: makeYaml("imported", "inspect_imported", FINGERPRINTS[1]),
      text: makeYaml("imported", "inspect_imported_corrected", FINGERPRINTS[3]),
    },
  ];

  for (const [index, replacement] of replacements.entries()) {
    const handle = index % 2 === 0 ? writerB : writerA;
    const id = stored[replacement.origin].entry.id;
    const result = await handle.replaceIfUnchanged(
      id,
      replacement.from,
      replacement.text,
      replacement.origin,
    );
    assert.equal(result.status, "stored", `replacement ${index + 1}`);
    assert.equal(result.entry.id, id);
    assert.equal(result.entry.origin, replacement.origin);
    assert.equal(result.entry.version, VERSION);
    assert.equal(result.entry.text, replacement.text);
    stored[replacement.origin] = result;

    const reader = openHandle(root, `2026-12-30T12:0${3 + index}:00.000Z`);
    await retainAndCheck(reader, `after replacement ${index + 1}`);
  }

  const reopened = openHandle(root, "2026-12-30T12:09:00.000Z");
  await retainAndCheck(reopened, "final reopen");

  for (const snapshot of history) {
    assert.equal(snapshot.listing.entries.length, 2, snapshot.label);
    assert.deepEqual(snapshot.listing.unreadable, [], snapshot.label);
    for (const origin of ["saved", "imported"]) {
      const entry = snapshot.entries[origin];
      assertEntryDescribesItsText(entry);
      assert.equal(entry.origin, origin, snapshot.label);
      assert.deepEqual(
        snapshot.listing.entries.find((candidate) => candidate.id === entry.id),
        entry,
        `${snapshot.label}: retained listing changed for ${origin}`,
      );
    }
  }

  for (const origin of ["saved", "imported"]) {
    const current = await reopened.get(stored[origin].entry.id);
    assert.deepEqual(current, stored[origin].entry);
    const parsed = readBelt(current.text, readMode(origin));
    assert.equal(parsed.ok, true);
    assert.deepEqual(
      parsed.belt,
      readBelt(stored[origin].entry.text, readMode(origin)).belt,
    );
  }
});
