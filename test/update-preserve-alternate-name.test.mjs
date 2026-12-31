import assert from "node:assert/strict";
import test from "node:test";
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
const TIME = "2026-12-30T10:00:00.000Z";

function skill(name, path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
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
    items: [skill("site-check", "skills/site-check", COMMIT_A)],
    ...overrides,
  };
}

function createFakeLibrary(initialEntries = []) {
  const entries = new Map();
  let putCalls = 0;
  let replaceCalls = 0;
  let seq = 0;

  for (const item of initialEntries) {
    const id = item.id ?? `id-${++seq}`;
    entries.set(id, {
      id,
      origin: item.origin ?? "imported",
      storedAt: item.storedAt ?? TIME,
      name: item.belt.name,
      version: item.belt.version,
      text: JSON.stringify(item.belt, null, 2),
    });
  }

  return {
    entries,
    get putCalls() {
      return putCalls;
    },
    get replaceCalls() {
      return replaceCalls;
    },
    async get(id) {
      const entry = entries.get(id);
      return entry ? { ...entry } : undefined;
    },
    async put(text, origin, options = {}) {
      putCalls++;
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const existing = [...entries.values()].find(
        (entry) => entry.name === parsed.belt.name,
      );
      if (existing && !options.replace) {
        return { status: "exists" };
      }
      const id = existing ? existing.id : `id-${++seq}`;
      const entry = {
        id,
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(id, entry);
      return { status: "stored", entry: { ...entry } };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      replaceCalls++;
      const current = entries.get(id);
      if (!current || current.text !== expectedText) {
        return { status: "changed" };
      }
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const collision = [...entries.values()].find(
        (entry) => entry.name === parsed.belt.name && entry.id !== id,
      );
      if (collision) {
        return { status: "exists" };
      }
      const entry = {
        id,
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(id, entry);
      return { status: "stored", entry: { ...entry } };
    },
  };
}

function setupChangedOriginal(initialEntries = []) {
  const belt = baseBelt();
  const library = createFakeLibrary([
    { belt, origin: "imported" },
    ...initialEntries,
  ]);
  const entry = [...library.entries.values()][0];
  const offer = offerBeltUpdate(entry, belt, [
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ]);
  assert.ok(offer);

  const newerBelt = baseBelt({
    version: "1.4.0",
    description: "Edited elsewhere while offer was open.",
    items: [
      skill("site-check", "skills/site-check", COMMIT_A),
      skill("speed-check", "skills/speed-check", COMMIT_C),
    ],
  });
  const newerText = JSON.stringify(newerBelt, null, 2);
  library.entries.set(entry.id, {
    ...entry,
    version: newerBelt.version,
    text: newerText,
  });

  return { belt, entry, offer, library, newerBelt, newerText };
}

function assertConflictView(html, expectedName) {
  assert.match(html, new RegExp(`name="name" value="${expectedName}"`));
  assert.match(html, /changed during review/i);
  assert.match(html, /fresh .*offer/i);
  assert.match(
    html,
    /<button[^>]*type="submit"[^>]*name="choice" value="update"[^>]*disabled/,
  );
  const saveButton = html.match(
    /<button[^>]*type="submit"[^>]*name="choice" value="save-as-new"[^>]*>/,
  )?.[0];
  assert.ok(saveButton);
  assert.doesNotMatch(saveButton, /\bdisabled\b/);
  assert.doesNotMatch(html, /\bupdated\b|\bsaved\b/i);
}

test("first conflict and blocked retry preserve typed Save as new name, then deliberate save creates fork", async () => {
  const { belt, entry, offer, library, newerText } = setupChangedOriginal();
  const altName = "sample-belt-fork";

  const firstAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
      name: [altName],
    },
    library,
  );

  assert.equal(firstAttempt.result.status, "changed");
  assert.equal(firstAttempt.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal(library.putCalls, 0);
  assert.equal((await library.get(entry.id))?.text, newerText);
  assertConflictView(renderPage(firstAttempt.view), altName);

  const retryAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
      name: [altName],
    },
    library,
    { requiresFreshOffer: firstAttempt.requiresFreshOffer },
  );

  assert.equal(retryAttempt.result.status, "changed");
  assert.equal(retryAttempt.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal(library.putCalls, 0);
  assert.equal((await library.get(entry.id))?.text, newerText);
  assertConflictView(renderPage(retryAttempt.view), altName);

  const savedAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: [altName],
    },
    library,
    { requiresFreshOffer: retryAttempt.requiresFreshOffer },
  );

  assert.equal(savedAttempt.result.status, "saved");
  if (savedAttempt.result.status !== "saved") return;
  assert.equal(savedAttempt.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal(library.putCalls, 1);

  const originalAfter = await library.get(entry.id);
  assert.ok(originalAfter);
  assert.equal(originalAfter.version, "1.4.0");
  assert.equal(originalAfter.text, newerText);

  const fork = await library.get(savedAttempt.result.entry.id);
  assert.ok(fork);
  assert.notEqual(fork.id, entry.id);
  assert.equal(fork.name, altName);
  assert.equal(fork.version, "1.0.0");
  assert.equal(fork.origin, "saved");

  const parsedFork = readBelt(fork.text, "local");
  assert.equal(parsedFork.ok, true);
  if (!parsedFork.ok) return;
  assert.deepEqual(parsedFork.belt.items.map((item) => item.name).sort(), [
    "link-audit",
    "site-check",
  ]);

  const savedHtml = renderPage(savedAttempt.view);
  assert.match(savedHtml, /saved as/i);
  assert.match(savedHtml, /sample-belt-fork/);
  assert.match(savedHtml, /name="name" value=""/);
  assert.match(
    savedHtml,
    /<button[^>]*type="submit"[^>]*name="choice" value="update"[^>]*disabled/,
  );
});

test("first conflict escapes special characters when preserving the typed name", async () => {
  const { belt, offer, library } = setupChangedOriginal();

  const attempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
      name: ['my"fork<1>'],
    },
    library,
  );

  assert.equal(attempt.result.status, "changed");
  assert.equal(attempt.requiresFreshOffer, true);
  const html = renderPage(attempt.view);
  assert.match(html, /name="name" value="my&quot;fork&lt;1&gt;"/);
  assert.doesNotMatch(html, /my"fork<1>/);
});

test("name collision after conflict preserves the typed name and keeps update disabled", async () => {
  const existing = baseBelt({ name: "existing-belt", version: "1.0.0" });
  const { belt, entry, offer, library, newerText } = setupChangedOriginal([
    { belt: existing, origin: "saved" },
  ]);

  const firstAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
      name: ["existing-belt"],
    },
    library,
  );
  assert.equal(firstAttempt.result.status, "changed");
  assert.equal(firstAttempt.requiresFreshOffer, true);
  assertConflictView(renderPage(firstAttempt.view), "existing-belt");

  const collision = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["existing-belt"],
    },
    library,
    { requiresFreshOffer: firstAttempt.requiresFreshOffer },
  );

  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, true);
  const html = renderPage(collision.view);
  assert.match(html, /name="name" value="existing-belt"/);
  assert.match(html, /already taken/i);
  assert.match(
    html,
    /<button[^>]*type="submit"[^>]*name="choice" value="update"[^>]*disabled/,
  );
  assert.equal((await library.get(entry.id))?.text, newerText);
  assert.equal(library.entries.size, 2);
});

test("dismissal after a conflict writes nothing and leaves the newer original intact", async () => {
  const { belt, entry, offer, library, newerText } = setupChangedOriginal();

  const firstAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
      name: ["sample-belt-fork"],
    },
    library,
  );
  assert.equal(firstAttempt.result.status, "changed");
  assert.equal(firstAttempt.requiresFreshOffer, true);
  assertConflictView(renderPage(firstAttempt.view), "sample-belt-fork");

  const dismissed = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["not-now"],
      name: ["sample-belt-fork"],
    },
    library,
    { requiresFreshOffer: firstAttempt.requiresFreshOffer },
  );

  assert.equal(dismissed.result.status, "not-saved");
  assert.equal(dismissed.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal(library.putCalls, 0);
  assert.equal(library.entries.size, 1);
  assert.equal((await library.get(entry.id))?.text, newerText);

  const html = renderPage(dismissed.view);
  assert.match(html, /Nothing was saved\./);
  assert.doesNotMatch(html, /\bupdated\b/i);
});
