import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { createUpdateOfferKeyboard } from "../packages/adapters/pi/src/update-offer-keyboard.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
} from "../packages/picker/src/update-belt-screen.ts";

const commit = (letter) => letter.repeat(40);
const base = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Sample belt.",
  license: "CC-BY-4.0",
  tasks: ["sample"],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "alpha",
      repo: "github.com/example/skills",
      path: "alpha",
      commit: commit("a"),
    },
  ],
};
const gained = {
  kind: "skill",
  name: "beta",
  repo: "github.com/example/skills",
  path: "beta",
  commit: commit("b"),
};

function fakeLibrary(belt = base) {
  const entries = new Map([
    [
      "original-id",
      {
        id: "original-id",
        origin: "imported",
        storedAt: "2026-12-30T00:00:00Z",
        name: belt.name,
        version: belt.version,
        text: JSON.stringify(belt, null, 2),
      },
    ],
  ]);
  let next = 0;
  return {
    entries,
    async get(id) {
      return entries.get(id);
    },
    async put(text, origin) {
      const parsed = readBelt(text, "local");
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      if (
        [...entries.values()].some((entry) => entry.name === parsed.belt.name)
      )
        return { status: "exists" };
      const entry = {
        id: `new-${++next}`,
        origin,
        storedAt: "2026-12-30T00:00:00Z",
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(entry.id, entry);
      return { status: "stored", entry };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      const old = entries.get(id);
      if (!old || old.text !== expectedText) return { status: "changed" };
      const parsed = readBelt(text, "portable");
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const entry = {
        ...old,
        origin,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(id, entry);
      return { status: "stored", entry };
    },
  };
}

function fixture(belt = base, added = [gained]) {
  const library = fakeLibrary(belt);
  const entry = library.entries.get("original-id");
  const offer = offerBeltUpdate(entry, belt, added);
  assert.ok(offer);
  return { library, entry, offer, belt };
}

function toActions(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
}

test("shows the reviewed offer and keyboard update matches the page result", async () => {
  const changedAlpha = { ...base.items[0], commit: commit("c") };
  const { library, entry, offer, belt } = fixture(base, [gained, changedAlpha]);
  const lines = [];
  const choices = [];
  const screen = createUpdateOfferKeyboard(offer, (selection) =>
    choices.push(selection),
  );
  lines.push(...screen.render(120));
  assert.match(lines.join("\n"), /sample-belt/);
  assert.match(lines.join("\n"), /1\.2\.3/);
  assert.match(lines.join("\n"), /1\.3\.0/);
  assert.match(lines.join("\n"), /beta/);
  assert.match(lines.join("\n"), /Conflicts: alpha/);
  toActions(screen);
  screen.handleInput("\r");
  assert.deepEqual(choices[0].answer, { choice: "update" });
  const result = await answerBeltUpdate({
    offer: choices[0].offer,
    belt,
    answer: choices[0].answer,
    library,
  });
  assert.equal(result.status, "updated");
  assert.equal((await library.get(entry.id)).name, "sample-belt");
  assert.equal((await library.get(entry.id)).version, "1.3.0");

  const pageLibrary = fakeLibrary(belt);
  const pageEntry = pageLibrary.entries.get(entry.id);
  const pageOffer = offerBeltUpdate(pageEntry, belt, [gained, changedAlpha]);
  const pageResult = await submitUpdateBelt(
    pageOffer,
    belt,
    { action: [UPDATE_BELT_ACTION], choice: ["update"] },
    pageLibrary,
  );
  assert.equal(pageResult.result.status, "updated");
  assert.equal((await pageLibrary.get(entry.id)).version, "1.3.0");
  assert.equal(
    (await library.get(entry.id)).text,
    (await pageLibrary.get(entry.id)).text,
  );
});

test("name editing backtracks, rejects a bad name, then saves without changing original", async () => {
  const { library, entry, offer, belt } = fixture();
  const choices = [];
  const screen = createUpdateOfferKeyboard(offer, (selection) =>
    choices.push(selection),
  );
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  screen.handleInput("bad name");
  screen.handleInput("\r");
  toActions(screen);
  screen.handleInput("\r");
  assert.deepEqual(choices[0].answer, {
    choice: "save-as-new",
    name: "bad name",
  });
  const rejected = await answerBeltUpdate({
    offer,
    belt,
    answer: choices[0].answer,
    library,
  });
  assert.equal(rejected.status, "invalid");
  screen.setNameMessage("Invalid belt name.");
  screen.handleInput("\x1b");
  assert.equal(choices.length, 1);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  for (let i = 0; i < 8; i += 1) screen.handleInput("\x7f");
  screen.handleInput("sample-plus");
  screen.handleInput("\r");
  assert.match(screen.render(120).join("\n"), /Save as new: sample-plus/);
  toActions(screen);
  screen.handleInput("\r");
  assert.deepEqual(choices[1].answer, {
    choice: "save-as-new",
    name: "sample-plus",
  });
  const saved = await answerBeltUpdate({
    offer,
    belt,
    answer: choices[1].answer,
    library,
  });
  assert.equal(saved.status, "saved");
  assert.equal((await library.get(entry.id)).text, entry.text);
  assert.equal(saved.entry.version, "1.0.0");

  const pageLibrary = fakeLibrary(belt);
  const pageEntry = pageLibrary.entries.get(entry.id);
  const pageOffer = offerBeltUpdate(pageEntry, belt, [gained]);
  const pageSaved = await submitUpdateBelt(
    pageOffer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-plus"],
    },
    pageLibrary,
  );
  assert.equal(pageSaved.result.status, "saved");
  assert.equal((await pageLibrary.get(entry.id)).text, entry.text);
  assert.equal(pageSaved.result.entry.version, saved.entry.version);
});

test("refresh requires another review, and Escape cancels as not now", () => {
  const { offer } = fixture();
  const choices = [];
  const screen = createUpdateOfferKeyboard(offer, (selection) =>
    choices.push(selection),
  );
  screen.refresh({ ...offer, nextVersion: "1.4.0", gained: ["beta", "gamma"] });
  screen.handleInput("\t");
  screen.handleInput("\t");
  assert.match(screen.render(120).join("\n"), /1\.4\.0/);
  assert.equal(choices.length, 0);
  screen.handleInput("\r");
  assert.deepEqual(choices[0].answer, { choice: "update" });

  const cancelled = [];
  const second = createUpdateOfferKeyboard(offer, (selection) =>
    cancelled.push(selection),
  );
  second.handleInput("\x1b");
  assert.deepEqual(cancelled[0].answer, { choice: "not-now" });
});

test("refresh removes an outstanding save action focus", () => {
  const { offer } = fixture();
  const choices = [];
  const screen = createUpdateOfferKeyboard(offer, (selection) =>
    choices.push(selection),
  );
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  screen.handleInput("fresh-name");
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.refresh({ ...offer, nextVersion: "1.4.0" });
  screen.handleInput("\r");
  assert.equal(choices.length, 0);
  assert.match(screen.render(120).join("\n"), /Query: /);
});

test("save uses the typed name without requiring Enter in the name field", () => {
  const { offer } = fixture();
  const choices = [];
  const screen = createUpdateOfferKeyboard(offer, (selection) =>
    choices.push(selection),
  );
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.match(screen.render(120).join("\n"), /> Query:/);
  screen.handleInput("typed-name");
  toActions(screen);
  screen.handleInput("\r");
  assert.deepEqual(choices[0].answer, {
    choice: "save-as-new",
    name: "typed-name",
  });
});
