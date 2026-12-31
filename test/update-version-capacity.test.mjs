import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT = "a".repeat(40);
const ADDED = {
  kind: "skill",
  name: "new-skill",
  repo: "github.com/example-org/sample-skills",
  path: "skills/new-skill",
  commit: "b".repeat(40),
};
const TIME = "2026-12-30T10:00:00.000Z";

function belt(version, name = "sample-belt") {
  return {
    format_version: 1,
    name,
    version,
    items: [
      {
        kind: "skill",
        name: "old-skill",
        repo: "github.com/example-org/sample-skills",
        path: "skills/old-skill",
        commit: COMMIT,
      },
    ],
  };
}

function libraryFor(source) {
  const entries = new Map([
    [
      "original",
      {
        id: "original",
        origin: "saved",
        storedAt: TIME,
        ...source,
        text: JSON.stringify(source, null, 2),
      },
    ],
  ]);
  let writes = 0;
  return {
    entries,
    get writes() {
      return writes;
    },
    async get(id) {
      return entries.get(id);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      writes++;
      const current = entries.get(id);
      if (!current || current.text !== expectedText)
        return { status: "changed" };
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const entry = { ...current, text, version: parsed.belt.version };
      entries.set(id, entry);
      return { status: "stored", entry };
    },
    async put(text, origin) {
      writes++;
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const entry = {
        id: "copy",
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(entry.id, entry);
      return { status: "stored", entry };
    },
  };
}

function makeOffer(version) {
  const original = belt(version);
  const library = libraryFor(original);
  const entry = library.entries.get("original");
  const offer = offerBeltUpdate(entry, original, [ADDED]);
  assert.ok(offer);
  return { original, library, entry, offer };
}

test("blocks an over-cap minor increment without writing and keeps other choices", async () => {
  const version = `1.${"9".repeat(60)}.0`;
  assert.equal(version.length, 64);
  const { original, library, entry, offer } = makeOffer(version);

  assert.equal(offer.nextVersion.length, 65);
  assert.deepEqual(offer.choices, ["save-as-new", "not-now"]);
  const result = await answerBeltUpdate({
    offer,
    belt: original,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "invalid");
  assert.equal(library.writes, 0);
  assert.equal((await library.get(entry.id)).text, entry.text);

  const submitted = await submitUpdateBelt(
    offer,
    original,
    { action: [UPDATE_BELT_ACTION], choice: ["update"] },
    library,
  );
  assert.equal(submitted.result.status, "invalid");
  assert.equal(library.writes, 0);
  const html = renderPage(submitted.view);
  assert.match(html, /cannot be updated in place/i);
  assert.match(html, /save-as-new/);
  assert.match(html, /not-now/);
  assert.doesNotMatch(html, /value="update"/);

  const saved = await submitUpdateBelt(
    offer,
    original,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt-copy"],
    },
    library,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(library.writes, 1);
  assert.equal(saved.result.entry.version, "1.0.0");
  assert.equal((await library.get(entry.id)).text, entry.text);
  assert.equal(readBelt(saved.result.entry.text, "local").ok, true);
});

test("allows a nearby nines increment when the result remains within 64 characters", () => {
  const version = `1.${"9".repeat(59)}.0`;
  const { offer } = makeOffer(version);
  assert.equal(offer.nextVersion, `1.${"1" + "0".repeat(59)}.0`);
  assert.equal(offer.nextVersion.length, 64);
  assert.ok(offer.choices.includes("update"));
});

test("drops prerelease and build suffixes using the existing minor convention", () => {
  const version = `1.2.3-${"a".repeat(52)}+build`;
  assert.equal(version.length, 64);
  const { offer } = makeOffer(version);
  assert.equal(offer.nextVersion, "1.3.0");
  assert.ok(offer.choices.includes("update"));
});
