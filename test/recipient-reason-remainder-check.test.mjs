import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoiceWithDiff } from "../packages/picker/src/recipient-availability-diff.ts";
import { recipientReasonIntersections } from "../packages/picker/src/recipient-reason-intersections.ts";
import { recipientSurvivorReviewView } from "../packages/picker/src/recipient-survivor-review.ts";

const COMMIT_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const COMMIT_C = "cccccccccccccccccccccccccccccccccccccccc";
const COMMIT_D = "dddddddddddddddddddddddddddddddddddddddd";
const COMMIT_E = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const fp = (digit) => `sha256:${digit.repeat(64)}`;

const skill = (name, repo, path, commit) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const toolServer = (server, toolSpecs, packageAddress) => ({
  kind: "tool",
  server,
  ...(packageAddress !== undefined ? { package: packageAddress } : {}),
  tools: toolSpecs.map(([name, digit]) => ({ name, fingerprint: fp(digit) })),
});

const makeBelt = (items, version = "2.4.0") => ({
  name: "synthetic-remainder-belt",
  version,
  description: "Synthetic belt covering all recipient unavailability reasons.",
  items,
});

const extractCell = (html, index) => {
  const matches = [...html.matchAll(/<td>([\s\S]*?)<\/td>/g)];
  return matches[index]?.[1] ?? "";
};

const extractListItems = (cellHtml) =>
  [...cellHtml.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);

const summarizeUnavailable = (unavailable) => {
  const byReason = new Map();
  for (const entry of unavailable) {
    let group = byReason.get(entry.reason);
    if (!group) {
      group = {
        reason: entry.reason,
        skills: [],
        servers: [],
        counts: { skills: 0, servers: 0, tools: 0 },
      };
      byReason.set(entry.reason, group);
    }
    if (entry.item.kind === "skill") {
      group.skills.push(entry.item.name);
      group.counts.skills += 1;
    } else {
      group.servers.push({ name: entry.item.server, tools: [...entry.tools] });
      group.counts.servers += 1;
      group.counts.tools += entry.tools.length;
    }
  }
  return byReason;
};

const itemMemberLabels = (item) =>
  item.kind === "skill"
    ? [`${item.repo}/${item.path}`]
    : item.tools.map((t) => `${item.server} / ${t.name}`);

const buildFullScenario = () => {
  const items = [
    skill("open-guide", "github.com/example/open", "skills/open", COMMIT_A),
    skill(
      "shared-guide",
      "github.com/example/private-one",
      "skills/shared",
      COMMIT_B,
    ),
    toolServer(
      "remote-db",
      [
        ["query", "1"],
        ["schema", "2"],
      ],
      "npm:@example/remote-db@1.2.3",
    ),
    toolServer("local-fs", [
      ["read", "3"],
      ["write", "4"],
      ["list", "5"],
    ]),
    skill(
      "shared-guide",
      "github.com/example/private-two",
      "skills/shared",
      COMMIT_C,
    ),
    skill(
      "unchecked-guide",
      "github.com/example/unchecked",
      "skills/unchecked",
      COMMIT_D,
    ),
    toolServer("local-probe", [
      ["ping", "6"],
      ["stats", "7"],
    ]),
  ];

  const baseRepoAccess = (repo) => {
    if (
      repo === "github.com/example/private-one" ||
      repo === "github.com/example/private-two"
    ) {
      return "no-access";
    }
    if (repo === "github.com/example/unchecked") {
      return "unknown";
    }
    return "readable";
  };

  const baseServerPresent = (server) => {
    if (server === "local-fs") return false;
    if (server === "local-probe") {
      throw new Error("local presence probe unavailable");
    }
    return true;
  };

  return {
    belt: makeBelt(items),
    baseFacts: {
      repoAccess: baseRepoAccess,
      serverPresent: baseServerPresent,
    },
  };
};

test("each reason remainder matches fresh availability and survivor review when only that obstacle is resolved", () => {
  const { belt, baseFacts } = buildFullScenario();
  const snapshotBefore = structuredClone(belt.items);
  const initial = checkAvailability(belt.items, baseFacts);
  const intersections = recipientReasonIntersections(initial);

  assert.equal(intersections.label, "Breakdown of current evidence");
  assert.deepEqual(
    intersections.groups.map((g) => g.reason),
    [
      "repo-no-access",
      "repo-not-checked",
      "server-without-address",
      "server-presence-not-checked",
    ],
  );

  const resolveOnly = {
    "repo-no-access": {
      repoAccess: (repo) =>
        baseFacts.repoAccess(repo) === "no-access"
          ? "readable"
          : baseFacts.repoAccess(repo),
      serverPresent: baseFacts.serverPresent,
    },
    "repo-not-checked": {
      repoAccess: (repo) =>
        baseFacts.repoAccess(repo) === "unknown"
          ? "readable"
          : baseFacts.repoAccess(repo),
      serverPresent: baseFacts.serverPresent,
    },
    "server-without-address": {
      repoAccess: baseFacts.repoAccess,
      serverPresent: (server) =>
        server === "local-fs" ? true : baseFacts.serverPresent(server),
    },
    "server-presence-not-checked": {
      repoAccess: baseFacts.repoAccess,
      serverPresent: (server) =>
        server === "local-probe" ? true : baseFacts.serverPresent(server),
    },
  };

  for (const group of intersections.groups) {
    const fresh = checkAvailability(belt.items, resolveOnly[group.reason]);
    const freshByReason = summarizeUnavailable(fresh.unavailable);

    assert.deepEqual(
      group.remainder.map((r) => ({
        reason: r.reason,
        skills: r.skills,
        servers: r.servers,
        counts: r.counts,
      })),
      group.remainder.map((r) => freshByReason.get(r.reason)),
      `remainder mismatch for ${group.reason}`,
    );
    assert.equal(
      freshByReason.size,
      group.remainder.length,
      `unexpected extra reason after resolving ${group.reason}`,
    );
    assert.equal(freshByReason.has(group.reason), false);

    const remainingUnavailable = new Set(fresh.unavailable.map((e) => e.item));
    const expectedAvailable = belt.items.filter(
      (item) => !remainingUnavailable.has(item),
    );
    assert.deepEqual(fresh.available, expectedAvailable);

    const selection = chooseItems(fresh, "load-rest");
    assert.equal(selection.status, "continue");
    assert.deepEqual(selection.items, expectedAvailable);

    const html = renderPage(
      recipientSurvivorReviewView(belt, resolveOnly[group.reason]),
    );
    assert.ok(html.includes(`${belt.name} (${belt.version})`));

    const retainedItems = extractListItems(extractCell(html, 0));
    const omittedItems = extractListItems(extractCell(html, 1));
    const expectedRetainedMembers = selection.items.flatMap(itemMemberLabels);
    const expectedOmittedMembers = fresh.unavailable.flatMap((e) =>
      itemMemberLabels(e.item),
    );

    assert.equal(retainedItems.length, expectedRetainedMembers.length);
    for (let i = 0; i < expectedRetainedMembers.length; i += 1) {
      assert.ok(
        retainedItems[i].includes(expectedRetainedMembers[i]),
        `expected retained[${i}] to include ${expectedRetainedMembers[i]}`,
      );
    }

    assert.equal(omittedItems.length, expectedOmittedMembers.length);
    for (let i = 0; i < expectedOmittedMembers.length; i += 1) {
      assert.ok(
        omittedItems[i].includes(expectedOmittedMembers[i]),
        `expected omitted[${i}] to include ${expectedOmittedMembers[i]}`,
      );
    }

    const toolMembers = expectedRetainedMembers.filter((label) =>
      label.includes(" / "),
    );
    assert.equal(new Set(toolMembers).size, toolMembers.length);
  }

  assert.deepEqual(belt.items, snapshotBefore);
});

test("second obstacle discovered on recheck is distinguished from omissions already known", () => {
  const items = [
    skill("open-guide", "github.com/example/open", "skills/open", COMMIT_A),
    skill(
      "private-guide",
      "github.com/example/private",
      "skills/private",
      COMMIT_B,
    ),
    skill(
      "later-blocked",
      "github.com/example/later",
      "skills/later",
      COMMIT_E,
    ),
    toolServer(
      "remote-db",
      [
        ["query", "1"],
        ["schema", "2"],
      ],
      "npm:@example/remote-db@1.2.3",
    ),
    toolServer("local-fs", [
      ["read", "3"],
      ["write", "4"],
    ]),
  ];
  const belt = makeBelt(items, "3.0.1");

  const initialFacts = {
    repoAccess: (repo) =>
      repo === "github.com/example/private" ? "no-access" : "readable",
    serverPresent: (server) => server !== "local-fs",
  };
  const shownReview = reviewRecipientAvailability(belt, initialFacts);
  const initialIntersections = recipientReasonIntersections(
    shownReview.availability,
  );
  const initialRepoGroup = initialIntersections.groups.find(
    (g) => g.reason === "repo-no-access",
  );
  assert.ok(initialRepoGroup);
  assert.deepEqual(
    initialRepoGroup.remainder.map((r) => r.reason),
    ["server-without-address"],
  );

  // Resolve repo-no-access, while a second obstacle appears on recheck for later-blocked.
  const recheckFacts = {
    repoAccess: (repo) =>
      repo === "github.com/example/later" ? "unknown" : "readable",
    serverPresent: (server) => server !== "local-fs",
  };
  const result = recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [shownReview.reviewId],
      choice: ["load-rest"],
    },
    shownReview,
    belt,
    recheckFacts,
  );

  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "availability-changed");
  assert.deepEqual(result.items, []);

  assert.deepEqual(
    result.diff.returned.map((c) => c.identity),
    [
      {
        kind: "skill",
        name: "private-guide",
        repo: "github.com/example/private",
        path: "skills/private",
      },
    ],
  );
  assert.deepEqual(
    result.diff.newlyUnavailable.map((c) => ({
      name: c.label,
      reason: c.reason,
    })),
    [{ name: "later-blocked", reason: "repo-not-checked" }],
  );
  assert.deepEqual(result.diff.changedReasons, []);

  // Previously known omission (local-fs) stays unavailable without being reported as new or returned.
  const recheckIntersections = recipientReasonIntersections(
    result.review.availability,
  );
  assert.deepEqual(
    recheckIntersections.groups.map((g) => g.reason),
    ["repo-not-checked", "server-without-address"],
  );
  const diffHtml = renderPage(result.view);
  assert.ok(diffHtml.includes("Newly unavailable (1)"));
  assert.ok(diffHtml.includes("Returned (1)"));
  assert.ok(diffHtml.includes("later-blocked"));
  assert.ok(diffHtml.includes("private-guide"));
  assert.ok(diffHtml.includes("local-fs"));
  assert.ok(diffHtml.includes(result.review.reviewId));
  assert.ok(diffHtml.includes("Cancel import"));
});

test("surviving members keep exact versions, commits, fingerprints, original order, and no duplicate tools", () => {
  const { belt, baseFacts } = buildFullScenario();
  const resolvedFacts = {
    repoAccess: (repo) =>
      baseFacts.repoAccess(repo) === "no-access"
        ? "readable"
        : baseFacts.repoAccess(repo),
    serverPresent: (server) =>
      server === "local-fs" ? true : baseFacts.serverPresent(server),
  };

  const review = reviewRecipientAvailability(belt, resolvedFacts);
  assert.equal(review.beltVersion, "2.4.0");

  const selection = chooseItems(review.availability, "load-rest");
  assert.equal(selection.status, "continue");
  assert.deepEqual(selection.items, [
    belt.items[0], // open-guide (COMMIT_A)
    belt.items[1], // shared-guide private-one (COMMIT_B)
    belt.items[2], // remote-db (query, schema)
    belt.items[3], // local-fs (read, write, list)
    belt.items[4], // shared-guide private-two (COMMIT_C)
  ]);

  assert.equal(selection.items[1].commit, COMMIT_B);
  assert.equal(selection.items[4].commit, COMMIT_C);
  assert.equal(selection.items[2].package, "npm:@example/remote-db@1.2.3");
  assert.deepEqual(
    selection.items[3].tools.map((t) => t.name),
    ["read", "write", "list"],
  );

  const allToolKeys = selection.items.flatMap((item) =>
    item.kind === "tool"
      ? item.tools.map((t) => `${item.server} / ${t.name}`)
      : [],
  );
  assert.equal(new Set(allToolKeys).size, allToolKeys.length);

  // Recheck with identical facts confirms the same ordered selection.
  const confirmed = recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
    belt,
    resolvedFacts,
  );
  assert.equal(confirmed.status, "continue");
  assert.deepEqual(confirmed.items, selection.items);
});

test("cancellation and invalid submissions return no items and do not call fresh fact checks", () => {
  const { belt, baseFacts } = buildFullScenario();
  const shownReview = reviewRecipientAvailability(belt, baseFacts);

  assert.deepEqual(chooseItems(shownReview.availability, "cancel"), {
    status: "cancelled",
    items: [],
  });

  let freshCalls = 0;
  const neverCalledFacts = {
    repoAccess: () => {
      freshCalls += 1;
      return "readable";
    },
    serverPresent: () => {
      freshCalls += 1;
      return true;
    },
  };

  const cancelled = recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [shownReview.reviewId],
      choice: ["cancel"],
    },
    shownReview,
    belt,
    neverCalledFacts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(freshCalls, 0);

  const stale = recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: ["stale-review-id"],
      choice: ["load-rest"],
    },
    shownReview,
    belt,
    neverCalledFacts,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.equal(freshCalls, 0);
});

test("empty remainder offers only cancel, and clearing a single reason leaves no omissions", () => {
  const allBlockedBelt = makeBelt([
    skill("private-a", "github.com/example/private", "a", COMMIT_A),
    toolServer("local-only", [
      ["one", "1"],
      ["two", "2"],
    ]),
  ]);
  const allBlockedFacts = {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  };
  const blocked = checkAvailability(allBlockedBelt.items, allBlockedFacts);

  assert.deepEqual(blocked.available, []);
  assert.deepEqual(blocked.choices, ["cancel"]);
  assert.deepEqual(chooseItems(blocked, "load-rest"), {
    status: "needs-choice",
    items: [],
  });
  assert.deepEqual(chooseItems(blocked, "load-all"), {
    status: "needs-choice",
    items: [],
  });
  assert.deepEqual(chooseItems(blocked, "cancel"), {
    status: "cancelled",
    items: [],
  });

  const blockedHtml = renderPage(
    recipientSurvivorReviewView(allBlockedBelt, allBlockedFacts),
  );
  assert.match(blockedHtml, /Retained \(0\)/);
  assert.match(extractCell(blockedHtml, 0), /None/);
  assert.match(blockedHtml, /Omitted \(3\)/);

  // Single-reason belt reports empty remainder and clears cleanly when resolved.
  const singleReasonBelt = makeBelt([
    skill("only-private", "github.com/example/private", "only", COMMIT_A),
  ]);
  const singleBlocked = checkAvailability(singleReasonBelt.items, {
    repoAccess: () => "no-access",
    serverPresent: () => true,
  });
  const singleIntersections = recipientReasonIntersections(singleBlocked);
  assert.equal(singleIntersections.groups.length, 1);
  assert.deepEqual(singleIntersections.groups[0].remainder, []);
  assert.deepEqual(singleIntersections.groups[0].counts, {
    skills: 0,
    servers: 0,
    tools: 0,
  });

  const resolvedFacts = {
    repoAccess: () => "readable",
    serverPresent: () => true,
  };
  const singleCleared = checkAvailability(
    singleReasonBelt.items,
    resolvedFacts,
  );
  assert.deepEqual(singleCleared.unavailable, []);
  assert.deepEqual(singleCleared.choices, ["load-all", "cancel"]);
  const clearedHtml = renderPage(
    recipientSurvivorReviewView(singleReasonBelt, resolvedFacts),
  );
  assert.match(clearedHtml, /Retained \(1\)/);
  assert.match(clearedHtml, /Omitted \(0\)/);
});
