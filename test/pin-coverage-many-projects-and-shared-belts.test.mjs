import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { comparePinCoverageAcrossProjects } from "../packages/picker/src/pin-coverage-project-intersection.ts";

function sameProjectPath(left, right) {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function referenceComparePinCoverage(pins, agent, projects) {
  if (projects.length === 0) {
    return { emptySelection: true, projects: [], shared: [], onlySome: [] };
  }

  const projectResults = projects.map((project) => {
    const seen = new Set();
    const belts = [];
    for (const pin of pins) {
      if (pin.agent !== agent) continue;
      if (pin.project !== null && !sameProjectPath(pin.project, project.path)) {
        continue;
      }
      if (!seen.has(pin.belt)) {
        seen.add(pin.belt);
        belts.push(pin.belt);
      }
    }
    return { ...project, belts };
  });

  const beltProjects = new Map();
  for (const project of projectResults) {
    for (const belt of project.belts) {
      const names = beltProjects.get(belt) ?? [];
      names.push(project.name);
      beltProjects.set(belt, names);
    }
  }

  const shared = [];
  const onlySome = [];
  for (const [belt, names] of beltProjects) {
    if (names.length === projectResults.length) {
      const everySession = pins.some(
        (pin) =>
          pin.agent === agent && pin.belt === belt && pin.project === null,
      );
      const projectPins = projectResults
        .filter((project) =>
          pins.some(
            (pin) =>
              pin.agent === agent &&
              pin.belt === belt &&
              pin.project !== null &&
              sameProjectPath(pin.project, project.path),
          ),
        )
        .map((project) => project.name);
      shared.push({
        belt,
        source:
          everySession && projectPins.length > 0
            ? "every-session-and-project-pins"
            : everySession
              ? "every-session"
              : "project-pins",
        projectPins,
      });
    } else {
      onlySome.push({ belt, projects: names });
    }
  }

  return {
    emptySelection: false,
    projects: projectResults,
    shared,
    onlySome,
  };
}

function readOnlyMemoryStore(pins) {
  let listCalls = 0;
  let recordAccesses = 0;
  const wrappedPins = pins.map(
    (pin) =>
      new Proxy(pin, {
        get(target, prop, receiver) {
          if (prop === "agent" || prop === "belt" || prop === "project") {
            recordAccesses += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
  );

  return {
    store: {
      async list() {
        listCalls += 1;
        return wrappedPins;
      },
    },
    get listCalls() {
      return listCalls;
    },
    get recordAccesses() {
      return recordAccesses;
    },
  };
}

test("matches reference on repeated labels, path aliases, interleaved global/specific pins, and other agents", async () => {
  const alpha = resolve("/synthetic/workspace/alpha");
  const beta = resolve("/synthetic/workspace/beta");
  const gamma = resolve("/synthetic/workspace/gamma");
  const alphaAlias = join(alpha, "..", "alpha");
  const betaAlias = join(beta, "nested", "..");
  const gammaAlias = join(gamma, ".");

  const pins = [
    // Explicit project pin appears BEFORE its global pin later in the list.
    { belt: "early-specific", agent: "codex", project: alphaAlias },
    // Same belt for another agent must not leak into codex results.
    { belt: "early-specific", agent: "pi", project: null },
    { belt: "global-first", agent: "codex", project: null },
    { belt: "partial-only", agent: "codex", project: betaAlias },
    // Same belt for other agents.
    { belt: "global-first", agent: "claude-code", project: alpha },
    { belt: "other-agent-only", agent: "antigravity", project: null },
    // Explicit pin for beta on early-specific, then duplicate alpha pin.
    { belt: "early-specific", agent: "codex", project: beta },
    { belt: "early-specific", agent: "codex", project: alpha },
    // Global pin for early-specific appears AFTER explicit pins.
    { belt: "early-specific", agent: "codex", project: null },
    // Interleaved belt pinned explicitly to every project without a global pin.
    { belt: "all-explicit", agent: "codex", project: gammaAlias },
    { belt: "global-then-specific", agent: "codex", project: null },
    { belt: "all-explicit", agent: "codex", project: alpha },
    { belt: "global-then-specific", agent: "codex", project: beta },
    { belt: "all-explicit", agent: "codex", project: betaAlias },
    // Duplicate global pin should not alter order or create duplicate entries.
    { belt: "global-first", agent: "codex", project: null },
    // Alpha-only pin for codex, also pinned globally for pi.
    { belt: "alpha-only", agent: "codex", project: alpha },
    { belt: "alpha-only", agent: "pi", project: null },
  ];

  // Repeated project labels ("Service") with different paths, plus a path alias.
  const projects = [
    { name: "Service", path: alphaAlias },
    { name: "Service", path: beta },
    { name: "Worker", path: gamma },
  ];

  const expected = referenceComparePinCoverage(pins, "codex", projects);
  const memory = readOnlyMemoryStore(pins);
  const actual = await comparePinCoverageAcrossProjects({
    store: memory.store,
    agent: "codex",
    projects,
  });

  assert.deepEqual(actual, expected);
  assert.equal(memory.listCalls, 1);
  assert.deepEqual(actual.projects[0].belts, [
    "early-specific",
    "global-first",
    "global-then-specific",
    "all-explicit",
    "alpha-only",
  ]);
  assert.deepEqual(actual.projects[1].belts, [
    "global-first",
    "partial-only",
    "early-specific",
    "global-then-specific",
    "all-explicit",
  ]);
  assert.deepEqual(actual.projects[2].belts, [
    "global-first",
    "early-specific",
    "all-explicit",
    "global-then-specific",
  ]);
  assert.deepEqual(
    actual.shared.find((entry) => entry.belt === "early-specific"),
    {
      belt: "early-specific",
      source: "every-session-and-project-pins",
      projectPins: ["Service", "Service"],
    },
  );
  assert.deepEqual(
    actual.shared.find((entry) => entry.belt === "global-first"),
    {
      belt: "global-first",
      source: "every-session",
      projectPins: [],
    },
  );
  assert.deepEqual(
    actual.shared.find((entry) => entry.belt === "all-explicit"),
    {
      belt: "all-explicit",
      source: "project-pins",
      projectPins: ["Service", "Service", "Worker"],
    },
  );
});

test("matches reference when the same resolved path is selected twice via alias", async () => {
  const alpha = resolve("/synthetic/alias-root/alpha");
  const pins = [
    { belt: "explicit", agent: "codex", project: alpha },
    { belt: "global", agent: "codex", project: null },
    { belt: "explicit", agent: "codex", project: null },
  ];
  const projects = [
    { name: "Primary", path: alpha },
    { name: "Alias", path: join(alpha, "..", "alpha") },
  ];

  const expected = referenceComparePinCoverage(pins, "codex", projects);
  const memory = readOnlyMemoryStore(pins);
  const actual = await comparePinCoverageAcrossProjects({
    store: memory.store,
    agent: "codex",
    projects,
  });

  assert.deepEqual(actual, expected);
  assert.equal(memory.listCalls, 1);
});

test("handles an empty selection without reading the store", async () => {
  const pins = [{ belt: "global", agent: "codex", project: null }];
  const memory = readOnlyMemoryStore(pins);
  const actual = await comparePinCoverageAcrossProjects({
    store: memory.store,
    agent: "codex",
    projects: [],
  });

  assert.deepEqual(actual, referenceComparePinCoverage(pins, "codex", []));
  assert.equal(memory.listCalls, 0);
  assert.equal(memory.recordAccesses, 0);
});

test("handles an agent with no matching pins", async () => {
  const alpha = resolve("/synthetic/no-match/alpha");
  const beta = resolve("/synthetic/no-match/beta");
  const pins = [
    { belt: "shared", agent: "pi", project: null },
    { belt: "shared", agent: "pi", project: alpha },
    { belt: "shared", agent: "claude-code", project: beta },
  ];
  const projects = [
    { name: "Alpha", path: alpha },
    { name: "Beta", path: beta },
  ];

  const expected = referenceComparePinCoverage(pins, "codex", projects);
  const memory = readOnlyMemoryStore(pins);
  const actual = await comparePinCoverageAcrossProjects({
    store: memory.store,
    agent: "codex",
    projects,
  });

  assert.deepEqual(actual, expected);
  assert.equal(memory.listCalls, 1);
  assert.equal(memory.recordAccesses, pins.length);
});

test("scales without rescanning input records across many projects and shared belts", async () => {
  const projectCount = 40;
  const sharedBeltCount = 30;
  const projects = Array.from({ length: projectCount }, (_, index) => {
    const base = resolve("/synthetic/matrix", `project-${index}`);
    return {
      // Repeat project labels to verify indexing keys by resolved path, not name.
      name: `Group-${index % 5}`,
      path: index % 2 === 0 ? base : join(base, "..", `project-${index}`),
    };
  });

  const pins = [];
  for (let b = 0; b < sharedBeltCount; b += 1) {
    const belt = `shared-${b}`;
    if (b % 3 === 0) {
      // Explicit pin for every project, global pin added later.
      for (const project of projects) {
        pins.push({
          belt,
          agent: "codex",
          project: resolve(project.path),
        });
      }
      pins.push({ belt, agent: "codex", project: null });
    } else if (b % 3 === 1) {
      // Global only for codex.
      pins.push({ belt, agent: "codex", project: null });
    } else {
      // Explicit only for every project.
      for (const project of projects) {
        pins.push({
          belt,
          agent: "codex",
          project: resolve(project.path),
        });
      }
    }
    // Same belt pinned for another agent.
    pins.push({ belt, agent: "pi", project: null });
  }

  // Add partial belts affecting subsets of projects.
  for (let i = 0; i < 10; i += 1) {
    pins.push({
      belt: `partial-${i}`,
      agent: "codex",
      project: resolve(projects[i].path),
    });
  }

  const expected = referenceComparePinCoverage(pins, "codex", projects);
  const memory = readOnlyMemoryStore(pins);
  const actual = await comparePinCoverageAcrossProjects({
    store: memory.store,
    agent: "codex",
    projects,
  });

  assert.deepEqual(actual, expected);
  assert.equal(memory.listCalls, 1);
  // Each pin record should be read at most once (agent, belt, project).
  assert.ok(
    memory.recordAccesses <= pins.length * 3,
    `expected at most ${pins.length * 3} record property accesses, got ${memory.recordAccesses}`,
  );
  assert.equal(actual.shared.length, sharedBeltCount);
  assert.equal(actual.onlySome.length, 10);
});
