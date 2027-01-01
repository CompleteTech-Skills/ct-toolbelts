import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const stated = (value) => ({ value, origin: "stated" });

function skill(name, source, object, version = "1") {
  return {
    id: `skill:${name}`,
    name,
    version,
    kind: stated("skill"),
    sources: stated([source]),
    tasks: stated([{ verb: "check", object }]),
    private: false,
    mayBeSaved: true,
  };
}

const reportV1 = skill("report", "east", "drafts");
const reportV2 = skill("report", "west", "releases", "2");
const chart = skill("chart", "west", "labels");
const movedChart = { ...chart, sources: stated(["east"]) };
const retired = skill("archive", "east", "backups");
const namesake = {
  ...skill("local-archive", "session", "local copies"),
  name: retired.name,
  private: true,
  mayBeSaved: false,
};
const session = {
  scope: "session",
  entries: [
    {
      ...reportV1,
      sources: stated(["session-report"]),
      description: "Draft notes",
      private: true,
      mayBeSaved: false,
    },
    {
      ...chart,
      sources: stated(["session-chart"]),
      description: "Label notes",
      mayBeSaved: false,
    },
    namesake,
  ],
};
const initial = [
  { scope: "east", entries: [reportV1, retired] },
  { scope: "west", entries: [chart] },
  session,
];
const exchange = [
  { scope: "east", entries: [movedChart] },
  { scope: "west", entries: [reportV2] },
];

function recordingFile() {
  let text;
  return {
    writes: [],
    async read() {
      return text;
    },
    async replace(next) {
      this.writes.push(next);
      this.beforeReplace?.();
      text = next;
    },
  };
}

async function build(file, scopes) {
  const index = await openLocalIndex(file);
  for (const { scope, entries } of scopes) await index.add(scope, entries);
  return index;
}

function views(index) {
  const outside = {};
  for (const { scope } of initial) {
    outside[scope] = {};
    for (const { id } of [reportV1, chart, retired, namesake]) {
      outside[scope][id] = index.getOutsideScope(scope, id);
    }
  }
  return { all: index.all(), shareable: index.shareable(), outside };
}

// Only the privacy flag follows the report across versions.
const privateReport = { ...reportV2, private: true };

function assertSingleWrite(writes) {
  assert.equal(writes.length, 1);
  const saved = JSON.parse(writes[0]);
  saved.records.sort((a, b) => a.scope.localeCompare(b.scope));
  assert.deepEqual(saved, {
    version: 1,
    records: [
      { scope: "east", entry: movedChart },
      { scope: "west", entry: privateReport },
    ],
  });
}

async function publishExchange(file, writer, replacements) {
  const before = views(writer);
  file.writes.length = 0;
  file.beforeReplace = () => assert.deepEqual(views(writer), before);
  await writer.replaceScopes(replacements);
  assertSingleWrite(file.writes);

  // Replay the session first so the new report supersedes its older match.
  const freshFile = recordingFile();
  const fresh = await build(freshFile, [session, ...exchange]);
  const live = views(writer);
  assert.deepEqual(live, views(fresh));
  const liveChart = {
    ...movedChart,
    sources: stated(["session-chart", "east"]),
    description: "Label notes",
  };
  assert.deepEqual(live.all, [liveChart, namesake, privateReport]);
  assert.deepEqual(live.shareable, [liveChart]);
  assert.equal(writer.get(retired.id), undefined);
  assert.equal(writer.getOutsideScope("east", chart.id), undefined);
  assert.deepEqual(writer.getOutsideScope("west", chart.id), movedChart);
  assert.equal(writer.getOutsideScope("west", reportV2.id), undefined);
  assert.deepEqual(writer.getOutsideScope("east", reportV2.id), privateReport);

  const reopened = views(await openLocalIndex(file));
  assert.deepEqual(reopened, views(await openLocalIndex(freshFile)));
  assert.deepEqual(reopened.all, [movedChart, privateReport]);
  assert.deepEqual(reopened.shareable, [movedChart]);
  assert.deepEqual(reopened.outside, live.outside);
}

for (const replacements of [exchange, exchange.toReversed()]) {
  const order = replacements.map(({ scope }) => scope).join(" then ");

  test(`replaceScopes exchanges IDs with memory-only matches in one write (${order})`, async () => {
    const file = recordingFile();
    const writer = await build(file, initial);
    assert.equal(writer.get(reportV1.id).description, "Draft notes");
    assert.deepEqual(writer.get(retired.id), retired);
    assert.deepEqual(writer.get(namesake.id), namesake);
    await publishExchange(file, writer, replacements);
  });

  test(`a rejected exchange preserves saved and memory-only rows until retry (${order})`, async () => {
    const file = recordingFile();
    const writer = await build(file, initial);
    const before = views(writer);
    const savedBefore = await file.read();
    const reopenedBefore = views(await openLocalIndex(file));

    file.writes.length = 0;
    file.beforeReplace = () => {
      assert.deepEqual(views(writer), before);
      throw new Error("exchange rejected");
    };
    await assert.rejects(
      writer.replaceScopes(replacements),
      /exchange rejected/,
    );
    assertSingleWrite(file.writes);
    assert.equal(await file.read(), savedBefore);
    assert.deepEqual(views(writer), before);
    assert.deepEqual(views(await openLocalIndex(file)), reopenedBefore);

    await publishExchange(file, writer, replacements);
  });
}
