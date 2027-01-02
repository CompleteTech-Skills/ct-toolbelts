import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  LIBRARY_REJECTED_REFRESH_ACTION,
  inspectRejectedLibraryCopyLocations,
} from "../packages/picker/src/library-rejected-copy-location.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function withTempLibrary(t, run) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-rejected-loc-"));
  const root = await realpath(rawDir);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2027-01-01T12:00:00.000Z"),
  });
  return run({ root, library });
}

async function writeRawLibraryFile(root, origin, name, text, storedAt) {
  const id = beltId(origin, name);
  const file = `${id}.json`;
  const payload = JSON.stringify({
    format: 1,
    origin,
    storedAt: storedAt ?? "2027-01-01T12:00:00.000Z",
    text,
  });
  await writeFile(join(root, file), payload, "utf8");
  return { id, file, payload };
}

function validSavedLocalOnlyYaml(name = "shared-belt") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${fpA}`,
    "",
  ].join("\n");
}

function validPortableYaml(name = "shared-belt") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    package: npm:@example/local-tools@1.0.0",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${fpA}`,
    "",
  ].join("\n");
}

function twoIdenticalDiagnosticsYaml(name = "shared-belt", eol = "\n") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: skill-one",
    "    repo: github.com/example/skills",
    "    path: skills/one",
    "    commit: not-a-hex-commit",
    "  - kind: skill",
    "    name: skill-two",
    "    repo: github.com/example/skills",
    "    path: skills/two",
    "    commit: also-not-hex",
    "",
  ].join(eol);
}

test("inspects a rejected imported copy while a usable saved copy with the same name remains available", async (t) => {
  await withTempLibrary(t, async ({ root, library }) => {
    const savedText = validSavedLocalOnlyYaml("shared-belt");
    const putSaved = await library.put(savedText, "saved");
    assert.equal(putSaved.status, "stored");

    // Same local-only text fails validation in portable mode for the imported copy.
    const imported = await writeRawLibraryFile(
      root,
      "imported",
      "shared-belt",
      savedText,
    );
    const savedDiskBefore = await readFile(
      join(root, `${putSaved.entry.id}.json`),
      "utf8",
    );
    const importedDiskBefore = await readFile(
      join(root, imported.file),
      "utf8",
    );

    const listing = await library.listDetailed();
    assert.equal(listing.entries.length, 1);
    assert.equal(listing.entries[0].origin, "saved");
    assert.equal(listing.rejected.length, 1);
    assert.equal(listing.rejected[0].file, imported.file);
    assert.equal(listing.rejected[0].origin, "imported");
    assert.equal(listing.unreadable.length, 0);

    const result = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: savedText },
    );

    assert.equal(result.status, "ready");
    assert.equal(result.mode, "portable");
    assert.equal(result.refreshOffered, false);
    assert.equal(result.unrelatedUnreadableCount, 0);
    assert.ok(result.usableCopy);
    assert.equal(result.usableCopy.id, putSaved.entry.id);
    assert.equal(result.usableCopy.origin, "saved");
    assert.equal(result.usableCopy.name, "shared-belt");
    assert.equal(result.locations.length, 1);
    assert.equal(result.locations[0].field, "items[0]");
    assert.equal(result.locations[0].line, 5);
    assert.equal(
      result.locations[0].message,
      "Portable tool servers require an origin.",
    );

    const html = renderNodes([result.element]);
    assert.match(html, /Read-only view/);
    assert.match(html, /A usable saved copy of shared-belt/);
    assert.match(html, /line 5/);
    assert.match(html, /items\[0\]/);
    assert.match(html, /Portable tool servers require an origin\./);
    assert.doesNotMatch(html, new RegExp(LIBRARY_REJECTED_REFRESH_ACTION));

    // Confirm inspection did not modify either library file.
    assert.equal(
      await readFile(join(root, `${putSaved.entry.id}.json`), "utf8"),
      savedDiskBefore,
    );
    assert.equal(
      await readFile(join(root, imported.file), "utf8"),
      importedDiskBefore,
    );
  });
});

test("keeps identical diagnostic messages on different lines distinct and suppresses stale locations if a line shifts", async (t) => {
  await withTempLibrary(t, async ({ root, library }) => {
    const savedText = validPortableYaml("dup-diag-belt");
    const putSaved = await library.put(savedText, "saved");
    assert.equal(putSaved.status, "stored");

    const badText = twoIdenticalDiagnosticsYaml("dup-diag-belt", "\r\n");
    const imported = await writeRawLibraryFile(
      root,
      "imported",
      "dup-diag-belt",
      badText,
    );
    const listing = await library.listDetailed();
    assert.equal(listing.rejected.length, 1);
    assert.equal(listing.rejected[0].problems.length, 2);

    const result = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: badText },
    );
    assert.equal(result.status, "ready");
    assert.equal(result.locations.length, 2);
    assert.equal(result.locations[0].message, result.locations[1].message);
    assert.notEqual(result.locations[0].line, result.locations[1].line);
    assert.equal(result.locations[0].field, "items[0].commit");
    assert.equal(result.locations[0].line, 9);
    assert.equal(result.locations[1].field, "items[1].commit");
    assert.equal(result.locations[1].line, 14);
    assert.match(result.locations[0].lineText ?? "", /not-a-hex-commit/);
    assert.match(result.locations[1].lineText ?? "", /also-not-hex/);

    const html = renderNodes([result.element]);
    assert.match(html, /line 9/);
    assert.match(html, /line 14/);
    assert.match(html, /items\[0\]\.commit/);
    assert.match(html, /items\[1\]\.commit/);

    // Adding a leading comment shifts both lines; stale locations must be suppressed.
    const shiftedText = `# shifted\r\n${badText}`;
    const shiftedResult = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: shiftedText },
    );
    assert.equal(shiftedResult.status, "refresh");
    assert.equal(shiftedResult.reason, "changed");
    assert.equal(shiftedResult.refreshOffered, true);
    assert.deepEqual(shiftedResult.locations, []);
    const shiftedHtml = renderNodes([shiftedResult.element]);
    assert.match(shiftedHtml, /Request a fresh listing/);
    assert.match(shiftedHtml, new RegExp(LIBRARY_REJECTED_REFRESH_ACTION));
    assert.doesNotMatch(shiftedHtml, /items\[0\]\.commit/);
    assert.doesNotMatch(shiftedHtml, /items\[1\]\.commit/);
    assert.doesNotMatch(shiftedHtml, /Text does not match the belt format/);
  });
});

test("suppresses stale locations and offers a fresh listing when the file recovers between listing and inspection", async (t) => {
  await withTempLibrary(t, async ({ root, library }) => {
    const savedText = validSavedLocalOnlyYaml("recover-belt");
    const putSaved = await library.put(savedText, "saved");
    assert.equal(putSaved.status, "stored");

    const imported = await writeRawLibraryFile(
      root,
      "imported",
      "recover-belt",
      savedText,
    );
    const staleListing = await library.listDetailed();
    assert.equal(staleListing.rejected.length, 1);

    // Replace the imported copy with a valid portable belt after listing.
    const recoveredText = validPortableYaml("recover-belt");
    const putImported = await library.put(recoveredText, "imported", {
      replace: true,
    });
    assert.equal(putImported.status, "stored");

    const result = inspectRejectedLibraryCopyLocations(
      staleListing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: recoveredText },
    );

    assert.equal(result.status, "refresh");
    assert.equal(result.reason, "recovered");
    assert.equal(result.refreshOffered, true);
    assert.deepEqual(result.locations, []);
    assert.ok(result.usableCopy);
    assert.equal(result.usableCopy.origin, "saved");

    const html = renderNodes([result.element]);
    assert.match(html, /now validates/);
    assert.match(html, /Request a fresh listing/);
    assert.match(html, new RegExp(LIBRARY_REJECTED_REFRESH_ACTION));
    assert.doesNotMatch(html, /Portable tool servers require an origin\./);
    assert.doesNotMatch(html, /items\[0\]/);
    assert.doesNotMatch(html, /line 5/);
  });
});

test("keeps inspection working when an unrelated unreadable file is present in the library", async (t) => {
  await withTempLibrary(t, async ({ root, library }) => {
    const savedText = validSavedLocalOnlyYaml("with-corrupt-neighbor");
    await library.put(savedText, "saved");
    const imported = await writeRawLibraryFile(
      root,
      "imported",
      "with-corrupt-neighbor",
      savedText,
    );

    // Add an unrelated corrupt JSON file.
    const unrelatedFile = `${beltId("saved", "unrelated-broken")}.json`;
    await writeFile(join(root, unrelatedFile), "{not valid json", "utf8");

    const listing = await library.listDetailed();
    assert.equal(listing.entries.length, 1);
    assert.equal(listing.rejected.length, 1);
    assert.equal(listing.unreadable.length, 1);
    assert.equal(listing.unreadable[0].file, unrelatedFile);

    const result = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: savedText },
    );
    assert.equal(result.status, "ready");
    assert.equal(result.unrelatedUnreadableCount, 1);
    assert.equal(result.locations.length, 1);

    const html = renderNodes([result.element]);
    assert.match(html, /1 unrelated unreadable file is also present/);
    assert.match(html, /Portable tool servers require an origin\./);
  });
});

test("handles unreadable snapshots, origin mismatches, missing entries, and invalid targets safely", async (t) => {
  await withTempLibrary(t, async ({ root, library }) => {
    const badText = twoIdenticalDiagnosticsYaml("edge-belt");
    const imported = await writeRawLibraryFile(
      root,
      "imported",
      "edge-belt",
      badText,
    );
    const listing = await library.listDetailed();

    // Missing / unreadable snapshot suppresses stale locations.
    const unreadable = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      null,
    );
    assert.equal(unreadable.status, "refresh");
    assert.equal(unreadable.reason, "unreadable");
    assert.deepEqual(unreadable.locations, []);
    assert.doesNotMatch(
      renderNodes([unreadable.element]),
      /items\[0\]\.commit/,
    );

    // Wrong origin on target does not match the rejected entry.
    const wrongOrigin = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "saved", file: imported.file },
      { origin: "saved", file: imported.file, text: badText },
    );
    assert.equal(wrongOrigin.status, "refresh");
    assert.equal(wrongOrigin.reason, "not-listed");
    assert.deepEqual(wrongOrigin.locations, []);

    // Snapshot origin/filename mismatch does not revalidate against wrong file.
    const mismatch = inspectRejectedLibraryCopyLocations(
      listing,
      { origin: "imported", file: imported.file },
      { origin: "saved", file: imported.file, text: badText },
    );
    assert.equal(mismatch.status, "refresh");
    assert.equal(mismatch.reason, "snapshot-mismatch");
    assert.deepEqual(mismatch.locations, []);

    // Duplicate rejected entries in a malformed listing are suppressed.
    const duplicateListing = {
      ...listing,
      rejected: [...listing.rejected, ...listing.rejected],
    };
    const ambiguous = inspectRejectedLibraryCopyLocations(
      duplicateListing,
      { origin: "imported", file: imported.file },
      { origin: "imported", file: imported.file, text: badText },
    );
    assert.equal(ambiguous.status, "refresh");
    assert.equal(ambiguous.reason, "ambiguous-listing");
    assert.deepEqual(ambiguous.locations, []);

    // Invalid filename with path separator is rejected.
    assert.throws(
      () =>
        inspectRejectedLibraryCopyLocations(
          listing,
          { origin: "imported", file: "../escape.json" },
          null,
        ),
      TypeError,
    );
  });
});

test("reuses valid skill and tool fixtures without modifying unused constants", () => {
  // Sanity check that synthetic fixtures match the expected commit/fingerprint format.
  assert.equal(commitA.length, 40);
  assert.equal(commitB.length, 40);
  assert.equal(fpA.length, 71);
  assert.equal(fpB.length, 71);
});
