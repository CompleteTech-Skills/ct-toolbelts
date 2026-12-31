import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const links = { name: "check_links", fingerprint: `sha256:${"a".repeat(64)}` };
const headers = {
  name: "check_headers",
  fingerprint: `sha256:${"b".repeat(64)}`,
};
const assets = {
  name: "check_assets",
  fingerprint: `sha256:${"c".repeat(64)}`,
};
const server = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
};
const original = {
  format_version: 1,
  name: "site-review",
  version: "2.8.4",
  items: [{ ...server, tools: [links] }],
};

function ref(serverName, tool) {
  return { kind: "tool", id: `${serverName}/${tool.name}` };
}

function round(number, tools) {
  const time = `2026-12-30T10:0${number}:00.000Z`;
  return [
    ...tools.map((tool) => ({
      type: "load",
      cause: "user",
      item: ref(server.server, tool),
      round: number,
      time,
    })),
    { type: "round-end", round: number, time },
  ];
}

const firstRound = round(1, [links, headers]);
const bothRounds = [...firstRound, ...round(2, [assets])];

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });
}

async function reopen(root, expected) {
  const library = openLibrary(root);
  const entry = await library.get(expected.id);
  assert.deepEqual(entry, expected);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  return { library, entry, belt: parsed.belt };
}

function propose({ library, entry, belt }, events, candidates) {
  return offerUpdateFromSession({
    library,
    loaded: { id: entry.id, version: entry.version },
    beltItems: belt.items.flatMap((item) =>
      item.tools.map((tool) => ref(item.server, tool)),
    ),
    events,
    candidates,
  });
}

async function offerFor(snapshot, events, gain, nextVersion) {
  // Only the new tool has candidate metadata. Earlier loads must be
  // excluded by the reopened belt's membership before metadata lookup.
  const result = await propose(snapshot, events, [
    { ref: ref(server.server, gain), item: { ...server, tools: [gain] } },
  ]);
  assert.equal(result.status, "offered");
  const { offer } = result;
  assert.deepEqual(offer.entry, snapshot.entry);
  assert.deepEqual(offer.gained, [`site-tools/${gain.name}`]);
  assert.deepEqual(offer.gainedItems, [
    { kind: "tool", server: "site-tools", tools: [gain] },
  ]);
  assert.deepEqual(offer.conflicts, []);
  assert.equal(offer.nextVersion, nextVersion);
  return offer;
}

async function secondRound(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-gains-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openLibrary(root);
  const seed = await library.put(JSON.stringify(original), "saved");
  assert.equal(seed.status, "stored");
  const initial = { library, entry: seed.entry, belt: original };
  const offer = await offerFor(initial, firstRound, headers, "2.9.0");
  const updated = await answerBeltUpdate({
    library,
    belt: original,
    offer,
    answer: { choice: "update" },
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.id, seed.entry.id);
  const first = await reopen(root, updated.entry);
  assert.deepEqual(first.belt, {
    ...original,
    version: "2.9.0",
    items: [{ ...server, tools: [links, headers] }],
  });
  assert.deepEqual(await propose(first, firstRound, []), {
    status: "no-gains",
  });

  const second = await offerFor(first, bothRounds, assets, "2.10.0");
  assert.deepEqual(second.items, [
    { ...server, tools: [links, headers, assets] },
  ]);
  return { root, first, second };
}

test("updating twice adds only the second round's new tool to the original", async (t) => {
  const { root, first, second } = await secondRound(t);
  const updated = await answerBeltUpdate({
    library: first.library,
    belt: first.belt,
    offer: second,
    answer: { choice: "update" },
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.id, first.entry.id);
  const current = await reopen(root, updated.entry);
  assert.deepEqual(current.belt, {
    ...original,
    version: "2.10.0",
    items: [{ ...server, tools: [links, headers, assets] }],
  });
  assert.deepEqual(await propose(current, bothRounds, []), {
    status: "no-gains",
  });
});

test("saving the second round as new leaves the first update intact", async (t) => {
  const { root, first, second } = await secondRound(t);
  const saved = await answerBeltUpdate({
    library: first.library,
    belt: first.belt,
    offer: second,
    answer: { choice: "save-as-new", name: "site-review-plus" },
  });
  assert.equal(saved.status, "saved");
  assert.notEqual(saved.entry.id, first.entry.id);
  const copy = await reopen(root, saved.entry);
  assert.deepEqual(copy.belt, {
    ...original,
    name: "site-review-plus",
    version: "1.0.0",
    items: [{ ...server, tools: [links, headers, assets] }],
  });
  assert.deepEqual(await propose(copy, bothRounds, []), { status: "no-gains" });

  const unchanged = await reopen(root, first.entry);
  assert.deepEqual(unchanged.belt, first.belt);
  await offerFor(unchanged, bothRounds, assets, "2.10.0");
});
