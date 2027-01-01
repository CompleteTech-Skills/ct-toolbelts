import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";

const mobile = {
  kind: "skill",
  name: "review",
  repo: "github.com/example-org/skills",
  path: "mobile/review",
  commit: "a".repeat(40),
  found_on: ["skillsmp", "skills.sh"],
};
const desktop = {
  ...mobile,
  path: "desktop/review",
  commit: "b".repeat(40),
  found_on: ["skillsdirectory"],
};
const links = { name: "links", fingerprint: "sha256:" + "1".repeat(64) };
const titles = { name: "titles", fingerprint: "sha256:" + "2".repeat(64) };
const images = { name: "images", fingerprint: "sha256:" + "3".repeat(64) };
const server = {
  kind: "tool",
  server: "site",
  package: "npm:@example-org/site@1.2.3",
  tools: [links],
};
const original = {
  format_version: 1,
  name: "site-check",
  version: "2.4.7",
  items: [server],
};
const additions = [
  mobile,
  { ...server, tools: [titles] },
  { ...mobile },
  desktop,
  { ...mobile, name: "renamed", commit: "c".repeat(40) },
  { ...server, tools: [titles, images] },
];
const reviewedItems = [
  { ...server, tools: [links, titles, images] },
  mobile,
  desktop,
];

function editSkill(skill) {
  skill.name = "edited";
  skill.commit = "d".repeat(40);
  skill.found_on.push("agentskill.sh");
}

test("merge keeps separate skill details in discovery order and one summary per new tool", () => {
  const belt = structuredClone(original);
  const added = structuredClone(additions);
  const merged = mergeBeltItems(belt.items, added);
  const details = [
    mobile,
    { kind: "tool", server: "site", tools: [titles] },
    desktop,
    { kind: "tool", server: "site", tools: [images] },
  ];
  assert.deepEqual(merged, {
    items: reviewedItems,
    gained: ["review", "site/titles", "site/images"],
    gainedItems: details,
    conflicts: ["review"],
  });

  editSkill(merged.items[1]);
  merged.items[0].tools[1].name = "edited";
  assert.deepEqual(merged.gainedItems, details);

  editSkill(merged.gainedItems[2]);
  merged.gainedItems[3].tools[0].name = "edited";
  assert.deepEqual(merged.items[2], desktop);
  assert.deepEqual(merged.items[0].tools[2], images);
  assert.deepEqual(belt, original);
  assert.deepEqual(added, additions);
});

function recordingLibrary(originalEntry) {
  const entries = new Map([[originalEntry.id, structuredClone(originalEntry)]]);
  const writes = [];
  function store(id, text, origin) {
    const { name, version } = JSON.parse(text);
    const entry = {
      id,
      text,
      origin,
      name,
      version,
      storedAt: "2027-01-01T00:00:00Z",
    };
    entries.set(id, entry);
    return { status: "stored", entry };
  }
  return {
    writes,
    async get(id) {
      return entries.get(id);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      writes.push("replaceIfUnchanged");
      if (entries.get(id)?.text !== expectedText) return { status: "changed" };
      return store(id, text, origin);
    },
    async put(text, origin) {
      writes.push("put");
      return store("copy", text, origin);
    },
  };
}

function offerWithEditedDetails() {
  const belt = structuredClone(original);
  const entry = {
    id: "original",
    name: belt.name,
    version: belt.version,
    origin: "imported",
    storedAt: "2026-12-31T00:00:00Z",
    text: JSON.stringify(belt),
  };
  const library = recordingLibrary(entry);
  const offer = offerBeltUpdate(entry, belt, structuredClone(additions));
  assert.ok(offer);
  assert.equal(offer.nextVersion, "2.5.0");
  assert.deepEqual(offer.gainedItems[0], mobile);
  editSkill(offer.gainedItems[0]);
  return { belt, entry, library, offer };
}

for (const answer of [
  { choice: "update" },
  { choice: "save-as-new", name: "site-copy" },
]) {
  test(`${answer.choice} previews and writes the reviewed skill after edits to its display details`, async () => {
    const { belt, entry, library, offer } = offerWithEditedDetails();
    const update = answer.choice === "update";
    const preview = beltUpdateDestination(offer, belt, answer.name);
    assert.deepEqual(offer.items, reviewedItems);
    assert.equal(preview.origin, update ? "imported" : "saved");
    assert.deepEqual(readBelt(preview.text, update ? "portable" : "local"), {
      ok: true,
      belt: {
        ...original,
        name: update ? original.name : answer.name,
        version: update ? "2.5.0" : "1.0.0",
        items: reviewedItems,
      },
    });

    const result = await answerBeltUpdate({ offer, belt, answer, library });
    assert.equal(result.status, update ? "updated" : "saved");
    assert.deepEqual(library.writes, [update ? "replaceIfUnchanged" : "put"]);
    assert.deepEqual(await library.get(result.entry.id), result.entry);
    assert.equal(result.entry.text, preview.text);
    assert.equal(result.entry.origin, preview.origin);
    if (update) {
      assert.equal(result.entry.id, entry.id);
    } else {
      assert.notEqual(result.entry.id, entry.id);
      assert.deepEqual(await library.get(entry.id), entry);
    }
    assert.deepEqual(belt, original);
  });
}

test("declining after editing gain details leaves the library unchanged", async () => {
  const { belt, entry, library, offer } = offerWithEditedDetails();
  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "not-now" },
    library,
  });
  assert.deepEqual(result, { status: "not-saved" });
  assert.deepEqual(library.writes, []);
  assert.deepEqual(await library.get(entry.id), entry);
});
