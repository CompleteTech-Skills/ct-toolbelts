import test from "node:test";
import assert from "node:assert/strict";
import {
  beltUpdateDestination,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareUpdateLimitChoices } from "../packages/picker/src/update-limit-choice-comparison.ts";

const FP = (char) => `sha256:${char.repeat(64)}`;
const skill = (i) => ({
  kind: "skill",
  name: `skill-${i}`,
  repo: "github.com/example-org/skills",
  path: `skills/skill-${i}`,
  commit: "a".repeat(40),
});
const belt = (items, version = "1.2.0") => ({
  format_version: 1,
  name: "original-belt",
  version,
  items,
});
const entryFor = (original) => ({
  id: original.name,
  name: original.name,
  version: original.version,
  origin: "saved",
  storedAt: "2026-12-30T00:00:00.000Z",
  text: JSON.stringify(original, null, 2),
});
const compare = (original, added, candidates, extra = {}) => {
  const offer = offerBeltUpdate(entryFor(original), original, added);
  assert.ok(offer);
  return compareUpdateLimitChoices({
    belt: original,
    offer,
    candidates,
    proposedName: "forked-belt",
    ...extra,
  });
};

test("name conflict is confined to the proposed new name", () => {
  const original = belt([skill(0)]);
  const before = entryFor(original);
  const added = [skill(1)];
  const result = compare(
    original,
    added,
    [{ ref: { kind: "skill", id: "new-skill" }, item: added[0] }],
    { proposedName: "taken", existingNames: ["taken"] },
  );

  assert.equal(result.update.available, true);
  assert.equal(result.update.name, "original-belt");
  assert.equal(result.update.version, "1.3.0");
  assert.equal(result.saveAsNew.available, false);
  assert.equal(result.saveAsNew.nameProblem, "name-conflict");
  assert.equal(result.shared.exceededLimits.length, 0);
  assert.equal(result.originalRecord.text, before.text);
});

test("shared item limit blocks both destinations and remains separate", () => {
  const original = belt(Array.from({ length: 50 }, (_, i) => skill(i)));
  const before = entryFor(original);
  const added = [skill(50)];
  const result = compare(original, added, [
    { ref: { kind: "skill", id: "new-skill" }, item: added[0] },
  ]);

  assert.deepEqual(result.shared.exceededLimits, ["belt-items"]);
  assert.equal(result.update.available, false);
  assert.equal(result.saveAsNew.available, false);
  assert.equal(result.saveAsNew.nameProblem, null);
  assert.equal(result.originalRecord.text, before.text);
});

test("shared byte limit blocks oversized update and fork previews", () => {
  const original = belt([skill(0)]);
  const added = Array.from({ length: 49 }, (_, serverIndex) => ({
    kind: "tool",
    server: `server-${serverIndex}`,
    package: `npm:@example/server-${serverIndex}@1.0.0`,
    tools: Array.from({ length: 50 }, (_, toolIndex) => ({
      name: `tool-${String(toolIndex).padStart(3, "0")}-${"x".repeat(120)}`,
      fingerprint: FP("a"),
    })),
  }));
  const entry = entryFor(original);
  const offer = offerBeltUpdate(entry, original, added);
  assert.ok(offer);
  const updateText = beltUpdateDestination(offer, original).text;
  const forkText = beltUpdateDestination(offer, original, "forked-belt").text;
  const result = compareUpdateLimitChoices({
    belt: original,
    offer,
    candidates: [],
    proposedName: "forked-belt",
  });

  assert.equal(
    new TextEncoder().encode(updateText).byteLength > 256 * 1024,
    true,
  );
  assert.equal(
    new TextEncoder().encode(forkText).byteLength > 256 * 1024,
    true,
  );
  assert.equal(readBelt(updateText, "portable").ok, false);
  assert.equal(readBelt(forkText, "portable").ok, false);
  assert.ok(result.shared.exceededLimits.includes("belt-bytes"));
  assert.equal(result.update.available, false);
  assert.equal(result.saveAsNew.available, false);
});

test("valid fork previews the same gains and leaves the original record intact", () => {
  const original = belt([skill(0)]);
  const before = entryFor(original);
  const added = [skill(1)];
  const candidates = [
    { ref: { kind: "skill", id: "new-skill" }, item: added[0] },
  ];
  const result = compare(original, added, candidates);
  const fork = JSON.parse(result.saveAsNew.previewText);
  const update = JSON.parse(result.update.previewText);

  assert.equal(result.update.available, true);
  assert.equal(result.saveAsNew.available, true);
  assert.equal(update.name, "original-belt");
  assert.equal(update.version, "1.3.0");
  assert.equal(fork.name, "forked-belt");
  assert.equal(fork.version, "1.0.0");
  assert.equal(
    result.update.origins.gains[0].label,
    result.saveAsNew.origins.gains[0].label,
  );
  assert.equal(
    result.update.origins.gains[0].contributingRefs[0].ref.id,
    "new-skill",
  );
  assert.equal(
    result.saveAsNew.origins.gains[0].contributingRefs[0].ref.id,
    "new-skill",
  );
  assert.equal(result.originalRecord.text, before.text);
  assert.deepEqual(entryFor(original), before);
});

test("cancellation marks the comparison without choosing or writing either preview", () => {
  const original = belt([skill(0)]);
  const before = entryFor(original);
  const added = [skill(1)];
  const result = compare(original, added, [], { cancelled: true });

  assert.equal(result.cancelled, true);
  assert.equal(result.update.available, true);
  assert.equal(result.saveAsNew.available, true);
  assert.equal(result.originalRecord.text, before.text);
  assert.deepEqual(entryFor(original), before);
});
