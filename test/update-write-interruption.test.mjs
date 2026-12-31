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
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function skill(name, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit,
  };
}

function baseBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [skill("site-check", COMMIT_A)],
    ...overrides,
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

async function setup(t, belt = baseBelt()) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "update-write-interruption-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary(libraryOptions(root));
  const initial = await library.put(JSON.stringify(belt, null, 2), "imported");
  assert.equal(initial.status, "stored");
  if (initial.status !== "stored") {
    throw new Error("Expected initial belt to be stored.");
  }

  const parsed = parse(initial.entry.text, initial.entry.origin);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error("Expected initial belt to parse.");
  }

  const offer = offerBeltUpdate(initial.entry, parsed.belt, [
    skill("link-audit", COMMIT_B),
  ]);
  assert.ok(offer);

  return { root, library, entry: initial.entry, belt: parsed.belt, offer };
}

function answer(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name === undefined ? {} : { name: [name] }),
  };
}

function assertUnknownOutcomeView(html, expectedName) {
  assert.match(html, /outcome is unknown/i);
  assert.match(html, /not retried/i);
  assert.match(html, /fresh .*offer/i);
  assert.doesNotMatch(html, /\bupdated\b|\bsaved\b/i);
  assert.match(html, new RegExp(`value="${expectedName}"`));
  assert.match(
    html,
    /type="submit" name="choice" value="update" formnovalidate disabled/,
  );
  const saveButton = html.match(
    /<button\b[^>]*name="choice" value="save-as-new"[^>]*>/,
  )?.[0];
  assert.ok(saveButton);
  assert.doesNotMatch(saveButton, /\bdisabled\b/);
  const cancelButton = html.match(
    /<button\b[^>]*name="choice" value="not-now"[^>]*>/,
  )?.[0];
  assert.ok(cancelButton);
  assert.doesNotMatch(cancelButton, /\bdisabled\b/);
}

test("update rejection before replacement keeps picker usable and leaves original unchanged", async (t) => {
  const { root, library, entry, belt, offer } = await setup(t);
  let replaceCalls = 0;
  let putCalls = 0;

  const failingLibrary = {
    get: (id) => library.get(id),
    put: async (...args) => {
      putCalls++;
      return library.put(...args);
    },
    replaceIfUnchanged: async () => {
      replaceCalls++;
      throw new Error("Simulated failure before replacement.");
    },
  };

  const submitted = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-copy"),
    failingLibrary,
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(submitted.requiresFreshOffer, true);
  assert.equal(replaceCalls, 1);
  assert.equal(putCalls, 0);

  const html = renderPage(submitted.view);
  assertUnknownOutcomeView(html, "sample-belt-copy");
  assert.doesNotMatch(html, /Simulated failure before replacement/);

  const reopened = openBeltLibrary(libraryOptions(root));
  const afterFailure = await reopened.get(entry.id);
  assert.ok(afterFailure);
  assert.equal(afterFailure.text, entry.text);
  assert.equal(afterFailure.version, "1.2.3");

  const blockedRetry = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-copy"),
    failingLibrary,
    { requiresFreshOffer: submitted.requiresFreshOffer },
  );
  assert.equal(blockedRetry.result.status, "changed");
  assert.equal(blockedRetry.requiresFreshOffer, true);
  assert.equal(replaceCalls, 1);
});

test("update rejection after lost acknowledgement cannot double-bump or overwrite a newer original", async (t) => {
  const { root, library, entry, belt, offer } = await setup(t);
  let replaceCalls = 0;

  const lostAckLibrary = {
    get: (id) => library.get(id),
    put: (...args) => library.put(...args),
    replaceIfUnchanged: async (...args) => {
      replaceCalls++;
      const stored = await library.replaceIfUnchanged(...args);
      assert.equal(stored.status, "stored");
      throw new Error("Simulated lost acknowledgement after replacement.");
    },
  };

  const submitted = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-backup"),
    lostAckLibrary,
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(submitted.requiresFreshOffer, true);
  assert.equal(replaceCalls, 1);
  assertUnknownOutcomeView(renderPage(submitted.view), "sample-belt-backup");

  const reopened = openBeltLibrary(libraryOptions(root));
  const current = await reopened.get(entry.id);
  assert.ok(current);
  assert.equal(current.version, "1.3.0");
  assert.equal(current.name, "sample-belt");

  const blockedRetry = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-backup"),
    reopened,
    { requiresFreshOffer: submitted.requiresFreshOffer },
  );
  assert.equal(blockedRetry.result.status, "changed");
  assert.equal(blockedRetry.requiresFreshOffer, true);

  const staleRetry = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-backup"),
    reopened,
  );
  assert.equal(staleRetry.result.status, "changed");
  assert.equal(staleRetry.requiresFreshOffer, true);

  const afterRetries = await reopened.get(entry.id);
  assert.ok(afterRetries);
  assert.equal(afterRetries.version, "1.3.0");
  assert.equal(afterRetries.text, current.text);

  // A newer edit made elsewhere must also never be overwritten by a blocked retry.
  const newerText = JSON.stringify(
    { ...belt, version: "1.4.0", description: "Edited elsewhere." },
    null,
    2,
  );
  const replaced = await reopened.replaceIfUnchanged(
    entry.id,
    current.text,
    newerText,
    entry.origin,
  );
  assert.equal(replaced.status, "stored");

  const afterNewer = await submitUpdateBelt(
    offer,
    belt,
    answer("update", "sample-belt-backup"),
    reopened,
    { requiresFreshOffer: submitted.requiresFreshOffer },
  );
  assert.equal(afterNewer.result.status, "changed");
  assert.equal((await reopened.get(entry.id))?.text, newerText);
});

test("save-as-new rejection before write keeps proposed name and requires fresh offer", async (t) => {
  const { root, library, entry, belt, offer } = await setup(t);
  let putCalls = 0;
  let replaceCalls = 0;

  const failingLibrary = {
    get: (id) => library.get(id),
    put: async () => {
      putCalls++;
      throw new Error("Simulated failure before save-as-new.");
    },
    replaceIfUnchanged: async (...args) => {
      replaceCalls++;
      return library.replaceIfUnchanged(...args);
    },
  };

  const submitted = await submitUpdateBelt(
    offer,
    belt,
    answer("save-as-new", "sample-belt-plus"),
    failingLibrary,
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(submitted.requiresFreshOffer, true);
  assert.equal(putCalls, 1);
  assert.equal(replaceCalls, 0);

  const html = renderPage(submitted.view);
  assertUnknownOutcomeView(html, "sample-belt-plus");
  assert.doesNotMatch(html, /Simulated failure before save-as-new/);

  const reopened = openBeltLibrary(libraryOptions(root));
  const listing = await reopened.list();
  assert.equal(listing.unreadable.length, 0);
  assert.equal(listing.entries.length, 1);
  assert.equal(listing.entries[0]?.id, entry.id);
  assert.equal((await reopened.get(entry.id))?.text, entry.text);
});

test("save-as-new rejection after lost acknowledgement cannot create a second copy on retry", async (t) => {
  const { root, library, entry, belt, offer } = await setup(t);
  let putCalls = 0;

  const lostAckLibrary = {
    get: (id) => library.get(id),
    put: async (...args) => {
      putCalls++;
      const stored = await library.put(...args);
      assert.equal(stored.status, "stored");
      throw new Error("Simulated lost acknowledgement after save-as-new.");
    },
    replaceIfUnchanged: (...args) => library.replaceIfUnchanged(...args),
  };

  const submitted = await submitUpdateBelt(
    offer,
    belt,
    answer("save-as-new", "sample-belt-plus"),
    lostAckLibrary,
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(submitted.requiresFreshOffer, true);
  assert.equal(putCalls, 1);
  assertUnknownOutcomeView(renderPage(submitted.view), "sample-belt-plus");

  const reopened = openBeltLibrary(libraryOptions(root));
  const beforeRetry = await reopened.list();
  assert.equal(beforeRetry.unreadable.length, 0);
  assert.equal(beforeRetry.entries.length, 2);
  const original = await reopened.get(entry.id);
  assert.ok(original);
  assert.equal(original.text, entry.text);
  assert.equal(original.version, "1.2.3");

  const retry = await submitUpdateBelt(
    offer,
    belt,
    answer("save-as-new", "sample-belt-plus"),
    reopened,
    { requiresFreshOffer: submitted.requiresFreshOffer },
  );
  assert.equal(retry.result.status, "name-taken");
  assert.equal(retry.requiresFreshOffer, true);
  const retryHtml = renderPage(retry.view);
  assert.match(retryHtml, /value="sample-belt-plus"/);
  assert.match(retryHtml, /already taken/i);
  assert.doesNotMatch(retryHtml, /\bupdated\b|\bsaved\b/i);

  const afterRetry = await reopened.list();
  assert.equal(afterRetry.unreadable.length, 0);
  assert.equal(afterRetry.entries.length, 2);
});

test("existing validation, collision, and cancellation outcomes remain unchanged", async (t) => {
  const { library, entry, belt, offer } = await setup(t);
  const existing = await library.put(
    JSON.stringify(baseBelt({ name: "existing-belt", version: "1.0.0" })),
    "saved",
  );
  assert.equal(existing.status, "stored");
  if (existing.status !== "stored") return;

  const invalid = await submitUpdateBelt(
    offer,
    belt,
    answer("save-as-new", "sample-belt"),
    library,
  );
  assert.equal(invalid.result.status, "invalid");
  assert.equal(invalid.requiresFreshOffer, false);
  assert.match(renderPage(invalid.view), /value="sample-belt"/);
  assert.match(renderPage(invalid.view), /must differ/i);

  const collision = await submitUpdateBelt(
    offer,
    belt,
    answer("save-as-new", "existing-belt"),
    library,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, false);
  assert.match(renderPage(collision.view), /value="existing-belt"/);
  assert.match(renderPage(collision.view), /already taken/i);
  assert.equal(
    (await library.get(existing.entry.id))?.text,
    existing.entry.text,
  );

  const cancelled = await submitUpdateBelt(
    offer,
    belt,
    answer("not-now", "ignored-name"),
    library,
  );
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(cancelled.requiresFreshOffer, false);
  assert.match(renderPage(cancelled.view), /Nothing was saved\./);
  assert.equal((await library.get(entry.id))?.text, entry.text);
});
