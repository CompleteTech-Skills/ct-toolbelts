import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { refreshLibraryBeltIndex } from "../packages/core/src/library-belt-refresh.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import { previewBeltUpdateDiscovery } from "../packages/picker/src/belt-update-discovery-impact.ts";
import { buildUpdateWritePreview } from "../packages/picker/src/update-write-preview.ts";

const time = "2026-12-31T12:00:00.000Z";
const proposedName = "launch-checks";
const server = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: "sha256:" + "a".repeat(64) }],
};
const extraTools = [
  { name: "check_images", fingerprint: "sha256:" + "b".repeat(64) },
  { name: "check_redirects", fingerprint: "sha256:" + "c".repeat(64) },
];

function skill(name, digit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: "skills/" + name,
    commit: digit.repeat(40),
  };
}

const base = {
  format_version: 1,
  name: "site-review",
  version: "2.9.4",
  tasks: ["verify navigation", "review pages"],
  category: "testing-and-quality",
  items: [skill("site-map", "1"), server],
};
const other = {
  format_version: 1,
  name: base.name,
  version: "4.3.1",
  tasks: ["draft announcements"],
  category: "writing-and-content",
  items: [skill("draft-copy", "2")],
};
const extraSkill = skill("check-layout", "3");
const expectedItems = [
  base.items[0],
  { ...server, tools: [...server.tools, ...extraTools] },
  extraSkill,
];

function read(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function parse(entry) {
  const result = read(entry.text, entry.origin);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.belt;
}

function open(root, timestamp = time) {
  return openBeltLibrary({ root, read, now: () => new Date(timestamp) });
}

async function store(library, belt, origin) {
  const result = await library.put(JSON.stringify(belt), origin);
  assert.equal(result.status, "stored");
  return result.entry;
}

async function sessionOffer(library, loaded) {
  const candidates = [
    ...extraTools.map((tool) => ({
      ref: { kind: "tool", id: `site-tools/${tool.name}` },
      item: { ...server, tools: [tool] },
    })),
    { ref: { kind: "skill", id: extraSkill.name }, item: extraSkill },
  ];
  const result = await offerUpdateFromSession({
    library,
    loaded: { id: loaded.id, version: loaded.version },
    beltItems: [
      { kind: "skill", id: "site-map" },
      { kind: "tool", id: "site-tools/check_links" },
    ],
    events: [
      ...candidates.map(({ ref }) => ({
        type: "load",
        item: ref,
        cause: "user",
        round: 1,
        time,
      })),
      { type: "round-end", round: 1, time },
    ],
    candidates,
  });
  assert.equal(result.status, "offered");
  assert.deepEqual(result.offer.entry, loaded);
  assert.deepEqual(result.offer.conflicts, []);
  assert.deepEqual(result.offer.gained, [
    "check-layout",
    "site-tools/check_images",
    "site-tools/check_redirects",
  ]);
  assert.deepEqual(result.offer.items, expectedItems);
  return result.offer;
}

function identity({ name, origin, version }) {
  return { name, origin, version };
}

function discoveryDetails(index, record) {
  const belt = parse(record);
  const hit = index.get(record.id);
  assert.equal(hit.id, record.id);
  assert.deepEqual(hit.sources.value, [record.origin]);
  return {
    name: hit.name,
    origin: hit.sources.value[0],
    version: hit.version,
    tasks: belt.tasks,
    category: belt.category,
    taskFilters: hit.tasks.value.map(taskText),
    taskFilterOrigin: hit.tasks.origin,
    categoryFilter: hit.category.value,
    categoryFilterOrigin: hit.category.origin,
  };
}

function checkCandidates(candidates, expected) {
  assert.deepEqual(
    new Set(
      candidates.map(({ entry, source }) => ({
        id: entry.id,
        name: entry.name,
        origin: source,
        version: entry.version,
      })),
    ),
    new Set(expected.map((entry) => ({ id: entry.id, ...identity(entry) }))),
  );
}

async function checkSearch(library, needs, expected) {
  const { matches, unreadable } = await discoverBelts({ library, needs });
  assert.deepEqual(unreadable, []);
  checkCandidates(
    matches.map((match) => match.candidate),
    expected,
  );
  for (const match of matches) assert.deepEqual(match.matched, needs);
}

async function checkDiscovery(library, prediction, written, original, peer) {
  const expected = original ? [written, original] : [written];
  const after = await library.list();
  assert.deepEqual(after.unreadable, []);
  assert.deepEqual(new Set(after.entries), new Set([...expected, peer]));

  const index = await openLocalIndex({ async read() {}, async replace() {} });
  const refresh = await refreshLibraryBeltIndex({ library, index });
  assert.equal(refresh.status, "refreshed");
  assert.equal(refresh.status, prediction.pickerRefresh);
  checkCandidates(refresh.candidates, after.entries);
  assert.equal(prediction.resultListed, true);
  assert.deepEqual(prediction.result, discoveryDetails(index, written));
  assert.deepEqual(
    prediction.original,
    original && discoveryDetails(index, original),
  );

  await checkSearch(library, [base.name], [original ?? written, peer]);
  await checkSearch(library, [proposedName], original ? [written] : []);
  await checkSearch(library, base.tasks, expected);
  await checkSearch(library, other.tasks, [peer]);
}

for (const origin of ["imported", "saved"]) {
  test(`both previews follow the loaded ${origin} belt through each write`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "belt-target-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const seed = join(root, "seed");
    const library = open(seed, "2026-12-30T12:00:00.000Z");
    const loaded = await store(library, base, origin);
    const peer = await store(
      library,
      other,
      origin === "saved" ? "imported" : "saved",
    );
    assert.notEqual(loaded.id, peer.id);

    const offer = await sessionOffer(library, loaded);
    const listing = await library.list();
    assert.deepEqual(listing.unreadable, []);
    const before = structuredClone({ listing, offer });
    const write = buildUpdateWritePreview(offer, listing, proposedName);
    const discovery = await previewBeltUpdateDiscovery({
      offer,
      ...listing,
      proposedName,
      reader: library,
    });
    assert.deepEqual({ listing, offer }, before);
    assert.deepEqual(await library.list(), listing);
    assert.equal(write.readOnly, true);
    assert.equal(write.requiresFreshOffer, false);
    assert.equal(write.original.id, loaded.id);
    assert.deepEqual(identity(write.original), identity(loaded));
    assert.deepEqual(discovery.reviewed, identity(write.original));
    assert.equal(discovery.searchBasis, "live");
    assert.equal(discovery.baseChanged, false);
    assert.equal(discovery.proposedName, proposedName);

    const { inPlace, saveAsNew } = write;
    assert.equal(inPlace.available, true);
    assert.equal(inPlace.id, loaded.id);
    assert.equal(inPlace.currentVersion, base.version);
    assert.deepEqual(identity(inPlace), {
      name: base.name,
      origin,
      version: "2.10.0",
    });
    assert.equal(saveAsNew.status, "available");
    assert.equal(saveAsNew.canSubmit, true);
    assert.equal(saveAsNew.collision, null);
    assert.equal(saveAsNew.proposedName, proposedName);
    assert.equal(saveAsNew.origin, "saved");
    assert.equal(saveAsNew.version, "1.0.0");
    assert.notEqual(saveAsNew.destinationId, loaded.id);
    assert.notEqual(saveAsNew.destinationId, peer.id);

    // Both answers start from the exact records reviewed by both previews.
    for (const answer of [
      { choice: "update" },
      { choice: "save-as-new", name: proposedName },
    ]) {
      await t.test(answer.choice, async () => {
        const updating = answer.choice === "update";
        const target = updating ? inPlace : saveAsNew;
        const prediction = updating ? discovery.update : discovery.saveAsNew;
        const id = updating ? inPlace.id : saveAsNew.destinationId;
        const name = updating ? inPlace.name : saveAsNew.proposedName;
        assert.equal(target.action, answer.choice);
        assert.equal(target.replacesOriginal, updating);
        assert.equal(target.leavesOriginalUnchanged, !updating);
        assert.deepEqual(identity(prediction.result), {
          name,
          origin: target.origin,
          version: target.version,
        });

        const copy = join(root, answer.choice);
        await cp(seed, copy, { recursive: true });
        const writer = open(copy);
        assert.deepEqual(await writer.list(), listing);
        const result = await answerBeltUpdate({
          library: writer,
          offer: structuredClone(offer),
          belt: parse(loaded),
          answer,
        });
        assert.equal(result.status, updating ? "updated" : "saved");
        assert.equal(result.status, prediction.status);
        assert.equal(result.entry.id, id);

        const reopened = open(copy);
        const written = await reopened.get(id);
        assert.deepEqual(written, result.entry);
        assert.deepEqual(identity(written), identity(prediction.result));
        assert.deepEqual(parse(written), {
          ...base,
          name,
          version: target.version,
          items: expectedItems,
        });
        assert.deepEqual(await reopened.get(peer.id), peer);
        const original = updating ? null : await reopened.get(loaded.id);
        if (!updating) assert.deepEqual(original, loaded);
        await checkDiscovery(reopened, prediction, written, original, peer);
      });
    }
  });
}
