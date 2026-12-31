import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { auditIndexScopeContribution } from "../packages/core/src/index-scope-contribution-audit.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const entry = (id, version, options = {}) => ({
  id,
  name: options.name ?? id,
  version,
  kind: { value: "skill", origin: "stated" },
  sources: { value: [options.source ?? "fixture"], origin: "stated" },
  private: options.private ?? false,
  mayBeSaved: true,
});

async function withIndex(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "scope-contribution-audit-")),
  );
  try {
    await run(nodeIndexFile(path.join(folder, "index.json")));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("audits contribution loss, shared membership, version changes and additions without writes", async () => {
  await withIndex(async (file) => {
    let index = await openLocalIndex(file);
    const scope = "refresh:incoming";
    const ids = [
      "skill:shared",
      "skill:personal",
      "skill:retired",
      "skill:versioned",
    ];
    const prior = [
      entry(ids[0], "1", { source: "public" }),
      entry(ids[1], "1", { source: "personal", private: true }),
      entry(ids[2], "1"),
      entry(ids[3], "1"),
    ];
    await index.replaceScope(scope, prior);
    await index.replaceScope("saved:shared", [
      entry(ids[0], "1", { source: "personal", private: true }),
    ]);
    await index.replaceScope("saved:versioned", [
      entry(ids[3], "1", { source: "saved" }),
    ]);
    const before = await file.read();
    const incoming = [
      entry(ids[1], "1", { source: "personal", private: true }),
      entry(ids[3], "2"),
      entry("skill:new", "1"),
    ];
    const report = auditIndexScopeContribution({
      index,
      scope,
      priorScopeIds: ids,
      currentEntries: prior,
      incomingEntries: incoming,
    });
    assert.deepEqual(report, {
      removedContributions: ["skill:retired", "skill:shared"],
      disappearingEntries: ["skill:retired"],
      suppliedElsewhere: ["skill:shared"],
      newlyPresent: ["skill:new"],
      changedVersions: ["skill:versioned"],
      counts: {
        removedContributions: 2,
        disappearingEntries: 1,
        suppliedElsewhere: 1,
        newlyPresent: 1,
        changedVersions: 1,
      },
    });
    assert.equal(await file.read(), before, "audit performs no writes");

    let fixtureText = before;
    const fixture = await openLocalIndex({
      async read() {
        return fixtureText;
      },
      async replace(text) {
        fixtureText = text;
      },
    });
    await fixture.replaceScope(scope, incoming);
    const predicted = new Set(
      [...ids, "skill:new"].filter(
        (id) =>
          id === "skill:shared" ||
          id === "skill:versioned" ||
          id === "skill:personal" ||
          id === "skill:new",
      ),
    );
    assert.deepEqual(
      fixture.all().map((value) => value.id),
      [...predicted].sort(),
    );
    await index.replaceScope(scope, incoming);
    assert.deepEqual(
      index.all().map((value) => value.id),
      fixture.all().map((value) => value.id),
    );
    await index.replaceScope(scope, incoming);
    assert.deepEqual(
      index.all().map((value) => value.id),
      fixture.all().map((value) => value.id),
    );
    index = await openLocalIndex(file);
    const repeated = auditIndexScopeContribution({
      index,
      scope,
      priorScopeIds: incoming.map((value) => value.id),
      currentEntries: incoming,
      incomingEntries: incoming,
    });
    assert.deepEqual(repeated.counts, {
      removedContributions: 0,
      disappearingEntries: 0,
      suppliedElsewhere: 0,
      newlyPresent: 0,
      changedVersions: 0,
    });
  });
});

test("empty replacement predicts full disappearance while reopened state is honored", async () => {
  await withIndex(async (file) => {
    const scope = "refresh:empty";
    let index = await openLocalIndex(file);
    const only = entry("skill:only", "1");
    await index.replaceScope(scope, [only]);
    index = await openLocalIndex(file);
    const report = auditIndexScopeContribution({
      index,
      scope,
      priorScopeIds: [only.id],
      currentEntries: [only],
      incomingEntries: [],
    });
    assert.deepEqual(report.disappearingEntries, [only.id]);
    assert.deepEqual(report.newlyPresent, []);
    const fixture = await openLocalIndex({
      async read() {
        return await file.read();
      },
      async replace() {},
    });
    await fixture.replaceScope(scope, []);
    assert.deepEqual(fixture.all(), []);
  });
});
