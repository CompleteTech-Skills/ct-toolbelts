import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

function commit(index) {
  return index.toString(16).padStart(40, "0");
}

function fingerprint(index) {
  return `sha256:${index.toString(16).padStart(64, "0")}`;
}

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "one-time",
    operations: [...OPERATIONS],
    ...overrides,
  };
}

function wrapToolFactsWithCounter(facts) {
  let slotReads = 0;
  let serverReads = 0;
  let nameReads = 0;
  let fingerprintReads = 0;

  const trackedFacts = facts.map((fact) => {
    if (fact === null || typeof fact !== "object") return fact;
    return new Proxy(fact, {
      get(target, prop, receiver) {
        if (prop === "server") serverReads += 1;
        else if (prop === "name") nameReads += 1;
        else if (prop === "fingerprint") fingerprintReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
  });

  const proxyArray = new Proxy(trackedFacts, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        slotReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  return {
    toolFacts: proxyArray,
    counts: () => ({
      slotReads,
      serverReads,
      nameReads,
      fingerprintReads,
    }),
  };
}

test("large valid mixed belt with reversed facts indexes tool facts linearly", () => {
  const serverCount = 10;
  const toolsPerServer = 40;
  const totalTools = serverCount * toolsPerServer;
  const totalSkills = 100;

  const items = [];
  const skillFacts = [];
  const rawToolFacts = [];

  for (let i = 0; i < totalSkills; i += 1) {
    const repo = `github.com/example/skills-${i % 5}`;
    const path = `skills/skill-${i}`;
    const c = commit(i + 1);
    items.push({ kind: "skill", name: `skill-${i}`, repo, path, commit: c });
    skillFacts.push({
      repo,
      path,
      commit: c,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: "never-ask",
        operations: ["load"],
        itemId: `${repo}/${path}`,
        approvedVersion: c,
      }),
    });
  }

  for (let s = 0; s < serverCount; s += 1) {
    const server = `server-${s}`;
    const tools = [];
    for (let t = 0; t < toolsPerServer; t += 1) {
      const idx = s * toolsPerServer + t + 1;
      const name = `tool-${t}`;
      const fp = fingerprint(idx);
      tools.push({ name, fingerprint: fp });
      rawToolFacts.push({
        server,
        name,
        fingerprint: fp,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["load"],
          itemId: `${server}/${name}`,
          approvedVersion: fp,
        }),
      });
    }
    items.push({ kind: "tool", server, tools });
  }

  const reversedSkillFacts = [...skillFacts].reverse();
  const reversedToolFacts = [...rawToolFacts].reverse();
  const tracked = wrapToolFactsWithCounter(reversedToolFacts);

  const result = decideMixedBelt({
    belt: { items },
    operation: "load",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
    }),
    skillFacts: reversedSkillFacts,
    toolFacts: tracked.toolFacts,
  });

  assert.equal(result.length, totalSkills + totalTools);
  assert.equal(Object.isFrozen(result), true);
  assert.ok(result.every(Object.isFrozen));

  for (let i = 0; i < totalSkills; i += 1) {
    assert.equal(result[i].kind, "skill");
    assert.equal(result[i].outcome, "allowed");
    assert.equal(result[i].requiresHumanApproval, false);
  }
  for (let i = 0; i < totalTools; i += 1) {
    const s = Math.floor(i / toolsPerServer);
    const t = i % toolsPerServer;
    const entry = result[totalSkills + i];
    assert.equal(entry.kind, "tool");
    assert.equal(entry.server, `server-${s}`);
    assert.equal(entry.name, `tool-${t}`);
    assert.equal(entry.itemId, `server-${s}/tool-${t}`);
    assert.equal(entry.version, fingerprint(i + 1));
    assert.equal(entry.outcome, "allowed");
    assert.equal(entry.requiresHumanApproval, false);
  }

  const counts = tracked.counts();
  // Without an index, scanning every fact per tool would visit totalTools * totalTools = 160,000 times.
  assert.equal(counts.slotReads, totalTools);
  assert.equal(counts.serverReads, totalTools);
  assert.equal(counts.nameReads, totalTools);
  assert.equal(counts.fingerprintReads, totalTools * 2);
});

test("repeated tool names on different servers stay strictly isolated", () => {
  const fpAlpha = fingerprint(101);
  const fpBeta = fingerprint(102);
  const fpGamma = fingerprint(103);

  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv-alpha",
        tools: [{ name: "run", fingerprint: fpAlpha }],
      },
      {
        kind: "tool",
        server: "srv-beta",
        tools: [{ name: "run", fingerprint: fpBeta }],
      },
      {
        kind: "tool",
        server: "srv-gamma",
        tools: [{ name: "run", fingerprint: fpGamma }],
      },
    ],
  };

  const tracked = wrapToolFactsWithCounter([
    {
      server: "srv-gamma",
      name: "run",
      fingerprint: fpAlpha, // mismatched fingerprint on gamma
      isNewItem: false,
      scan: "passed",
    },
    {
      server: "srv-beta",
      name: "run",
      fingerprint: fpBeta,
      scan: "failed",
    },
    {
      server: "srv-alpha",
      name: "run",
      fingerprint: fpAlpha,
      isNewItem: false,
      scan: "passed",
      evidence: makeEvidence({
        setting: "never-ask",
        operations: ["load"],
        itemId: "srv-alpha/run",
        approvedVersion: fpAlpha,
      }),
    },
  ]);

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
    }),
    skillFacts: [],
    toolFacts: tracked.toolFacts,
  });

  assert.deepEqual(
    result.map(({ itemId, outcome, reason, requiresHumanApproval }) => ({
      itemId,
      outcome,
      reason,
      requiresHumanApproval,
    })),
    [
      {
        itemId: "srv-alpha/run",
        outcome: "allowed",
        reason: result[0].reason,
        requiresHumanApproval: false,
      },
      {
        itemId: "srv-beta/run",
        outcome: "paused",
        reason: result[1].reason,
        requiresHumanApproval: true,
      },
      {
        itemId: "srv-gamma/run",
        outcome: "unverified",
        reason:
          "Tool fingerprint evidence does not match the exact belt fingerprint.",
        requiresHumanApproval: true,
      },
    ],
  );
  assert.equal(tracked.counts().slotReads, 3);
});

test("distinguishes missing, mismatched, and competing tool evidence", () => {
  const fpA = fingerprint(1);
  const fpB = fingerprint(2);
  const fpC = fingerprint(3);

  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv",
        tools: [
          { name: "missing", fingerprint: fpA },
          { name: "mismatch", fingerprint: fpA },
          { name: "competing", fingerprint: fpA },
          { name: "competing-same-fp", fingerprint: fpA },
          { name: "failed-other-fp", fingerprint: fpA },
        ],
      },
    ],
  };

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
    }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "mismatch",
        fingerprint: fpB,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "competing",
        fingerprint: fpA,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "competing",
        fingerprint: fpB,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "competing-same-fp",
        fingerprint: fpA,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "competing-same-fp",
        fingerprint: fpA,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "failed-other-fp",
        fingerprint: fpA,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "failed-other-fp",
        fingerprint: fpC,
        scan: "failed",
      },
    ],
  });

  assert.deepEqual(
    result.map(({ name, outcome, reason, requiresHumanApproval }) => ({
      name,
      outcome,
      reason,
      requiresHumanApproval,
    })),
    [
      {
        name: "missing",
        outcome: "unverified",
        reason:
          "Tool fingerprint evidence is missing for this server and tool.",
        requiresHumanApproval: true,
      },
      {
        name: "mismatch",
        outcome: "unverified",
        reason:
          "Tool fingerprint evidence does not match the exact belt fingerprint.",
        requiresHumanApproval: true,
      },
      {
        name: "competing",
        outcome: "unverified",
        reason: "More than one tool fact matches this server and tool.",
        requiresHumanApproval: true,
      },
      {
        name: "competing-same-fp",
        outcome: "unverified",
        reason: "More than one tool fact matches this server and tool.",
        requiresHumanApproval: true,
      },
      {
        name: "failed-other-fp",
        outcome: "unverified",
        reason: "More than one tool fact matches this server and tool.",
        requiresHumanApproval: true,
      },
    ],
  );
  assert.equal(Object.isFrozen(result), true);
  assert.ok(result.every(Object.isFrozen));
});

test("failed scan for the exact version pauses download and load under every setting even with competing facts", () => {
  const fpExact = fingerprint(10);
  const fpOther = fingerprint(20);
  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv",
        tools: [{ name: "exec", fingerprint: fpExact }],
      },
    ],
  };

  for (const operation of ["download", "load"]) {
    for (const setting of SETTINGS) {
      const result = decideMixedBelt({
        belt,
        operation,
        scope: "belt",
        scopeId: "belt:index-test",
        setting,
        evidence: makeEvidence({ setting, operations: [operation] }),
        skillFacts: [],
        toolFacts: [
          {
            server: "srv",
            name: "exec",
            fingerprint: fpOther,
            isNewItem: false,
            scan: "passed",
          },
          {
            server: "srv",
            name: "exec",
            fingerprint: fpExact,
            isNewItem: false,
            scan: "failed",
          },
        ],
      });
      assert.equal(result.length, 1);
      assert.equal(Object.isFrozen(result[0]), true);
      assert.equal(result[0].outcome, "paused", `${operation}/${setting}`);
      assert.equal(
        result[0].requiresHumanApproval,
        true,
        `${operation}/${setting}`,
      );
    }
  }
});

test("compares complete frozen output and reasons across all operations", () => {
  const cSkill = commit(7);
  const fpTool = fingerprint(7);
  const belt = {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: "github.com/example/skills",
        path: "alpha",
        commit: cSkill,
      },
      {
        kind: "tool",
        server: "srv",
        tools: [{ name: "read", fingerprint: fpTool }],
      },
    ],
  };

  const singleSkillEvidence = makeEvidence({
    itemId: "github.com/example/skills/alpha",
    approvedVersion: cSkill,
    operations: ["load"],
  });
  const singleToolEvidence = makeEvidence({
    itemId: "srv/read",
    approvedVersion: fpTool,
    operations: ["load"],
  });

  for (const operation of OPERATIONS) {
    const result = decideMixedBelt({
      belt,
      operation,
      scope: "belt",
      scopeId: "belt:index-test",
      setting: "one-time",
      evidence: makeEvidence({ operations: ["search", "unload"] }),
      skillFacts: [
        {
          repo: "github.com/example/skills",
          path: "alpha",
          commit: cSkill,
          isNewItem: false,
          scan: "passed",
          evidence: singleSkillEvidence,
        },
      ],
      toolFacts: [
        {
          server: "srv",
          name: "read",
          fingerprint: fpTool,
          isNewItem: false,
          scan: "passed",
          evidence: singleToolEvidence,
        },
      ],
    });

    assert.equal(Object.isFrozen(result), true);
    assert.ok(result.every(Object.isFrozen));

    if (operation === "search") {
      assert.deepEqual(
        result.map((d) => ({
          kind: d.kind,
          itemId: d.itemId,
          outcome: d.outcome,
          requiresHumanApproval: d.requiresHumanApproval,
        })),
        [
          {
            kind: "skill",
            itemId: "github.com/example/skills/alpha",
            outcome: "allowed",
            requiresHumanApproval: false,
          },
          {
            kind: "tool",
            itemId: "srv/read",
            outcome: "approval-required",
            requiresHumanApproval: true,
          },
        ],
      );
    } else if (operation === "load") {
      assert.deepEqual(
        result.map((d) => ({
          kind: d.kind,
          itemId: d.itemId,
          outcome: d.outcome,
          requiresHumanApproval: d.requiresHumanApproval,
        })),
        [
          {
            kind: "skill",
            itemId: "github.com/example/skills/alpha",
            outcome: "allowed",
            requiresHumanApproval: false,
          },
          {
            kind: "tool",
            itemId: "srv/read",
            outcome: "allowed",
            requiresHumanApproval: false,
          },
        ],
      );
    } else {
      assert.deepEqual(
        result.map((d) => ({
          kind: d.kind,
          itemId: d.itemId,
          outcome: d.outcome,
          requiresHumanApproval: d.requiresHumanApproval,
        })),
        [
          {
            kind: "skill",
            itemId: "github.com/example/skills/alpha",
            outcome: "approval-required",
            requiresHumanApproval: true,
          },
          {
            kind: "tool",
            itemId: "srv/read",
            outcome: "approval-required",
            requiresHumanApproval: true,
          },
        ],
      );
    }

    // Compare against independent small single-item calls.
    const expectedSkill = decideMixedBelt({
      belt: { items: [belt.items[0]] },
      operation,
      scope: "belt",
      scopeId: "belt:index-test",
      setting: "one-time",
      evidence: makeEvidence({ operations: ["search", "unload"] }),
      skillFacts: [
        {
          repo: "github.com/example/skills",
          path: "alpha",
          commit: cSkill,
          isNewItem: false,
          scan: "passed",
          evidence: singleSkillEvidence,
        },
      ],
      toolFacts: [],
    })[0];
    const expectedTool = decideMixedBelt({
      belt: { items: [belt.items[1]] },
      operation,
      scope: "belt",
      scopeId: "belt:index-test",
      setting: "one-time",
      evidence: makeEvidence({ operations: ["search", "unload"] }),
      skillFacts: [],
      toolFacts: [
        {
          server: "srv",
          name: "read",
          fingerprint: fpTool,
          isNewItem: false,
          scan: "passed",
          evidence: singleToolEvidence,
        },
      ],
    })[0];

    assert.deepEqual(result, [expectedSkill, expectedTool], operation);
  }
});

test("unload keeps separate evidence and does not treat duplicate failed scan as paused", () => {
  const fp = fingerprint(33);
  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv",
        tools: [{ name: "cleanup", fingerprint: fp }],
      },
    ],
  };

  const single = decideMixedBelt({
    belt,
    operation: "unload",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "one-time",
    evidence: makeEvidence({
      itemId: "srv/cleanup",
      approvedVersion: fp,
      operations: ["unload"],
    }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "cleanup",
        fingerprint: fp,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  assert.equal(single[0].outcome, "allowed");
  assert.equal(single[0].requiresHumanApproval, false);

  const duplicate = decideMixedBelt({
    belt,
    operation: "unload",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "never-ask",
    evidence: makeEvidence({ setting: "never-ask", operations: ["unload"] }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "cleanup",
        fingerprint: fp,
        isNewItem: false,
        scan: "failed",
      },
      {
        server: "srv",
        name: "cleanup",
        fingerprint: fp,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  assert.equal(duplicate[0].outcome, "unverified");
  assert.equal(
    duplicate[0].reason,
    "More than one tool fact matches this server and tool.",
  );
  assert.equal(duplicate[0].requiresHumanApproval, true);
});

test("explicit per-item undefined evidence overrides belt-level evidence", () => {
  const fp = fingerprint(44);
  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv",
        tools: [
          { name: "with-default", fingerprint: fp },
          { name: "with-override", fingerprint: fp },
        ],
      },
    ],
  };

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:index-test",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
      itemId: "srv/with-default",
      approvedVersion: fp,
    }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "with-default",
        fingerprint: fp,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "with-override",
        fingerprint: fp,
        isNewItem: false,
        scan: "passed",
        evidence: undefined,
      },
    ],
  });

  assert.equal(result[0].outcome, "allowed");
  assert.equal(result[1].outcome, "approval-required");
});
