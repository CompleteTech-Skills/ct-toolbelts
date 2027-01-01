import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { checkPinnedBeltsAgainstLibrary } from "../packages/core/src/pin-library-orphans.ts";

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameProject(a, b) {
  if (a === null || b === null || process.platform !== "win32") return a === b;
  return a.toLowerCase() === b.toLowerCase();
}

// Scan the small fixtures directly, keeping the first occurrence of each scope.
function referenceReport(pins, listing) {
  const unreadable = [...new Set(listing.unreadable)].sort();
  const report = { found: [], unmatched: [], inconclusive: [], unreadable };
  const belts = [...new Set(pins.map((pin) => pin.belt))].sort();

  for (const belt of belts) {
    const scopes = [];
    for (const pin of pins) {
      if (pin.belt !== belt) continue;
      const project = pin.project === null ? null : resolve(pin.project);
      if (
        !scopes.some(
          (s) => s.agent === pin.agent && sameProject(s.project, project),
        )
      ) {
        scopes.push({ agent: pin.agent, project });
      }
    }
    scopes.sort(
      (a, b) =>
        compare(a.agent, b.agent) || compare(a.project ?? "", b.project ?? ""),
    );

    const entries = [];
    for (const { id, origin, name, version } of listing.entries) {
      if (name === belt && !entries.some((entry) => entry.id === id)) {
        entries.push({ id, origin, name, version });
      }
    }
    if (entries.length) {
      entries.sort(
        (a, b) => compare(a.origin, b.origin) || compare(a.id, b.id),
      );
      report.found.push({ belt, scopes, entries });
    } else if (unreadable.length) {
      report.inconclusive.push({ belt, scopes, unreadable: [...unreadable] });
    } else {
      report.unmatched.push({ belt, scopes });
    }
  }
  return report;
}

function pin(belt, agent, project) {
  return Object.freeze({ belt, agent, project });
}

test("interleaved pins match the full reference report in either input order", () => {
  const pins = [
    pin("shared", "pi", "/work/temp/../MiXeD/"),
    pin("zulu", "codex", null),
    pin("shared", "codex", "/work/mixed"),
    pin("Shared", "pi", "/work/MiXeD"),
    pin("shared", "pi", null),
    pin("alpha", "codex", null),
    pin("shared", "codex", "/work/MiXeD"),
    pin("shared", "pi", "/work/./MiXeD"),
    pin("shared", "codex", null),
    pin("shared", "pi", "/work/mixed"),
    pin("shared", "pi", "/work/apple"),
    pin("shared", "pi", null),
    pin("Shared", "pi", "/work/./MiXeD"),
    pin("shared", "codex", "/work/mixed"),
  ];
  const entries = Object.freeze(
    [
      { id: "b", origin: "saved", name: "shared", version: "2.0.0" },
      { id: "c", origin: "imported", name: "shared", version: "1.0.0" },
      { id: "a", origin: "saved", name: "alpha", version: "1.0.0" },
      { id: "b", origin: "saved", name: "shared", version: "3.0.0" },
    ].map(Object.freeze),
  );

  for (const order of [pins, pins.toReversed()]) {
    Object.freeze(order);
    for (const unreadable of [[], ["z.json", "a.json", "z.json"]]) {
      const listing = Object.freeze({
        entries,
        unreadable: Object.freeze(unreadable),
      });
      assert.deepEqual(
        checkPinnedBeltsAgainstLibrary(order, listing),
        referenceReport(order, listing),
      );
    }
  }
});

test("invalid projects are rejected even after a matching belt and agent", () => {
  const global = pin("shared", "pi", null);
  for (const project of [
    "",
    "relative/path",
    "/work/bad\0path",
    undefined,
    42,
    {},
  ]) {
    const pins = Object.freeze([global, pin("shared", "pi", project)]);
    assert.throws(
      () =>
        checkPinnedBeltsAgainstLibrary(pins, { entries: [], unreadable: [] }),
      {
        name: "TypeError",
        message: "project must be null or an absolute path",
      },
    );
  }
});

test("one frequently pinned belt takes a linear number of pin property reads", () => {
  const scopes = [{ agent: "codex", project: null }];
  for (let i = 0; i < 4096; i++) {
    const project = resolve("/work", String(i).padStart(4, "0"));
    scopes.push({ agent: "codex", project });
  }

  let reads = 0;
  const pins = [...scopes.toReversed(), ...scopes].map(
    ({ agent, project }) => ({
      get belt() {
        reads++;
        return "shared";
      },
      get agent() {
        reads++;
        return agent;
      },
      get project() {
        reads++;
        return project;
      },
    }),
  );

  const report = checkPinnedBeltsAgainstLibrary(pins, {
    entries: [],
    unreadable: [],
  });
  assert.ok(
    reads <= 8 * pins.length,
    `${reads} property reads for ${pins.length} pins`,
  );
  assert.deepEqual(report, {
    found: [],
    unmatched: [{ belt: "shared", scopes }],
    inconclusive: [],
    unreadable: [],
  });
});
