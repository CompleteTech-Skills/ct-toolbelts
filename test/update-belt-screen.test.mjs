import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltAnswer,
  updateBeltView,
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

function makeOffer(
  belt = baseBelt(),
  added = [skill("link-audit", "skills/link-audit", COMMIT_B)],
) {
  const library = createFakeLibrary([{ belt, origin: "imported" }]);
  const entry = [...library.entries.values()][0];
  const offer = offerBeltUpdate(entry, belt, added);
  assert.ok(offer);
  return { belt, entry, offer, library };
}

test("renders original name, current and proposed versions, gains, conflicts, and separate actions", () => {
  const { offer } = makeOffer(baseBelt(), [
    skill("link-audit", "skills/link-audit", COMMIT_B),
    skill("site-check", "skills/site-check", COMMIT_C),
  ]);
  const html = renderPage(updateBeltView(offer));
  const submitButtons = [
    ...html.matchAll(/<button\b[^>]*type="submit"[^>]*>/g),
  ];

  assert.match(html, /sample-belt/);
  assert.match(html, /1\.2\.3/);
  assert.match(html, /1\.3\.0/);
  assert.match(html, /link-audit/);
  assert.match(html, /site-check/);
  assert.match(html, /Conflicts/);
  assert.match(html, /name="choice" value="update" formnovalidate/);
  assert.match(html, /name="name" value="" maxlength="64" required/);
  assert.match(html, /name="choice" value="save-as-new"/);
  assert.match(html, /name="choice" value="not-now" formnovalidate/);
  assert.match(
    submitButtons[0]?.[0] ?? "",
    /name="choice" value="save-as-new"/,
  );
});

test("update submits through core, keeps original name, and raises version", async () => {
  const { belt, entry, offer, library } = makeOffer();
  const submitted = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
  );

  assert.equal(submitted.result.status, "updated");
  assert.equal(submitted.requiresFreshOffer, false);
  assert.equal(library.replaceCalls, 1);
  assert.equal(library.putCalls, 0);

  const stored = await library.get(entry.id);
  assert.ok(stored);
  assert.equal(stored.name, "sample-belt");
  assert.equal(stored.version, "1.3.0");
  assert.equal(stored.origin, "imported");
  const parsed = readBelt(stored.text, "portable");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, 2);

  const html = renderPage(submitted.view);
  assert.match(html, /sample-belt/);
  assert.match(html, /1\.3\.0/);
});

test("save as new leaves the original belt unchanged and stores a new belt", async () => {
  const { belt, entry, offer, library } = makeOffer();
  const originalText = entry.text;

  const submitted = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt-plus"],
    },
    library,
  );

  assert.equal(submitted.result.status, "saved");
  assert.equal(submitted.requiresFreshOffer, false);
  assert.equal(library.putCalls, 1);
  assert.equal(library.replaceCalls, 0);

  const original = await library.get(entry.id);
  assert.ok(original);
  assert.equal(original.text, originalText);
  assert.equal(original.version, "1.2.3");
  assert.equal(original.name, "sample-belt");

  const saved = await library.get(submitted.result.entry.id);
  assert.ok(saved);
  assert.notEqual(saved.id, entry.id);
  assert.equal(saved.name, "sample-belt-plus");
  assert.equal(saved.version, "1.0.0");
  assert.equal(saved.origin, "saved");
});

test("name collisions and invalid names never report success and keep entered name", async () => {
  const belt = baseBelt();
  const existing = baseBelt({ name: "existing-belt", version: "1.0.0" });
  const library = createFakeLibrary([
    { belt, origin: "imported" },
    { belt: existing, origin: "saved" },
  ]);
  const [originalEntry, existingEntry] = [...library.entries.values()];
  const offer = offerBeltUpdate(originalEntry, belt, [
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ]);
  assert.ok(offer);

  const collision = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["existing-belt"],
    },
    library,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, false);
  const collisionHtml = renderPage(collision.view);
  assert.match(collisionHtml, /value="existing-belt"/);
  assert.match(collisionHtml, /already taken/i);
  assert.doesNotMatch(collisionHtml, /\bupdated\b|\bsaved\b/i);
  assert.equal((await library.get(existingEntry.id))?.text, existingEntry.text);
  assert.equal((await library.get(originalEntry.id))?.text, originalEntry.text);

  const invalid = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt"],
    },
    library,
  );
  assert.equal(invalid.result.status, "invalid");
  const invalidHtml = renderPage(invalid.view);
  assert.match(invalidHtml, /value="sample-belt"/);
  assert.match(invalidHtml, /must differ/i);
  assert.doesNotMatch(invalidHtml, /\bupdated\b|\bsaved\b/i);
  assert.doesNotMatch(invalidHtml, /\[object Object\]/);
});

test("original changed during review returns useful message and requires a fresh offer before retrying", async () => {
  const { belt, entry, offer, library } = makeOffer();
  const modifiedBelt = { ...belt, description: "Edited elsewhere." };
  const modifiedText = JSON.stringify(modifiedBelt, null, 2);
  const replaced = await library.put(modifiedText, "imported", {
    replace: true,
  });
  assert.equal(replaced.status, "stored");

  const firstAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
  );

  assert.equal(firstAttempt.result.status, "changed");
  assert.equal(firstAttempt.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal((await library.get(entry.id))?.text, modifiedText);

  const changedHtml = renderPage(firstAttempt.view);
  assert.match(changedHtml, /changed during review/i);
  assert.match(changedHtml, /fresh .*offer/i);
  assert.match(
    changedHtml,
    /type="submit" name="choice" value="update" formnovalidate disabled/,
  );
  assert.doesNotMatch(changedHtml, /\bupdated\b|\bsaved\b/i);

  const retryAttempt = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    },
    library,
    { requiresFreshOffer: firstAttempt.requiresFreshOffer },
  );

  assert.equal(retryAttempt.result.status, "changed");
  assert.equal(retryAttempt.requiresFreshOffer, true);
  assert.equal(library.replaceCalls, 1);
  assert.equal((await library.get(entry.id))?.text, modifiedText);
});

test("dismissal and invalid actions never write and never report success", async () => {
  const { belt, entry, offer, library } = makeOffer();
  const originalText = entry.text;

  for (const values of [
    { action: [UPDATE_BELT_ACTION], choice: ["not-now"], name: ["ignored"] },
    { action: ["wrong-action"], choice: ["update"] },
    { action: [UPDATE_BELT_ACTION], choice: ["delete"] },
    { action: [UPDATE_BELT_ACTION] },
  ]) {
    const submitted = await submitUpdateBelt(offer, belt, values, library);
    assert.equal(submitted.result.status, "not-saved");
    assert.equal(submitted.requiresFreshOffer, false);
    const html = renderPage(submitted.view);
    assert.match(html, /Nothing was saved\./);
    assert.doesNotMatch(html, /\bupdated\b/i);
  }

  assert.equal(library.putCalls, 0);
  assert.equal(library.replaceCalls, 0);
  assert.equal((await library.get(entry.id))?.text, originalText);
});

test("answer translation accepts only valid single-valued actions and choices", () => {
  const { offer } = makeOffer();
  assert.deepEqual(
    updateBeltAnswer(offer, {
      action: [UPDATE_BELT_ACTION],
      choice: ["update"],
    }),
    { choice: "update" },
  );
  assert.deepEqual(
    updateBeltAnswer(offer, {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["a", "b"],
    }),
    { choice: "save-as-new", name: "" },
  );
  assert.deepEqual(
    updateBeltAnswer(offer, {
      action: [UPDATE_BELT_ACTION],
      choice: ["not-now"],
    }),
    { choice: "not-now" },
  );
  assert.deepEqual(
    updateBeltAnswer(offer, {
      action: ["other"],
      choice: ["update"],
    }),
    { choice: "invalid-action" },
  );
});
