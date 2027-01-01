import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientReasonIntersections } from "../packages/picker/src/recipient-reason-intersections.ts";
import {
  recipientRemainderByServerSection,
  summarizeRecipientRemainderByServer,
  withRecipientRemainderByServer,
} from "../packages/picker/src/recipient-remainder-by-server.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const fp = (digit) => `sha256:${digit.repeat(64)}`;

const INTERSECTION_LABELS = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

const REMAINDER_LABELS = {
  "repo-no-access": "Repository not accessible",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

const REASON_ORDER = [
  "repo-no-access",
  "repo-not-checked",
  "server-without-address",
  "server-presence-not-checked",
];

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: COMMIT,
});

const server = (name, toolDefs, extra = {}) => ({
  kind: "tool",
  server: name,
  ...extra,
  tools: toolDefs.map(([toolName, fingerprint]) => ({
    name: toolName,
    fingerprint,
  })),
});

const formChoices = (html) =>
  [...html.matchAll(/name="choice"\s+value="([^"]+)"/g)].map((m) => m[1]);

const choiceValues = (reviewId, choice) => ({
  action: [RECIPIENT_CHOICE_ACTION],
  reviewId: [reviewId],
  choice: [choice],
});

function itemKey(item) {
  if (item.kind === "skill") {
    return JSON.stringify([
      "skill",
      item.name,
      item.repo,
      item.path,
      item.commit,
    ]);
  }
  return JSON.stringify([
    "tool",
    item.server,
    item.package ?? null,
    item.url ?? null,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

/**
 * Derive expected available/unavailable counts and reason remainders by
 * walking original item positions, counting tools and servers separately.
 */
function walkPositions(items, availability) {
  const unavailableByKey = new Map(
    availability.unavailable.map((entry) => [itemKey(entry.item), entry]),
  );
  const availableKeys = new Set(availability.available.map(itemKey));

  const availablePositions = [];
  const unavailablePositions = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const key = itemKey(item);
    const unavailable = unavailableByKey.get(key);
    if (unavailable !== undefined) {
      assert.equal(availableKeys.has(key), false);
      unavailablePositions.push({
        index,
        item,
        reason: unavailable.reason,
        tools: item.kind === "tool" ? item.tools.map((t) => t.name) : [],
      });
    } else {
      assert.equal(availableKeys.has(key), true);
      availablePositions.push({ index, item });
    }
  }

  const countRecords = (records) => {
    let skills = 0;
    let servers = 0;
    let tools = 0;
    for (const record of records) {
      if (record.item.kind === "skill") {
        skills += 1;
      } else {
        servers += 1;
        tools += record.item.tools.length;
      }
    }
    return { skills, servers, tools };
  };

  const availableCounts = countRecords(availablePositions);
  const unavailableCounts = countRecords(unavailablePositions);

  const presentReasons = REASON_ORDER.filter((reason) =>
    unavailablePositions.some((entry) => entry.reason === reason),
  );

  const expectedIntersections = presentReasons.map((excludedReason) => {
    const remaining = unavailablePositions.filter(
      (entry) => entry.reason !== excludedReason,
    );
    const remainderGroups = REASON_ORDER.flatMap((reason) => {
      const entries = remaining.filter((entry) => entry.reason === reason);
      if (entries.length === 0) return [];
      const skills = entries
        .filter((entry) => entry.item.kind === "skill")
        .map((entry) => entry.item.name);
      const servers = entries
        .filter((entry) => entry.item.kind === "tool")
        .map((entry) => ({
          name: entry.item.server,
          tools: [...entry.tools],
        }));
      return [
        {
          reason,
          label: INTERSECTION_LABELS[reason],
          skills,
          servers,
          counts: countRecords(entries),
        },
      ];
    });

    return {
      reason: excludedReason,
      label: INTERSECTION_LABELS[excludedReason],
      remainder: remainderGroups,
      counts: countRecords(remaining),
    };
  });

  return {
    availablePositions,
    unavailablePositions,
    availableCounts,
    unavailableCounts,
    expectedIntersections,
  };
}

function assertAligned(items, availability) {
  const walked = walkPositions(items, availability);
  const intersections = recipientReasonIntersections(availability);
  const summary = summarizeRecipientRemainderByServer(availability);

  assert.equal(intersections.label, "Breakdown of current evidence");
  assert.deepEqual(intersections.groups, walked.expectedIntersections);

  assert.equal(summary.totals.availableSkills, walked.availableCounts.skills);
  assert.equal(summary.totals.availableServers, walked.availableCounts.servers);
  assert.equal(summary.totals.availableTools, walked.availableCounts.tools);
  assert.equal(
    summary.totals.unavailableSkills,
    walked.unavailableCounts.skills,
  );
  assert.equal(
    summary.totals.unavailableServers,
    walked.unavailableCounts.servers,
  );
  assert.equal(summary.totals.unavailableTools, walked.unavailableCounts.tools);
  assert.equal(
    summary.totals.availableItems,
    walked.availableCounts.skills + walked.availableCounts.servers,
  );
  assert.equal(
    summary.totals.unavailableItems,
    walked.unavailableCounts.skills + walked.unavailableCounts.servers,
  );

  for (const entry of summary.unavailableServers) {
    assert.equal(entry.reasonLabel, REMAINDER_LABELS[entry.reason]);
  }
  for (const entry of summary.unavailableSkills) {
    assert.equal(entry.reasonLabel, REMAINDER_LABELS[entry.reason]);
  }

  const expectedOrder = walked.availablePositions.map((record) => record.item);
  assert.deepEqual(availability.available, expectedOrder);

  if (availability.choices.includes("load-rest")) {
    const rest = chooseItems(availability, "load-rest");
    assert.equal(rest.status, "continue");
    assert.deepEqual(rest.items, expectedOrder);
    assert.equal(summary.totals.loadRestOffered, true);
    assert.equal(summary.totals.loadRestItems, expectedOrder.length);
    assert.equal(summary.totals.reconciledWithLoadRest, true);
  } else {
    assert.equal(summary.totals.loadRestOffered, false);
    assert.equal(summary.totals.loadRestItems, 0);
    assert.equal(summary.totals.reconciledWithLoadRest, true);
  }

  return { walked, intersections, summary };
}

test("compares reason intersections and remainder-by-server when two tool groups exchange reasons with fixed omitted count", () => {
  const items = [
    // Position 0: available skill
    skill("guide-ready", "github.com/example/ready", "skills/guide-ready"),
    // Position 1: fully available addressed server group (same-named tool "query")
    server(
      "hosted-alpha",
      [
        ["query", fp("1")],
        ["status", fp("2")],
      ],
      { package: "npm:@example/hosted-alpha@1.0.0" },
    ),
    // Position 2-3: skills with overlapping repository reasons
    skill("overlap-private", "github.com/example/private", "skills/overlap-a"),
    skill(
      "overlap-unchecked",
      "github.com/example/unchecked",
      "skills/overlap-b",
    ),
    // Position 4-5: tool group A (same-named tool "query" on distinct servers)
    server("group-a-one", [
      ["query", fp("3")],
      ["sync", fp("4")],
    ]),
    server("group-a-two", [["query", fp("5")]]),
    // Position 6-7: tool group B (same-named tool "query" on another server)
    server("group-b-one", [
      ["query", fp("6")],
      ["export", fp("7")],
    ]),
    server("group-b-two", [["audit", fp("8")]]),
  ];

  const makeFacts = ({ swapped }) => ({
    repoAccess(repo) {
      if (repo.endsWith("/ready")) return "readable";
      if (repo.endsWith("/private")) {
        return swapped ? "unknown" : "no-access";
      }
      if (repo.endsWith("/unchecked")) {
        return swapped ? "no-access" : "unknown";
      }
      return "unknown";
    },
    serverPresent(name) {
      const inGroupA = name.startsWith("group-a-");
      const inGroupB = name.startsWith("group-b-");
      if (!inGroupA && !inGroupB) return false;
      const shouldThrow = swapped ? inGroupA : inGroupB;
      if (shouldThrow) {
        throw new Error(`presence check unavailable for ${name}`);
      }
      return false;
    },
  });

  const beforeAvailability = checkAvailability(
    items,
    makeFacts({ swapped: false }),
  );
  const afterAvailability = checkAvailability(
    items,
    makeFacts({ swapped: true }),
  );

  const before = assertAligned(items, beforeAvailability);
  const after = assertAligned(items, afterAvailability);

  // Overall omitted count stays fixed across the exchange (2 skills, 4 servers, 6 tools)
  assert.deepEqual(before.walked.unavailableCounts, {
    skills: 2,
    servers: 4,
    tools: 6,
  });
  assert.deepEqual(
    after.walked.unavailableCounts,
    before.walked.unavailableCounts,
  );
  assert.equal(before.summary.totals.unavailableItems, 6);
  assert.equal(after.summary.totals.unavailableItems, 6);

  // Resolving server-without-address still leaves the other 3 reasons (2 skills, 2 servers, 3 tools)
  const beforeMissing = before.intersections.groups.find(
    (g) => g.reason === "server-without-address",
  );
  const afterMissing = after.intersections.groups.find(
    (g) => g.reason === "server-without-address",
  );
  assert.deepEqual(beforeMissing.counts, { skills: 2, servers: 2, tools: 3 });
  assert.deepEqual(afterMissing.counts, { skills: 2, servers: 2, tools: 3 });

  // Group A and Group B swapped reasons
  assert.deepEqual(
    before.summary.unavailableServers
      .filter((entry) => entry.reason === "server-without-address")
      .map((entry) => entry.server),
    ["group-a-one", "group-a-two"],
  );
  assert.deepEqual(
    after.summary.unavailableServers
      .filter((entry) => entry.reason === "server-without-address")
      .map((entry) => entry.server),
    ["group-b-one", "group-b-two"],
  );
  assert.deepEqual(
    before.summary.unavailableServers
      .filter((entry) => entry.reason === "server-presence-not-checked")
      .map((entry) => entry.server),
    ["group-b-one", "group-b-two"],
  );
  assert.deepEqual(
    after.summary.unavailableServers
      .filter((entry) => entry.reason === "server-presence-not-checked")
      .map((entry) => entry.server),
    ["group-a-one", "group-a-two"],
  );

  // Overlap skills also exchanged reasons without changing available items
  assert.deepEqual(
    before.summary.unavailableSkills.map((entry) => [entry.name, entry.reason]),
    [
      ["overlap-private", "repo-no-access"],
      ["overlap-unchecked", "repo-not-checked"],
    ],
  );
  assert.deepEqual(
    after.summary.unavailableSkills.map((entry) => [entry.name, entry.reason]),
    [
      ["overlap-private", "repo-not-checked"],
      ["overlap-unchecked", "repo-no-access"],
    ],
  );

  // Same-named tool "query" keeps distinct identities across available and unavailable servers
  const queryIds = [
    ...after.summary.availableServers,
    ...after.summary.unavailableServers,
  ]
    .flatMap((entry) => entry.tools)
    .filter((tool) => tool.name === "query")
    .map((tool) => tool.id);
  assert.equal(queryIds.length, 4);
  assert.equal(new Set(queryIds).size, 4);

  // HTML section keeps available and unavailable groups distinct with exact tool labels
  const html = renderPage({
    title: "Exchange check",
    body: [recipientRemainderByServerSection(afterAvailability)],
    announcement: null,
  });
  const availBlock = html.slice(
    html.indexOf("Available servers"),
    html.indexOf("Unavailable servers"),
  );
  const unavailBlock = html.slice(
    html.indexOf("Unavailable servers"),
    html.indexOf("Skills ("),
  );
  assert.ok(availBlock.includes("hosted-alpha / query"));
  assert.ok(availBlock.includes(fp("1")));
  assert.ok(!availBlock.includes("group-a-one / query"));
  assert.ok(unavailBlock.includes("group-a-one / query"));
  assert.ok(unavailBlock.includes("group-a-two / query"));
  assert.ok(unavailBlock.includes("group-b-one / query"));
});

test("tracks partial recovery of an unavailable tool group alongside a fully available group and overlapping skill", () => {
  const items = [
    // Fully available group
    server(
      "hosted-ready",
      [
        ["query", fp("a")],
        ["status", fp("b")],
      ],
      { url: "https://example.com/mcp" },
    ),
    skill("guide-ready", "github.com/example/ready", "skills/guide"),
    // Unavailable group that recovers only partly
    server("local-recover", [
      ["query", fp("c")],
      ["apply", fp("d")],
    ]),
    server("local-still-missing", [
      ["query", fp("e")],
      ["rollback", fp("f")],
    ]),
    server("local-now-unchecked", [["inspect", fp("0")]]),
    // Overlapping skill reason
    skill("private-overlap", "github.com/example/private", "skills/private"),
  ];

  const initial = checkAvailability(items, {
    repoAccess: (repo) => (repo.endsWith("/ready") ? "readable" : "no-access"),
    serverPresent: () => false,
  });
  const initialCheck = assertAligned(items, initial);
  assert.deepEqual(initialCheck.walked.availableCounts, {
    skills: 1,
    servers: 1,
    tools: 2,
  });
  assert.deepEqual(initialCheck.walked.unavailableCounts, {
    skills: 1,
    servers: 3,
    tools: 5,
  });

  // Only local-recover becomes present; local-now-unchecked becomes unknown; local-still-missing stays missing
  const refreshed = checkAvailability(items, {
    repoAccess: (repo) => (repo.endsWith("/ready") ? "readable" : "no-access"),
    serverPresent(name) {
      if (name === "local-recover") return true;
      if (name === "local-now-unchecked") {
        throw new Error("presence check offline");
      }
      return false;
    },
  });
  const refreshedCheck = assertAligned(items, refreshed);

  assert.deepEqual(refreshedCheck.walked.availableCounts, {
    skills: 1,
    servers: 2,
    tools: 4,
  });
  assert.deepEqual(refreshedCheck.walked.unavailableCounts, {
    skills: 1,
    servers: 2,
    tools: 3,
  });

  assert.deepEqual(
    refreshedCheck.intersections.groups.map((group) => group.reason),
    ["repo-no-access", "server-without-address", "server-presence-not-checked"],
  );
  // Resolving repo-no-access leaves 2 unavailable servers (3 tools)
  assert.deepEqual(refreshedCheck.intersections.groups[0].counts, {
    skills: 0,
    servers: 2,
    tools: 3,
  });
  // Resolving server-without-address leaves 1 skill and 1 unchecked server (1 tool)
  assert.deepEqual(refreshedCheck.intersections.groups[1].counts, {
    skills: 1,
    servers: 1,
    tools: 1,
  });
  // Resolving server-presence-not-checked leaves 1 skill and 1 missing server (2 tools)
  assert.deepEqual(refreshedCheck.intersections.groups[2].counts, {
    skills: 1,
    servers: 1,
    tools: 2,
  });

  assert.deepEqual(
    refreshedCheck.summary.availableServers.map((entry) => entry.server),
    ["hosted-ready", "local-recover"],
  );
  assert.deepEqual(
    refreshedCheck.summary.unavailableServers.map((entry) => [
      entry.server,
      entry.reason,
    ]),
    [
      ["local-still-missing", "server-without-address"],
      ["local-now-unchecked", "server-presence-not-checked"],
    ],
  );
});

test("cancellation returns no items and leaves intersections and remainder summaries unchanged", () => {
  const belt = {
    name: "cancel-split-belt",
    version: "1.0.0",
    items: [
      server("hosted-ok", [["query", fp("1")]], {
        package: "npm:@example/hosted-ok@1.0.0",
      }),
      server("local-missing", [["query", fp("2")]]),
      skill("private-skill", "github.com/example/private", "skills/private"),
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const intersectionsBefore = recipientReasonIntersections(review.availability);
  const remainderBefore = summarizeRecipientRemainderByServer(
    review.availability,
  );
  const choicesBefore = [...review.availability.choices];

  const rejected = readRecipientChoice(
    choiceValues(review.reviewId, "load-all"),
    review,
  );
  assert.equal(rejected.status, "needs-choice");
  assert.deepEqual(rejected.items, []);

  const cancelled = readRecipientChoice(
    choiceValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  assert.deepEqual(
    recipientReasonIntersections(review.availability),
    intersectionsBefore,
  );
  assert.deepEqual(
    summarizeRecipientRemainderByServer(review.availability),
    remainderBefore,
  );
  assert.deepEqual(review.availability.choices, choicesBefore);
});

test("when no items remain, only cancel is offered and both summaries agree on zero available items", () => {
  const belt = {
    name: "none-remain-belt",
    version: "1.0.0",
    items: [
      skill("private-skill", "github.com/example/private", "skills/private"),
      skill(
        "unchecked-skill",
        "github.com/example/unchecked",
        "skills/unchecked",
      ),
      server("local-missing", [
        ["query", fp("1")],
        ["write", fp("2")],
      ]),
      server("local-unchecked", [["query", fp("3")]]),
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => (repo.endsWith("/private") ? "no-access" : "unknown"),
    serverPresent(name) {
      if (name === "local-unchecked") {
        throw new Error("presence check unavailable");
      }
      return false;
    },
  });

  const { walked, summary } = assertAligned(belt.items, review.availability);
  assert.deepEqual(review.availability.choices, ["cancel"]);
  assert.deepEqual(walked.availableCounts, { skills: 0, servers: 0, tools: 0 });
  assert.deepEqual(walked.unavailableCounts, {
    skills: 2,
    servers: 2,
    tools: 3,
  });
  assert.equal(summary.totals.loadRestOffered, false);
  assert.equal(summary.totals.loadRestItems, 0);
  assert.equal(summary.totals.reconciledWithLoadRest, true);
  assert.match(summary.summary, /only cancel is offered/);

  const loadRestAttempt = chooseItems(review.availability, "load-rest");
  assert.equal(loadRestAttempt.status, "needs-choice");
  assert.deepEqual(loadRestAttempt.items, []);

  const cancelled = readRecipientChoice(
    choiceValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const html = renderPage(
    withRecipientRemainderByServer(
      recipientChoiceView(review),
      review.availability,
    ),
  );
  assert.deepEqual(formChoices(html), ["cancel"]);
  assert.ok(html.includes("No servers are available."));
});
