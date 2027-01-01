import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { compareLibraryOriginErrorLineage } from "../packages/core/src/library-origin-error-lineage.ts";

const STAMP = "2026-12-30T12:00:00.000Z";
const NAME = "shared-belt";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function makeReader() {
  return (text) => {
    const lines = text.split(/\r?\n/);
    const badIndex = lines.findIndex((line) => line.startsWith("BAD:"));
    if (badIndex !== -1) {
      return {
        ok: false,
        problems: [
          {
            field: "version",
            line: badIndex + 1,
            message: "Invalid version syntax",
            fix: "Use semver format like 1.0.0",
          },
        ],
      };
    }
    const nameLine = lines.find((line) => line.startsWith("name:"));
    const versionLine = lines.find((line) => line.startsWith("version:"));
    if (!nameLine || !versionLine) {
      return {
        ok: false,
        problems: [
          {
            field: "name",
            line: 1,
            message: "Missing required field",
            fix: "Add name and version lines",
          },
        ],
      };
    }
    return {
      ok: true,
      belt: {
        name: nameLine.slice("name:".length).trim(),
        version: versionLine.slice("version:".length).trim(),
      },
    };
  };
}

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "origin-lineage-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root) {
  return openBeltLibrary({
    root,
    read: makeReader(),
    now: () => new Date(STAMP),
  });
}

async function snapshotDir(root) {
  const names = (await readdir(root)).sort();
  const content = new Map();
  for (const name of names) {
    content.set(name, await readFile(join(root, name), "utf8"));
  }
  return content;
}

async function writeEnvelope(root, id, origin, text) {
  await writeFile(
    join(root, `${id}.json`),
    JSON.stringify({ format: 1, origin, storedAt: STAMP, text }),
    "utf8",
  );
}

test("handles simultaneous saved and imported namesakes across reopened revisions without false recoveries", async (t) => {
  const root = await tempRoot(t);
  const first = openHandle(root);
  const savedId = beltId("saved", NAME);
  const importedId = beltId("imported", NAME);

  const importedStored = await first.put(
    `name: ${NAME}\r\nversion: 1.0.0\r\n`,
    "imported",
  );
  assert.equal(importedStored.status, "stored");
  assert.equal(importedStored.entry.id, importedId);

  await writeEnvelope(root, savedId, "saved", `name: ${NAME}\nBAD: oops\n`);
  const rev1 = await first.listDetailed();
  assert.equal(rev1.entries.length, 1);
  assert.equal(rev1.entries[0]?.id, importedId);
  assert.equal(rev1.rejected.length, 1);
  assert.equal(rev1.rejected[0]?.file, `${savedId}.json`);

  // Remove the failing saved file while the imported namesake still parses.
  await rm(join(root, `${savedId}.json`));
  const second = openHandle(root);
  const rev2 = await second.listDetailed();
  const beforeCompare = await snapshotDir(root);

  const lineageAfterDelete = compareLibraryOriginErrorLineage(rev1, rev2);
  assert.equal(lineageAfterDelete.status, "compared");
  assert.deepEqual(lineageAfterDelete.missing, []);
  assert.deepEqual(lineageAfterDelete.recoveries, []);
  assert.deepEqual(lineageAfterDelete.firstAppearances, []);
  assert.deepEqual(lineageAfterDelete.changedProblems, []);
  assert.deepEqual(lineageAfterDelete.unchangedProblems, []);
  assert.equal(lineageAfterDelete.noLongerReturned.length, 1);
  assert.deepEqual(lineageAfterDelete.noLongerReturned[0], {
    file: `${savedId}.json`,
    id: savedId,
    origin: "saved",
    originKnown: true,
    previousKind: "rejected",
    problems: [
      {
        field: "version",
        line: 2,
        message: "Invalid version syntax",
        fix: "Use semver format like 1.0.0",
      },
    ],
    reason: "missing",
  });

  // Confirm comparison left storage untouched.
  assert.deepEqual(await snapshotDir(root), beforeCompare);

  // Now saved copy recovers while imported copy becomes rejected.
  await writeEnvelope(
    root,
    savedId,
    "saved",
    `name: ${NAME}\nversion: 2.0.0\n`,
  );
  await writeEnvelope(
    root,
    importedId,
    "imported",
    `name: ${NAME}\nBAD: bad\n`,
  );
  const third = openHandle(root);
  const rev3 = await third.listDetailed();

  const lineageSwap = compareLibraryOriginErrorLineage(rev1, rev3);
  assert.equal(lineageSwap.recoveries.length, 1);
  assert.equal(lineageSwap.recoveries[0]?.id, savedId);
  assert.equal(lineageSwap.recoveries[0]?.origin, "saved");
  assert.equal(lineageSwap.recoveries[0]?.originCertainty, "matched");
  assert.equal(lineageSwap.recoveries[0]?.previousKind, "rejected");
  assert.equal(lineageSwap.recoveries[0]?.name, NAME);
  assert.equal(lineageSwap.recoveries[0]?.version, "2.0.0");

  assert.equal(lineageSwap.firstAppearances.length, 1);
  assert.equal(lineageSwap.firstAppearances[0]?.id, importedId);
  assert.equal(lineageSwap.firstAppearances[0]?.origin, "imported");
  assert.equal(lineageSwap.firstAppearances[0]?.previousKind, "entry");
  assert.equal(lineageSwap.firstAppearances[0]?.kind, "rejected");
  assert.deepEqual(lineageSwap.firstAppearances[0]?.problems, [
    {
      field: "version",
      line: 2,
      message: "Invalid version syntax",
      fix: "Use semver format like 1.0.0",
    },
  ]);
  assert.deepEqual(lineageSwap.noLongerReturned, []);
});

test("reports a changed diagnostic line after an edit and preserves field, line, and fix", async (t) => {
  const root = await tempRoot(t);
  const savedId = beltId("saved", NAME);
  await writeEnvelope(root, savedId, "saved", `name: ${NAME}\nBAD: v1\n`);
  const rev1 = await openHandle(root).listDetailed();

  // Insert blank lines before the bad line so only line number shifts.
  await writeEnvelope(
    root,
    savedId,
    "saved",
    `name: ${NAME}\r\n\r\n\r\nBAD: v1\r\n`,
  );
  const rev2 = await openHandle(root).listDetailed();

  const lineage = compareLibraryOriginErrorLineage(rev1, rev2);
  assert.equal(lineage.status, "compared");
  assert.deepEqual(lineage.firstAppearances, []);
  assert.deepEqual(lineage.recoveries, []);
  assert.deepEqual(lineage.unchangedProblems, []);
  assert.deepEqual(lineage.noLongerReturned, []);
  assert.equal(lineage.changedProblems.length, 1);

  const change = lineage.changedProblems[0];
  assert.equal(change?.file, `${savedId}.json`);
  assert.equal(change?.id, savedId);
  assert.equal(change?.origin, "saved");
  assert.equal(change?.originCertainty, "matched");
  assert.deepEqual(change?.previous.problems, [
    {
      field: "version",
      line: 2,
      message: "Invalid version syntax",
      fix: "Use semver format like 1.0.0",
    },
  ]);
  assert.deepEqual(change?.current.problems, [
    {
      field: "version",
      line: 4,
      message: "Invalid version syntax",
      fix: "Use semver format like 1.0.0",
    },
  ]);

  // Re-reading the unchanged revision produces unchangedProblems.
  const rev3 = await openHandle(root).listDetailed();
  const unchanged = compareLibraryOriginErrorLineage(rev2, rev3);
  assert.equal(unchanged.changedProblems.length, 0);
  assert.equal(unchanged.unchangedProblems.length, 1);
  assert.deepEqual(unchanged.unchangedProblems[0]?.problems, [
    {
      field: "version",
      line: 4,
      message: "Invalid version syntax",
      fix: "Use semver format like 1.0.0",
    },
  ]);
});

test("preserves uncertainty when origin cannot be read and refuses cross-origin matches", async (t) => {
  const root = await tempRoot(t);
  const savedId = beltId("saved", NAME);
  const strayFile = "not-a-hash.json";

  // Start with a rejected file whose origin is known ("saved").
  await writeEnvelope(root, savedId, "saved", `name: ${NAME}\nBAD: oops\n`);
  await writeFile(join(root, strayFile), "{not valid json", "utf8");
  const rev1 = await openHandle(root).listDetailed();

  // Corrupt the saved file so its origin can no longer be read.
  await writeFile(join(root, `${savedId}.json`), "{broken", "utf8");
  const rev2 = await openHandle(root).listDetailed();

  const degraded = compareLibraryOriginErrorLineage(rev1, rev2);
  assert.equal(degraded.changedProblems.length, 1);
  const changed = degraded.changedProblems[0];
  assert.equal(changed?.file, `${savedId}.json`);
  assert.equal(changed?.origin, undefined);
  assert.equal(changed?.previousOrigin, "saved");
  assert.equal(changed?.originKnown, false);
  assert.equal(changed?.originCertainty, "uncertain");
  assert.equal(changed?.previous.kind, "rejected");
  assert.equal(changed?.current.kind, "unreadable");

  assert.equal(degraded.unchangedProblems.length, 1);
  assert.equal(degraded.unchangedProblems[0]?.file, strayFile);
  assert.equal(degraded.unchangedProblems[0]?.id, undefined);
  assert.equal(degraded.unchangedProblems[0]?.origin, undefined);
  assert.equal(degraded.unchangedProblems[0]?.originKnown, false);
  assert.equal(degraded.unchangedProblems[0]?.originCertainty, "uncertain");

  // Restore saved file to readable state; recovery from unknown origin stays uncertain.
  await writeEnvelope(
    root,
    savedId,
    "saved",
    `name: ${NAME}\nversion: 1.0.0\n`,
  );
  const rev3 = await openHandle(root).listDetailed();
  const recovered = compareLibraryOriginErrorLineage(rev2, rev3);
  assert.equal(recovered.recoveries.length, 1);
  assert.equal(recovered.recoveries[0]?.id, savedId);
  assert.equal(recovered.recoveries[0]?.origin, "saved");
  assert.equal(recovered.recoveries[0]?.previousOrigin, undefined);
  assert.equal(recovered.recoveries[0]?.originCertainty, "uncertain");

  // A known origin conflict on the same storage identity must not match or recover.
  const conflictPrev = {
    entries: [],
    unreadable: [],
    rejected: [
      {
        file: `${savedId}.json`,
        origin: "saved",
        problems: [{ field: "version", line: 2, message: "Bad", fix: "Fix" }],
      },
    ],
  };
  const conflictCurr = {
    entries: [
      {
        id: savedId,
        origin: "imported",
        storedAt: STAMP,
        name: NAME,
        version: "1.0.0",
      },
    ],
    unreadable: [],
    rejected: [],
  };
  const conflict = compareLibraryOriginErrorLineage(conflictPrev, conflictCurr);
  assert.deepEqual(conflict.recoveries, []);
  assert.equal(conflict.noLongerReturned.length, 1);
  assert.equal(conflict.noLongerReturned[0]?.reason, "origin-mismatch");
});

test("reports missing listings as incomplete without mutating inputs", async (t) => {
  const root = await tempRoot(t);
  const savedId = beltId("saved", NAME);
  await writeEnvelope(root, savedId, "saved", `name: ${NAME}\nBAD: oops\n`);
  const listing = await openHandle(root).listDetailed();
  const frozen = structuredClone(listing);

  const missingPrev = compareLibraryOriginErrorLineage(undefined, listing);
  assert.equal(missingPrev.status, "incomplete");
  assert.deepEqual(missingPrev.missing, ["previous"]);
  assert.deepEqual(missingPrev.firstAppearances, []);
  assert.deepEqual(missingPrev.recoveries, []);
  assert.deepEqual(missingPrev.changedProblems, []);
  assert.deepEqual(missingPrev.unchangedProblems, []);
  assert.deepEqual(missingPrev.noLongerReturned, []);

  const missingCurr = compareLibraryOriginErrorLineage(listing, undefined);
  assert.equal(missingCurr.status, "incomplete");
  assert.deepEqual(missingCurr.missing, ["current"]);
  assert.deepEqual(missingCurr.noLongerReturned, []);

  const missingBoth = compareLibraryOriginErrorLineage(undefined, null);
  assert.equal(missingBoth.status, "incomplete");
  assert.deepEqual(missingBoth.missing, ["previous", "current"]);

  assert.deepEqual(listing, frozen);
});
