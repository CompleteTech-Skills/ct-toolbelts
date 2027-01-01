import test from "node:test";
import assert from "node:assert/strict";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const skill = (name, path) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit: "a".repeat(40),
});
const tool = (name) => ({
  kind: "tool",
  server: "sample-server",
  package: "npm:@example-org/sample-server@1.0.0",
  tools: [{ name, fingerprint: `sha256:${"b".repeat(64)}` }],
});
const ref = (kind, id) => ({ kind, id });
const load = (item) => ({
  type: "load",
  item,
  cause: "user",
  time: "2026-12-30T10:00:00.000Z",
  round: 1,
});
const entryFor = (version = "1.2.3") => {
  const belt = {
    format_version: 1,
    name: "shared",
    version,
    items: [skill("base", "skills/base")],
  };
  return {
    id: "loaded-library-id",
    origin: "imported",
    storedAt: "2026-12-30T10:00:00.000Z",
    name: belt.name,
    version,
    text: JSON.stringify(belt),
  };
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("an in-flight offer uses its initial session and candidate snapshot", async () => {
  const read = deferred();
  const originalRef = ref("tool", "original");
  const newerRef = ref("skill", "newer");
  const originalTool = tool("original-tool");
  const events = [load(originalRef)];
  const beltItems = [];
  const candidates = [{ ref: originalRef, item: originalTool }];
  const library = { get: () => read.promise };
  const loaded = { id: "loaded-library-id", version: "1.2.3" };

  const earlier = offerUpdateFromSession({
    library,
    loaded,
    beltItems,
    events,
    candidates,
  });
  events.splice(0, 1, load(newerRef));
  candidates.push({ ref: newerRef, item: skill("newer", "skills/newer") });
  originalTool.tools.push({
    name: "reused-tool-list-entry",
    fingerprint: `sha256:${"c".repeat(64)}`,
  });
  read.resolve(entryFor());

  const earlierResult = await earlier;
  assert.equal(earlierResult.status, "offered");
  assert.deepEqual(earlierResult.offer.gained, ["sample-server/original-tool"]);
  assert.deepEqual(earlierResult.offer.items.at(-1).tools, [
    { name: "original-tool", fingerprint: `sha256:${"b".repeat(64)}` },
  ]);

  const laterResult = await offerUpdateFromSession({
    library: { get: async () => entryFor() },
    loaded,
    beltItems,
    events,
    candidates,
  });
  assert.equal(laterResult.status, "offered");
  assert.deepEqual(laterResult.offer.gained, ["newer"]);
});

test("an in-flight request reports the version captured when it began", async () => {
  const read = deferred();
  const loaded = { id: "loaded-library-id", version: "1.2.3" };
  const pending = offerUpdateFromSession({
    library: { get: () => read.promise },
    loaded,
    beltItems: [],
    events: [],
    candidates: [],
  });
  loaded.version = "9.9.9";
  read.resolve(entryFor("1.3.0"));

  assert.deepEqual(await pending, {
    status: "changed",
    loadedVersion: "1.2.3",
    currentVersion: "1.3.0",
  });
});

test("missing metadata and no gains use the captured additions", async () => {
  const entry = entryFor();
  const missing = ref("skill", "missing");
  const missingResult = await offerUpdateFromSession({
    library: { get: async () => entry },
    loaded: { id: entry.id, version: entry.version },
    beltItems: [],
    events: [load(missing)],
    candidates: [],
  });
  assert.deepEqual(missingResult, {
    status: "missing-metadata",
    refs: [missing],
  });

  const existing = ref("skill", "existing");
  const noGains = await offerUpdateFromSession({
    library: { get: async () => entry },
    loaded: { id: entry.id, version: entry.version },
    beltItems: [existing],
    events: [load(existing)],
    candidates: [{ ref: existing, item: skill("base", "skills/base") }],
  });
  assert.deepEqual(noGains, { status: "no-gains" });
});
