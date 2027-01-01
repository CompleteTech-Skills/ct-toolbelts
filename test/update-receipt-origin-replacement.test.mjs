import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";
import {
  UPDATE_RECEIPT_REFRESH_ACTION,
  refreshUpdateReceiptRecoveryView,
  updateReceiptRecoveryView,
} from "../packages/picker/src/update-receipt-recovery-view.ts";
import {
  readUpdateResultLibraryReceipt,
  refreshUpdateResultLibraryReceipt,
} from "../packages/picker/src/update-result-library-receipt.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const START_TIME = Date.parse("2026-12-30T10:00:00.000Z");

function skill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

const baseSkill = skill("site-check", "skills/site-check", COMMIT_A);
const sharedExtraSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
const forkOnlySkill = skill("form-audit", "skills/form-audit", COMMIT_C);

function makeBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [baseSkill],
    ...overrides,
  };
}

function readForOrigin(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function parseEntry(entry) {
  const parsed = readForOrigin(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

function assertEntryState(entry, expected) {
  assert.ok(entry);
  assert.equal(entry.id, expected.id);
  assert.equal(entry.name, expected.name);
  assert.equal(entry.origin, expected.origin);
  assert.equal(entry.version, expected.version);
  const parsed = parseEntry(entry);
  assert.equal(parsed.name, expected.name);
  assert.equal(parsed.version, expected.version);
  assert.deepEqual(parsed.items, expected.items);
}

async function openTempLibrary(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `update-receipt-origin-${label}-`));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: readForOrigin,
      now: () => new Date(START_TIME + tick++),
    });
  return { root, open, library: open() };
}

async function seedSameNameTwins(library) {
  const initialBelt = makeBelt();
  const initialText = JSON.stringify(initialBelt, null, 2);
  const importedPut = await library.put(initialText, "imported");
  const savedPut = await library.put(initialText, "saved");
  assert.equal(importedPut.status, "stored");
  assert.equal(savedPut.status, "stored");
  assert.notEqual(importedPut.entry.id, savedPut.entry.id);
  assert.equal(importedPut.entry.name, savedPut.entry.name);
  assert.equal(importedPut.entry.version, savedPut.entry.version);
  assert.equal(importedPut.entry.text, savedPut.entry.text);
  assert.equal(importedPut.entry.origin, "imported");
  assert.equal(savedPut.entry.origin, "saved");
  return {
    initialBelt,
    initialText,
    imported: importedPut.entry,
    saved: savedPut.entry,
  };
}

function readOnlyLibrary(get) {
  return {
    get,
    put: async () => {
      throw new Error("receipt refresh must never call put");
    },
    replaceIfUnchanged: async () => {
      throw new Error("receipt refresh must never call replaceIfUnchanged");
    },
  };
}

test("save-as-new fork and separate original update keep distinct receipts, tolerate fork replacement, and recover after failed refresh", async (t) => {
  const { open, library } = await openTempLibrary(t, "imported-target");
  const { initialBelt, initialText, imported, saved } =
    await seedSameNameTwins(library);
  const forkName = "sample-belt-fork";
  const sharedItems = [baseSkill, sharedExtraSkill];
  const replacedForkItems = [baseSkill, sharedExtraSkill, forkOnlySkill];

  // 1. Offer update on the imported original and save as a new fork with explicit synthetic form values.
  const saveOffer = offerBeltUpdate(imported, initialBelt, [sharedExtraSkill]);
  assert.ok(saveOffer);
  assert.equal(saveOffer.entry.id, imported.id);
  assert.equal(saveOffer.nextVersion, "1.3.0");
  assert.deepEqual(saveOffer.gained, ["link-audit"]);

  const saveFormHtml = renderPage(updateBeltView(saveOffer));
  assert.match(saveFormHtml, /name="choice" value="save-as-new"/);
  assert.match(saveFormHtml, /name="choice" value="update"/);

  const saveSubmission = await submitUpdateBelt(
    saveOffer,
    initialBelt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: [forkName],
    },
    library,
  );
  assert.equal(saveSubmission.result.status, "saved");
  assert.equal(saveSubmission.requiresFreshOffer, false);
  const fork = saveSubmission.result.entry;
  assert.notEqual(fork.id, imported.id);
  assert.notEqual(fork.id, saved.id);
  assertEntryState(fork, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.0.0",
    items: sharedItems,
  });

  // Both same-name twins remain unchanged immediately after saving the fork.
  assert.equal((await library.get(imported.id))?.text, initialText);
  assert.equal((await library.get(saved.id))?.text, initialText);

  // 2. Separately offer and apply the same extra item to the intended imported original.
  const currentOriginal = await library.get(imported.id);
  assert.ok(currentOriginal);
  const updateOffer = offerBeltUpdate(
    currentOriginal,
    parseEntry(currentOriginal),
    [sharedExtraSkill],
  );
  assert.ok(updateOffer);
  assert.equal(updateOffer.entry.id, imported.id);
  assert.equal(updateOffer.nextVersion, "1.3.0");
  assert.deepEqual(updateOffer.gained, ["link-audit"]);

  const updateSubmission = await submitUpdateBelt(
    updateOffer,
    parseEntry(currentOriginal),
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
  );
  assert.equal(updateSubmission.result.status, "updated");
  assert.equal(updateSubmission.requiresFreshOffer, false);
  const updatedOriginal = updateSubmission.result.entry;
  assertEntryState(updatedOriginal, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });

  // 3. Read and refresh each receipt after the second write.
  const reader = readOnlyLibrary((id) => library.get(id));

  const forkReceipt = await readUpdateResultLibraryReceipt(
    saveOffer,
    saveSubmission.result,
    reader,
  );
  assert.equal(forkReceipt.status, "confirmed");
  assert.equal(forkReceipt.originalMissing, false);
  assert.equal(forkReceipt.originalMatchesReviewedCopy, false);
  assert.deepEqual(forkReceipt.original, {
    name: "sample-belt",
    version: "1.2.3",
  });
  assertEntryState(forkReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.0.0",
    items: sharedItems,
  });
  const forkReceiptHtml = renderPage(updateReceiptRecoveryView(forkReceipt));
  assert.match(
    forkReceiptHtml,
    /Saved &quot;sample-belt-fork&quot; version 1\.0\.0/,
  );
  assert.match(
    forkReceiptHtml,
    /Original &quot;sample-belt&quot; version 1\.2\.3 changed after review/,
  );
  assert.doesNotMatch(forkReceiptHtml, /Refresh library status/);

  const originalReceipt = await readUpdateResultLibraryReceipt(
    updateOffer,
    updateSubmission.result,
    reader,
  );
  assert.equal(originalReceipt.status, "confirmed");
  assert.equal(originalReceipt.originalMissing, false);
  assert.equal(originalReceipt.originalMatchesReviewedCopy, false);
  assert.deepEqual(originalReceipt.original, {
    name: "sample-belt",
    version: "1.2.3",
  });
  assertEntryState(originalReceipt.current, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });
  const originalReceiptHtml = renderPage(
    updateReceiptRecoveryView(originalReceipt),
  );
  assert.match(
    originalReceiptHtml,
    /Saved &quot;sample-belt&quot; version 1\.3\.0/,
  );
  assert.doesNotMatch(originalReceiptHtml, /Refresh library status/);

  // Refresh both receipts explicitly against the live library (via read-only handle).
  const refreshedForkReceipt = await refreshUpdateResultLibraryReceipt(
    saveOffer,
    forkReceipt,
    reader,
  );
  assert.equal(refreshedForkReceipt.status, "confirmed");
  assert.equal(refreshedForkReceipt.originalMatchesReviewedCopy, false);
  assertEntryState(refreshedForkReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.0.0",
    items: sharedItems,
  });

  const refreshedOriginalReceipt = await refreshUpdateResultLibraryReceipt(
    updateOffer,
    originalReceipt,
    reader,
  );
  assert.equal(refreshedOriginalReceipt.status, "confirmed");
  assertEntryState(refreshedOriginalReceipt.current, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });

  // The untouched saved twin is unchanged.
  const untouchedTwin = await library.get(saved.id);
  assert.equal(untouchedTwin?.text, initialText);
  assertEntryState(untouchedTwin, {
    id: saved.id,
    name: "sample-belt",
    origin: "saved",
    version: "1.2.3",
    items: [baseSkill],
  });

  // 4. Later replace just the fork via a subsequent update on the fork.
  const forkBeforeReplace = await library.get(fork.id);
  assert.ok(forkBeforeReplace);
  const forkReplaceOffer = offerBeltUpdate(
    forkBeforeReplace,
    parseEntry(forkBeforeReplace),
    [forkOnlySkill],
  );
  assert.ok(forkReplaceOffer);
  assert.equal(forkReplaceOffer.entry.id, fork.id);
  assert.equal(forkReplaceOffer.nextVersion, "1.1.0");
  assert.deepEqual(forkReplaceOffer.gained, ["form-audit"]);

  const forkReplaceSubmission = await submitUpdateBelt(
    forkReplaceOffer,
    parseEntry(forkBeforeReplace),
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
  );
  assert.equal(forkReplaceSubmission.result.status, "updated");
  assertEntryState(forkReplaceSubmission.result.entry, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });

  // Old fork save receipt now reports changed-after-write with the replaced fork state.
  const staleForkReceipt = await readUpdateResultLibraryReceipt(
    saveOffer,
    saveSubmission.result,
    reader,
  );
  assert.equal(staleForkReceipt.status, "changed-after-write");
  assert.equal(staleForkReceipt.originalMatchesReviewedCopy, false);
  assert.equal(staleForkReceipt.originalMissing, false);
  assertEntryState(staleForkReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });
  const staleForkHtml = renderPage(updateReceiptRecoveryView(staleForkReceipt));
  assert.match(staleForkHtml, /Belt changed after writing/);
  assert.match(
    staleForkHtml,
    /Original &quot;sample-belt&quot; version 1\.2\.3 changed after review/,
  );
  assert.match(staleForkHtml, new RegExp(UPDATE_RECEIPT_REFRESH_ACTION));

  // New fork replacement receipt is confirmed; original receipt stays confirmed; untouched twin stays unchanged.
  const forkReplaceReceipt = await readUpdateResultLibraryReceipt(
    forkReplaceOffer,
    forkReplaceSubmission.result,
    reader,
  );
  assert.equal(forkReplaceReceipt.status, "confirmed");
  assertEntryState(forkReplaceReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });

  const originalAfterForkReplace = await readUpdateResultLibraryReceipt(
    updateOffer,
    updateSubmission.result,
    reader,
  );
  assert.equal(originalAfterForkReplace.status, "confirmed");
  assertEntryState(originalAfterForkReplace.current, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });
  assert.equal((await library.get(saved.id))?.text, initialText);

  // 5. Failed refresh (read error and missing entry) followed by read-only recovery.
  const failingErrorReader = readOnlyLibrary(async () => {
    throw new Error("simulated temporary read failure");
  });
  const failedForkRefresh = await refreshUpdateReceiptRecoveryView(
    saveOffer,
    staleForkReceipt,
    failingErrorReader,
  );
  assert.equal(failedForkRefresh.receipt.status, "read-failed");
  assert.equal(failedForkRefresh.receipt.read, "error");
  const failedForkHtml = renderPage(failedForkRefresh.view);
  assert.match(failedForkHtml, /Could not confirm belt write/);
  assert.match(failedForkHtml, /read failed/);
  assert.match(failedForkHtml, new RegExp(UPDATE_RECEIPT_REFRESH_ACTION));

  const missingReader = readOnlyLibrary(async () => undefined);
  const failedOriginalRead = await readUpdateResultLibraryReceipt(
    updateOffer,
    updateSubmission.result,
    missingReader,
  );
  assert.equal(failedOriginalRead.status, "read-failed");
  assert.equal(failedOriginalRead.read, "missing");
  const failedOriginalHtml = renderPage(
    updateReceiptRecoveryView(failedOriginalRead),
  );
  assert.match(failedOriginalHtml, /found no entry/);
  assert.match(failedOriginalHtml, new RegExp(UPDATE_RECEIPT_REFRESH_ACTION));

  // Recover both through a fresh library handle with zero writes.
  const reopened = open();
  const reopenedReader = readOnlyLibrary((id) => reopened.get(id));

  const recoveredFork = await refreshUpdateReceiptRecoveryView(
    saveOffer,
    failedForkRefresh.receipt,
    reopenedReader,
  );
  assert.equal(recoveredFork.receipt.status, "changed-after-write");
  assert.equal(recoveredFork.receipt.originalMatchesReviewedCopy, false);
  assertEntryState(recoveredFork.receipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });

  const recoveredForkReplace = await readUpdateResultLibraryReceipt(
    forkReplaceOffer,
    forkReplaceSubmission.result,
    reopenedReader,
  );
  assert.equal(recoveredForkReplace.status, "confirmed");
  assertEntryState(recoveredForkReplace.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });

  const recoveredOriginal = await refreshUpdateReceiptRecoveryView(
    updateOffer,
    failedOriginalRead,
    reopenedReader,
  );
  assert.equal(recoveredOriginal.receipt.status, "confirmed");
  assertEntryState(recoveredOriginal.receipt.current, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });
  assert.match(
    renderPage(recoveredOriginal.view),
    /Saved &quot;sample-belt&quot; version 1\.3\.0/,
  );

  // Confirm persisted library contents contain only the three distinct entries.
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 3);
  const byId = new Map(listed.entries.map((entry) => [entry.id, entry]));
  assertEntryState(byId.get(imported.id), {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: sharedItems,
  });
  assertEntryState(byId.get(saved.id), {
    id: saved.id,
    name: "sample-belt",
    origin: "saved",
    version: "1.2.3",
    items: [baseSkill],
  });
  assert.equal(byId.get(saved.id)?.text, initialText);
  assertEntryState(byId.get(fork.id), {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.1.0",
    items: replacedForkItems,
  });
});

test("origin order is symmetric when the saved twin is the intended original", async (t) => {
  const { library } = await openTempLibrary(t, "saved-target");
  const { initialBelt, initialText, imported, saved } =
    await seedSameNameTwins(library);
  const forkName = "sample-belt-saved-fork";
  const sharedItems = [baseSkill, sharedExtraSkill];
  const replacedForkItems = [baseSkill, sharedExtraSkill, forkOnlySkill];

  const saveOffer = offerBeltUpdate(saved, initialBelt, [sharedExtraSkill]);
  assert.ok(saveOffer);
  const saveSubmission = await submitUpdateBelt(
    saveOffer,
    initialBelt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: [forkName],
    },
    library,
  );
  assert.equal(saveSubmission.result.status, "saved");
  const fork = saveSubmission.result.entry;

  const savedBeforeUpdate = await library.get(saved.id);
  assert.ok(savedBeforeUpdate);
  const updateOffer = offerBeltUpdate(
    savedBeforeUpdate,
    parseEntry(savedBeforeUpdate),
    [sharedExtraSkill],
  );
  assert.ok(updateOffer);
  const updateSubmission = await submitUpdateBelt(
    updateOffer,
    parseEntry(savedBeforeUpdate),
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
  );
  assert.equal(updateSubmission.result.status, "updated");

  const reader = readOnlyLibrary((id) => library.get(id));
  const forkReceipt = await readUpdateResultLibraryReceipt(
    saveOffer,
    saveSubmission.result,
    reader,
  );
  const originalReceipt = await readUpdateResultLibraryReceipt(
    updateOffer,
    updateSubmission.result,
    reader,
  );
  assert.equal(forkReceipt.status, "confirmed");
  assert.equal(forkReceipt.originalMatchesReviewedCopy, false);
  assertEntryState(forkReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "1.0.0",
    items: sharedItems,
  });
  assert.equal(originalReceipt.status, "confirmed");
  assertEntryState(originalReceipt.current, {
    id: saved.id,
    name: "sample-belt",
    origin: "saved",
    version: "1.3.0",
    items: sharedItems,
  });

  // Replace only the fork using replaceIfUnchanged directly.
  const replacementText = JSON.stringify(
    makeBelt({
      name: forkName,
      version: "2.0.0",
      items: replacedForkItems,
    }),
    null,
    2,
  );
  const replaced = await library.replaceIfUnchanged(
    fork.id,
    fork.text,
    replacementText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const afterReplaceForkReceipt = await refreshUpdateResultLibraryReceipt(
    saveOffer,
    forkReceipt,
    reader,
  );
  assert.equal(afterReplaceForkReceipt.status, "changed-after-write");
  assertEntryState(afterReplaceForkReceipt.current, {
    id: fork.id,
    name: forkName,
    origin: "saved",
    version: "2.0.0",
    items: replacedForkItems,
  });

  // Untouched imported twin remains exact.
  const importedAfter = await library.get(imported.id);
  assert.equal(importedAfter?.text, initialText);
  assertEntryState(importedAfter, {
    id: imported.id,
    name: "sample-belt",
    origin: "imported",
    version: "1.2.3",
    items: [baseSkill],
  });
});

test("dismissed and rejected synthetic form answers produce not-written receipts without library reads", async (t) => {
  const { library } = await openTempLibrary(t, "no-write");
  const { initialBelt, initialText, imported, saved } =
    await seedSameNameTwins(library);
  const offer = offerBeltUpdate(imported, initialBelt, [sharedExtraSkill]);
  assert.ok(offer);

  const noReadLibrary = readOnlyLibrary(async () => {
    throw new Error("must not read library for unwritten outcomes");
  });

  for (const values of [
    { action: [UPDATE_BELT_ACTION], choice: ["not-now"] },
    { action: ["wrong-action"], choice: ["update"] },
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt"],
    },
  ]) {
    const submitted = await submitUpdateBelt(
      offer,
      initialBelt,
      values,
      library,
    );
    const receipt = await readUpdateResultLibraryReceipt(
      offer,
      submitted.result,
      noReadLibrary,
    );
    assert.equal(receipt.status, "not-written");
    assert.match(
      renderPage(updateReceiptRecoveryView(receipt)),
      /No belt was written/,
    );
  }

  assert.equal((await library.get(imported.id))?.text, initialText);
  assert.equal((await library.get(saved.id))?.text, initialText);
});
