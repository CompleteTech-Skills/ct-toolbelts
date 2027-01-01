import assert from "node:assert/strict";
import test from "node:test";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import { updateOriginalGainOverlap } from "../packages/picker/src/update-original-gain-overlap.ts";

const commit = (letter) => letter.repeat(40);
const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;
const skill = (name, path, revision = "a") => ({
  kind: "skill",
  name,
  repo: "github.com/example/skills",
  path,
  commit: commit(revision),
});
const tool = (name, digit) => ({ name, fingerprint: fingerprint(digit) });
const server = (tools, pkg = "npm:@example/tools@1.0.0") => ({
  kind: "tool",
  server: "site-tools",
  package: pkg,
  tools,
});
const original = {
  format_version: 1,
  name: "work-belt",
  version: "1.2.3",
  items: [skill("guide", "skills/guide"), server([tool("search", "1")])],
};
const ref = (kind, id) => ({ kind, id });
const event = (item) => ({
  type: "load",
  item,
  cause: "user",
  time: "2026-12-31T10:00:00.000Z",
  round: 1,
});
const entry = (belt = original) => ({
  id: "belt-id",
  origin: "saved",
  storedAt: "2026-12-31T09:00:00.000Z",
  name: belt.name,
  version: belt.version,
  text: JSON.stringify(belt),
});

async function offerFor({
  belt = original,
  candidates,
  refs,
  loadedVersion = belt.version,
}) {
  const current = entry(belt);
  return offerUpdateFromSession({
    library: {
      async get(id) {
        return id === current.id ? current : undefined;
      },
    },
    loaded: { id: current.id, version: loadedVersion },
    beltItems: [],
    events: refs.map(event),
    candidates,
  });
}

test("explains repeated skill and tool pins beside genuine gains using the actual offer", async () => {
  const refs = [
    ref("skill", "same-label"),
    ref("tool", "same-tool"),
    ref("tool", "new-tool"),
  ];
  const candidates = [
    { ref: refs[0], item: skill("renamed for this session", "skills/guide") },
    { ref: refs[1], item: server([tool("search", "1")]) },
    { ref: refs[2], item: server([tool("fetch", "2")]) },
  ];
  const actual = await offerFor({ refs, candidates });
  const explanation = updateOriginalGainOverlap({
    original,
    events: refs.map(event),
    beltItems: [],
    candidates,
    result: actual,
  });

  assert.equal(explanation.offer.status, "offered");
  assert.deepEqual(
    explanation.extends.map((item) => item.label),
    ["site-tools/fetch"],
  );
  assert.deepEqual(
    explanation.repeats.map((item) => item.label),
    ["guide", "site-tools/search"],
  );
  assert.deepEqual(explanation.differentEvidence, []);
  assert.deepEqual(actual.offer.gained, ["site-tools/fetch"]);

  const updated = await answerBeltUpdate({
    offer: actual.offer,
    belt: original,
    answer: { choice: "update" },
    library: {
      async replaceIfUnchanged(_id, _expected, text) {
        return { status: "stored", entry: entry(JSON.parse(text)) };
      },
      async put() {
        throw new Error("unexpected save as new");
      },
    },
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.name, original.name);
  assert.equal(updated.entry.version, "1.3.0");
});

test("shows matching skill location with a different commit as different evidence", async () => {
  const refs = [ref("skill", "new-revision")];
  const candidates = [
    { ref: refs[0], item: skill("guide alias", "skills/guide", "b") },
  ];
  const actual = await offerFor({ refs, candidates });
  const explanation = updateOriginalGainOverlap({
    original,
    events: refs.map(event),
    beltItems: [],
    candidates,
    result: actual,
  });

  assert.equal(explanation.offer.status, "no-gains");
  assert.deepEqual(explanation.extends, []);
  assert.deepEqual(explanation.repeats, []);
  assert.deepEqual(explanation.differentEvidence, [
    { label: "guide", original: commit("a"), candidate: commit("b") },
  ]);
});

test("keeps missing metadata visible and does not invent an offer", async () => {
  const refs = [ref("skill", "known"), ref("tool", "unknown")];
  const candidates = [
    { ref: refs[0], item: skill("extra", "skills/extra", "c") },
  ];
  const actual = await offerFor({ refs, candidates });
  const explanation = updateOriginalGainOverlap({
    original,
    events: refs.map(event),
    beltItems: [],
    candidates,
    result: actual,
  });

  assert.equal(explanation.offer.status, "missing-metadata");
  assert.deepEqual(explanation.unresolved, [refs[1]]);
  assert.deepEqual(
    explanation.extends.map((item) => item.label),
    ["extra"],
  );
});

test("treats a multi-tool candidate as unresolved like the core offer", async () => {
  const refs = [ref("tool", "multi-tool-server")];
  const candidates = [
    {
      ref: refs[0],
      item: server([tool("fetch", "2"), tool("submit", "3")]),
    },
  ];
  const actual = await offerFor({ refs, candidates });
  const explanation = updateOriginalGainOverlap({
    original: { ...original, items: [original.items[0]] },
    events: refs.map(event),
    beltItems: [],
    candidates,
    result: actual,
  });

  assert.equal(actual.status, "missing-metadata");
  assert.equal(explanation.offer.status, "missing-metadata");
  assert.deepEqual(explanation.unresolved, refs);
  assert.deepEqual(explanation.extends, []);
});

test("preserves a stale loaded version result and save-as-new starts at 1.0.0", async () => {
  const refs = [ref("skill", "extra")];
  const candidates = [
    { ref: refs[0], item: skill("extra", "skills/extra", "c") },
  ];
  const actual = await offerFor({ refs, candidates, loadedVersion: "1.1.0" });
  const explanation = updateOriginalGainOverlap({
    original,
    events: refs.map(event),
    beltItems: [],
    candidates,
    result: actual,
  });
  assert.deepEqual(explanation.offer, {
    status: "changed",
    loadedVersion: "1.1.0",
    currentVersion: original.version,
  });

  const fresh = await offerFor({ refs, candidates });
  assert.equal(fresh.status, "offered");
  const saved = await answerBeltUpdate({
    offer: fresh.offer,
    belt: original,
    answer: { choice: "save-as-new", name: "work-belt-copy" },
    library: {
      async put(text) {
        return { status: "stored", entry: entry(JSON.parse(text)) };
      },
      async replaceIfUnchanged() {
        throw new Error("unexpected original update");
      },
    },
  });
  assert.equal(saved.status, "saved");
  assert.equal(saved.entry.name, "work-belt-copy");
  assert.equal(saved.entry.version, "1.0.0");
  assert.equal(original.version, "1.2.3");
});
