import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import {
  readUpdateResultLibraryReceipt,
  refreshUpdateResultLibraryReceipt,
} from "../packages/picker/src/update-result-library-receipt.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIME = "2026-12-30T10:00:00.000Z";

function belt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "A sample belt.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
    ],
    ...overrides,
  };
}

const added = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example-org/sample-skills",
  path: "skills/link-audit",
  commit: COMMIT_B,
};

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "update-result-receipt-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let writes = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.parse(TIME) + writes++),
  });
  return { library };
}

async function setup(t) {
  const { library } = await sandbox(t);
  const originalBelt = belt();
  const stored = await library.put(
    JSON.stringify(originalBelt, null, 2),
    "imported",
  );
  assert.equal(stored.status, "stored");
  const offer = offerBeltUpdate(stored.entry, originalBelt, [added]);
  assert.ok(offer);
  return { library, originalBelt, offer };
}

test("update receipt confirms the original identity and version transition", async (t) => {
  const { library, originalBelt, offer } = await setup(t);
  const result = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "update" },
    library,
  });
  const receipt = await readUpdateResultLibraryReceipt(offer, result, library);

  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.result.status, "updated");
  assert.equal(receipt.result.entry.name, "sample-belt");
  assert.equal(receipt.original.name, "sample-belt");
  assert.equal(receipt.original.version, "1.2.3");
  assert.equal(receipt.current.version, "1.3.0");
  assert.equal(receipt.originalMatchesReviewedCopy, false);
});

test("save as new confirms both identities and original reviewed-copy match", async (t) => {
  const { library, originalBelt, offer } = await setup(t);
  const result = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "save-as-new", name: "sample-belt-plus" },
    library,
  });
  const receipt = await readUpdateResultLibraryReceipt(offer, result, library);

  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.result.status, "saved");
  assert.equal(receipt.current.name, "sample-belt-plus");
  assert.equal(receipt.current.version, "1.0.0");
  assert.equal(receipt.original.name, "sample-belt");
  assert.equal(receipt.original.version, "1.2.3");
  assert.equal(receipt.originalMatchesReviewedCopy, true);
});

test("conflict and cancellation are reported as no-write outcomes without reads", async (t) => {
  const { library, originalBelt, offer } = await setup(t);
  const conflictLibrary = {
    get: async () => {
      throw new Error("must not read a failed submission");
    },
    put: library.put,
    replaceIfUnchanged: async () => ({ status: "changed" }),
  };
  const conflict = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "update" },
    library: conflictLibrary,
  });
  const conflictReceipt = await readUpdateResultLibraryReceipt(
    offer,
    conflict,
    conflictLibrary,
  );
  assert.equal(conflictReceipt.status, "not-written");
  assert.equal(conflictReceipt.result.status, "changed");

  const cancelled = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "not-now" },
    library,
  });
  const cancelReceipt = await readUpdateResultLibraryReceipt(offer, cancelled, {
    get: async () => {
      throw new Error("must not read after cancellation");
    },
  });
  assert.equal(cancelReceipt.status, "not-written");
  assert.equal(cancelReceipt.result.status, "not-saved");
});

test("refresh rediscovers a completed write without submitting another write", async (t) => {
  const { library, originalBelt, offer } = await setup(t);
  const result = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "save-as-new", name: "sample-belt-plus" },
    library,
  });
  assert.equal(result.status, "saved");
  let firstRead = true;
  const delayed = {
    get: async (id) => {
      if (firstRead) {
        firstRead = false;
        return undefined;
      }
      return library.get(id);
    },
  };
  const pending = await readUpdateResultLibraryReceipt(offer, result, delayed);
  assert.equal(pending.status, "read-failed");
  assert.equal(pending.read, "missing");
  const refreshed = await refreshUpdateResultLibraryReceipt(
    offer,
    pending,
    delayed,
  );
  assert.equal(refreshed.status, "confirmed");
  assert.equal(refreshed.current.name, "sample-belt-plus");
});

test("reports an independent edit after a completed write", async (t) => {
  const { library, originalBelt, offer } = await setup(t);
  const result = await answerBeltUpdate({
    offer,
    belt: originalBelt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "updated");

  const externallyEdited = {
    ...result.entry,
    text: JSON.stringify(
      belt({ version: "1.4.0", description: "Edited independently." }),
      null,
      2,
    ),
    version: "1.4.0",
  };
  const receipt = await readUpdateResultLibraryReceipt(offer, result, {
    get: async () => externallyEdited,
  });
  assert.equal(receipt.status, "changed-after-write");
  assert.equal(receipt.result.status, "updated");
  assert.equal(receipt.current.version, "1.4.0");
});
