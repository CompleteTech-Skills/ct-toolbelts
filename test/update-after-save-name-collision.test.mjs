import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
} from "../packages/picker/src/update-belt-screen.ts";
import { readUpdateResultLibraryReceipt } from "../packages/picker/src/update-result-library-receipt.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const COLLIDING_NAME = "sample-belt-copy";

function skill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function toolServer(
  tools,
  server = "site-tools",
  pkg = "npm:@example-org/site-tools@1.2.3",
) {
  return { kind: "tool", server, package: pkg, tools };
}

function parse(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function libraryOptions(root) {
  return {
    root,
    read: (text, origin) => {
      const parsed = parse(text, origin);
      return parsed.ok
        ? {
            ok: true,
            belt: { name: parsed.belt.name, version: parsed.belt.version },
          }
        : parsed;
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
}

function answer(choice, name = "") {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    name: [name],
  };
}

function readEntry(entry) {
  assert.ok(entry);
  const parsed = parse(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return null;
  return parsed.belt;
}

async function setup(t, label) {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), `update-name-collision-${label}-`),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary(libraryOptions(root));
  const secondHandle = openBeltLibrary(libraryOptions(root));

  const originalDoc = {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      skill("site-check", "skills/site-check", COMMIT_A),
      toolServer([{ name: "check_links", fingerprint: FP_1 }]),
    ],
  };
  const originalPut = await library.put(
    JSON.stringify(originalDoc, null, 2),
    "imported",
  );
  assert.equal(originalPut.status, "stored");
  if (originalPut.status !== "stored")
    throw new Error("Expected original belt to be stored");
  const originalBelt = readEntry(originalPut.entry);
  assert.ok(originalBelt);

  const offer = offerBeltUpdate(originalPut.entry, originalBelt, [
    toolServer([{ name: "check_headers", fingerprint: FP_2 }]),
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ]);
  assert.ok(offer);
  if (!offer) throw new Error("Expected update offer");
  assert.deepEqual(offer.gained, ["site-tools/check_headers", "link-audit"]);
  assert.equal(offer.nextVersion, "1.3.0");

  const competingDoc = {
    format_version: 1,
    name: COLLIDING_NAME,
    version: "2.0.0",
    description: "Independent competing belt.",
    license: "CC-BY-4.0",
    tasks: ["ship a release"],
    category: "testing-and-quality",
    items: [
      skill("release-notes", "skills/release-notes", COMMIT_C),
      toolServer(
        [{ name: "check_images", fingerprint: FP_3 }],
        "other-tools",
        "npm:@example-org/other-tools@2.0.0",
      ),
    ],
  };
  const competingPut = await secondHandle.put(
    JSON.stringify(competingDoc, null, 2),
    "saved",
  );
  assert.equal(competingPut.status, "stored");
  if (competingPut.status !== "stored")
    throw new Error("Expected competing belt to be stored");

  const collision = await submitUpdateBelt(
    offer,
    originalBelt,
    answer("save-as-new", COLLIDING_NAME),
    library,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, false);

  return {
    root,
    library,
    secondHandle,
    original: originalPut.entry,
    originalBelt,
    originalItems: originalDoc.items,
    competing: competingPut.entry,
    competingItems: competingDoc.items,
    offer,
    collision,
  };
}

test("a save-as-new collision can be followed by choosing Update, with a receipt matching reopened contents", async (t) => {
  const ctx = await setup(t, "update-after-collision");
  const submission = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("update"),
    ctx.library,
    { requiresFreshOffer: ctx.collision.requiresFreshOffer },
  );
  assert.equal(submission.result.status, "updated");
  assert.equal(submission.requiresFreshOffer, false);
  assert.equal(submission.result.entry.id, ctx.original.id);

  const receipt = await readUpdateResultLibraryReceipt(
    ctx.offer,
    submission.result,
    ctx.library,
  );
  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.current.id, ctx.original.id);
  assert.equal(receipt.current.name, "sample-belt");
  assert.equal(receipt.current.version, "1.3.0");
  assert.equal(receipt.originalMatchesReviewedCopy, false);

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);
  const original = readEntry(await reopened.get(ctx.original.id));
  const competing = readEntry(await reopened.get(ctx.competing.id));
  assert.equal(original.name, "sample-belt");
  assert.equal(original.version, "1.3.0");
  assert.deepEqual(original.items, [
    ctx.originalItems[0],
    toolServer([
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_headers", fingerprint: FP_2 },
    ]),
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ]);
  assert.equal(competing.name, COLLIDING_NAME);
  assert.equal(competing.version, "2.0.0");
  assert.deepEqual(competing.items, ctx.competingItems);
  assert.deepEqual(receipt.current, await reopened.get(ctx.original.id));
  assert.equal((await reopened.get(ctx.competing.id)).text, ctx.competing.text);
});

test("a revision after the collision makes the changed Update choice stale and preserves both newer records", async (t) => {
  const ctx = await setup(t, "stale-update-after-collision");
  const revisedOriginalDoc = {
    ...ctx.originalBelt,
    version: "1.4.0",
    description: "Revised by a second library handle during review.",
    items: [
      ...ctx.originalItems,
      skill("second-review", "skills/second-review", COMMIT_C),
    ],
  };
  const revision = await ctx.secondHandle.replaceIfUnchanged(
    ctx.original.id,
    ctx.original.text,
    JSON.stringify(revisedOriginalDoc, null, 2),
    "imported",
  );
  assert.equal(revision.status, "stored");
  if (revision.status !== "stored")
    throw new Error("Expected second handle revision");

  const stale = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("update"),
    ctx.library,
    { requiresFreshOffer: ctx.collision.requiresFreshOffer },
  );
  assert.equal(stale.result.status, "changed");
  assert.equal(stale.requiresFreshOffer, true);
  assert.match(stale.view.announcement, /changed during review/i);
  const receipt = await readUpdateResultLibraryReceipt(
    ctx.offer,
    stale.result,
    ctx.library,
  );
  assert.deepEqual(receipt, {
    status: "not-written",
    result: { status: "changed" },
  });

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);
  const originalEntry = await reopened.get(ctx.original.id);
  const competingEntry = await reopened.get(ctx.competing.id);
  const original = readEntry(originalEntry);
  const competing = readEntry(competingEntry);
  assert.equal(original.name, "sample-belt");
  assert.equal(original.version, "1.4.0");
  assert.deepEqual(original.items, revisedOriginalDoc.items);
  assert.equal(competing.name, COLLIDING_NAME);
  assert.equal(competing.version, "2.0.0");
  assert.deepEqual(competing.items, ctx.competingItems);
  assert.equal(originalEntry.text, revision.entry.text);
  assert.equal(competingEntry.text, ctx.competing.text);
});
