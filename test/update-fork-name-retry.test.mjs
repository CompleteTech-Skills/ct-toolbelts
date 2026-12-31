import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const PROPOSED_NAME = "sample-belt-fork";
const RETRY_NAME = "sample-belt-fork-2";

function skill(name, path = `skills/${name}`, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function toolServer(
  server = "site-tools",
  tools = [{ name: "check_links", fingerprint: FP_1 }],
  pkg = "npm:@example-org/site-tools@1.2.3",
) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools,
  };
}

function parse(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function libraryOptions(root) {
  return {
    root,
    read: (text, origin) => {
      const result = parse(text, origin);
      return result.ok
        ? {
            ok: true,
            belt: { name: result.belt.name, version: result.belt.version },
          }
        : result;
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
}

function answer(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name === undefined ? {} : { name: [name] }),
  };
}

async function setupCollision(t, label) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, `update-fork-name-retry-${label}-`));
  t.after(() => rm(root, { recursive: true, force: true }));

  const reviewerLibrary = openBeltLibrary(libraryOptions(root));
  const competingWriter = openBeltLibrary(libraryOptions(root));

  const originalItems = [
    skill("site-check", "skills/site-check", COMMIT_A),
    toolServer("site-tools", [{ name: "check_links", fingerprint: FP_1 }]),
  ];
  const originalBeltDoc = {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: originalItems,
  };

  const initialPut = await reviewerLibrary.put(
    JSON.stringify(originalBeltDoc, null, 2),
    "imported",
  );
  assert.equal(initialPut.status, "stored");
  if (initialPut.status !== "stored") {
    throw new Error("Expected initial belt to be stored");
  }

  const parsedOriginal = parse(initialPut.entry.text, initialPut.entry.origin);
  assert.equal(parsedOriginal.ok, true);
  if (!parsedOriginal.ok) {
    throw new Error("Expected initial belt to parse");
  }

  // Gains include a new tool on the existing server plus a new skill.
  const gained = [
    toolServer("site-tools", [{ name: "check_headers", fingerprint: FP_2 }]),
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ];
  const offer = offerBeltUpdate(initialPut.entry, parsedOriginal.belt, gained);
  assert.ok(offer);
  if (!offer) {
    throw new Error("Expected an update offer");
  }
  assert.deepEqual(offer.gained, ["site-tools/check_headers", "link-audit"]);
  assert.deepEqual(offer.conflicts, []);
  assert.equal(offer.nextVersion, "1.3.0");

  // While the update offer is visible, another writer claims the proposed name.
  const competingItems = [
    skill("release-notes", "skills/release-notes", COMMIT_C),
    toolServer(
      "other-tools",
      [{ name: "check_images", fingerprint: FP_3 }],
      "npm:@example-org/other-tools@2.0.0",
    ),
  ];
  const competingBeltDoc = {
    format_version: 1,
    name: PROPOSED_NAME,
    version: "2.0.0",
    description: "Competing entry saved by another writer.",
    license: "CC-BY-4.0",
    tasks: ["ship a release"],
    category: "testing-and-quality",
    items: competingItems,
  };

  const competingPut = await competingWriter.put(
    JSON.stringify(competingBeltDoc, null, 2),
    "saved",
  );
  assert.equal(competingPut.status, "stored");
  if (competingPut.status !== "stored") {
    throw new Error("Expected competing belt to be stored");
  }

  // Attempt save-as-new with the now-taken proposed name.
  const collision = await submitUpdateBelt(
    offer,
    parsedOriginal.belt,
    answer("save-as-new", PROPOSED_NAME),
    reviewerLibrary,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, false);

  const collisionHtml = renderPage(collision.view);
  assert.match(collisionHtml, new RegExp(`value="${PROPOSED_NAME}"`));
  assert.match(collisionHtml, /already taken/i);
  assert.doesNotMatch(collisionHtml, /\bupdated\b|\bsaved\b/i);

  // Both the original and competing entries remain completely intact.
  const originalAfterCollision = await reviewerLibrary.get(initialPut.entry.id);
  const competingAfterCollision = await reviewerLibrary.get(
    competingPut.entry.id,
  );
  assert.ok(originalAfterCollision);
  assert.ok(competingAfterCollision);
  assert.equal(originalAfterCollision.text, initialPut.entry.text);
  assert.equal(competingAfterCollision.text, competingPut.entry.text);
  const afterCollisionList = await reviewerLibrary.list();
  assert.deepEqual(afterCollisionList.unreadable, []);
  assert.equal(afterCollisionList.entries.length, 2);

  const expectedMergedItems = [
    skill("site-check", "skills/site-check", COMMIT_A),
    toolServer("site-tools", [
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_headers", fingerprint: FP_2 },
    ]),
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ];

  return {
    root,
    reviewerLibrary,
    originalEntry: initialPut.entry,
    originalBelt: parsedOriginal.belt,
    originalItems,
    competingEntry: competingPut.entry,
    competingItems,
    expectedMergedItems,
    offer,
    collision,
  };
}

function assertEntryPins(entry, expected) {
  assert.ok(entry);
  assert.equal(entry.name, expected.name);
  assert.equal(entry.origin, expected.origin);
  assert.equal(entry.version, expected.version);
  const parsed = parse(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.belt.items, expected.items);
}

test("after save-as-new name collision, retrying with a free name stores the fork and leaves original and competing entries intact", async (t) => {
  const ctx = await setupCollision(t, "retry");

  const retried = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("save-as-new", RETRY_NAME),
    ctx.reviewerLibrary,
    { requiresFreshOffer: ctx.collision.requiresFreshOffer },
  );
  assert.equal(retried.result.status, "saved");
  if (retried.result.status !== "saved") return;
  assert.equal(retried.requiresFreshOffer, false);
  assert.match(renderPage(retried.view), new RegExp(RETRY_NAME));

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 3);

  assertEntryPins(await reopened.get(ctx.originalEntry.id), {
    name: "sample-belt",
    origin: "imported",
    version: "1.2.3",
    items: ctx.originalItems,
  });
  assertEntryPins(await reopened.get(ctx.competingEntry.id), {
    name: PROPOSED_NAME,
    origin: "saved",
    version: "2.0.0",
    items: ctx.competingItems,
  });
  assertEntryPins(await reopened.get(retried.result.entry.id), {
    name: RETRY_NAME,
    origin: "saved",
    version: "1.0.0",
    items: ctx.expectedMergedItems,
  });
  assert.notEqual(retried.result.entry.id, ctx.originalEntry.id);
  assert.notEqual(retried.result.entry.id, ctx.competingEntry.id);
});

test("after save-as-new name collision, explicitly updating the original raises its version and leaves the competing entry intact", async (t) => {
  const ctx = await setupCollision(t, "update");

  const updated = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("update"),
    ctx.reviewerLibrary,
    { requiresFreshOffer: ctx.collision.requiresFreshOffer },
  );
  assert.equal(updated.result.status, "updated");
  if (updated.result.status !== "updated") return;
  assert.equal(updated.requiresFreshOffer, false);
  assert.equal(updated.result.entry.id, ctx.originalEntry.id);

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);

  assertEntryPins(await reopened.get(ctx.originalEntry.id), {
    name: "sample-belt",
    origin: "imported",
    version: "1.3.0",
    items: ctx.expectedMergedItems,
  });
  assertEntryPins(await reopened.get(ctx.competingEntry.id), {
    name: PROPOSED_NAME,
    origin: "saved",
    version: "2.0.0",
    items: ctx.competingItems,
  });
});

test("after save-as-new name collision, choosing not now leaves both original and competing entries intact", async (t) => {
  const ctx = await setupCollision(t, "not-now");

  const dismissed = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("not-now", PROPOSED_NAME),
    ctx.reviewerLibrary,
    { requiresFreshOffer: ctx.collision.requiresFreshOffer },
  );
  assert.equal(dismissed.result.status, "not-saved");
  assert.equal(dismissed.requiresFreshOffer, false);
  assert.match(renderPage(dismissed.view), /Nothing was saved\./);

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);

  assertEntryPins(await reopened.get(ctx.originalEntry.id), {
    name: "sample-belt",
    origin: "imported",
    version: "1.2.3",
    items: ctx.originalItems,
  });
  assertEntryPins(await reopened.get(ctx.competingEntry.id), {
    name: PROPOSED_NAME,
    origin: "saved",
    version: "2.0.0",
    items: ctx.competingItems,
  });
});
