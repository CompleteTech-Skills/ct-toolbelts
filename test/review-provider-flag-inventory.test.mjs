import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildReviewProviderFlagInventory,
  reviewProviderFlagInventorySection,
} from "../packages/picker/src/review-provider-flag-inventory.ts";

const makeDecision = (outcome, reason = `${outcome} reason`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const makeItem = (id, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  version: "1.0.0",
  provider: "Acme",
  trust: "community",
  flags: [],
  decision: makeDecision("approval-required"),
  origin: {
    kind: "skill",
    repo: "github.com/acme/skills",
    path: `skills/${id}`,
  },
  ...overrides,
});

const deepCopy = (value) => JSON.parse(JSON.stringify(value));

test("links distinct supplied flags to affected items per provider and counts repeated flags once per item", () => {
  const request = {
    requestId: "req-1",
    belt: "large-belt",
    items: [
      makeItem("alpha", {
        name: "Alpha",
        version: "commit-aaa111222333",
        flags: ["network", "writes-files", "network"],
        decision: makeDecision("approval-required", "new item"),
      }),
      makeItem("beta", {
        name: "Beta",
        kind: "tool",
        version: "npm:@acme/beta@2.3.4",
        flags: ["network"],
        decision: makeDecision("allowed", "already approved"),
        origin: { kind: "tool", server: "acme-tools" },
      }),
      makeItem("gamma", {
        name: "Gamma",
        provider: "Bee",
        version: "commit-bbb444555666",
        flags: ["network"],
        decision: makeDecision("approval-required", "needs review"),
        origin: {
          kind: "skill",
          repo: "github.com/bee/skills",
          path: "skills/gamma",
        },
      }),
    ],
  };
  const before = deepCopy(request);

  const inventory = buildReviewProviderFlagInventory(request);
  assert.equal(inventory.readOnly, true);
  assert.equal(inventory.requestId, "req-1");
  assert.equal(inventory.belt, "large-belt");
  assert.equal(inventory.totalItems, 3);
  assert.deepEqual(inventory.questionIds, ["alpha", "gamma"]);
  assert.deepEqual(
    inventory.groups.map((group) => group.label),
    ["Acme", "Bee"],
  );

  const acme = inventory.groups[0];
  assert.deepEqual(acme.questionIds, ["alpha"]);
  assert.deepEqual(
    acme.flags.map((entry) => ({
      flag: entry.flag,
      itemCount: entry.itemCount,
      questionItemIds: entry.questionItemIds,
      items: entry.items.map((item) => ({
        id: item.id,
        name: item.name,
        version: item.version,
        outcome: item.decision.outcome,
        bucket: item.bucket,
        isQuestion: item.isQuestion,
      })),
    })),
    [
      {
        flag: "network",
        itemCount: 2,
        questionItemIds: ["alpha"],
        items: [
          {
            id: "alpha",
            name: "Alpha",
            version: "commit-aaa111222333",
            outcome: "approval-required",
            bucket: "ask",
            isQuestion: true,
          },
          {
            id: "beta",
            name: "Beta",
            version: "npm:@acme/beta@2.3.4",
            outcome: "allowed",
            bucket: "covered",
            isQuestion: false,
          },
        ],
      },
      {
        flag: "writes-files",
        itemCount: 1,
        questionItemIds: ["alpha"],
        items: [
          {
            id: "alpha",
            name: "Alpha",
            version: "commit-aaa111222333",
            outcome: "approval-required",
            bucket: "ask",
            isQuestion: true,
          },
        ],
      },
    ],
  );

  const bee = inventory.groups[1];
  assert.equal(bee.flags.length, 1);
  assert.equal(bee.flags[0].flag, "network");
  assert.equal(bee.flags[0].itemCount, 1);
  assert.equal(bee.flags[0].items[0].id, "gamma");

  assert.deepEqual(request, before);
  assert.equal(Object.isFrozen(inventory), true);
  assert.equal(Object.isFrozen(acme.flags), true);
  assert.equal(Object.isFrozen(acme.flags[0].items), true);
});

test("keeps duplicate names separate with origins, exact versions and decision states", () => {
  const request = {
    requestId: "req-dup",
    belt: "dup-belt",
    items: [
      makeItem("item-1", {
        name: "shared",
        version: "commit-1111111111",
        flags: ["shell"],
        origin: {
          kind: "skill",
          repo: "github.com/acme/one",
          path: "skills/shared",
        },
        decision: makeDecision("approval-required", "new skill one"),
      }),
      makeItem("item-2", {
        name: "shared",
        version: "commit-2222222222",
        flags: ["shell"],
        origin: {
          kind: "skill",
          repo: "github.com/acme/two",
          path: "skills/shared",
        },
        decision: makeDecision("soft-warning", "updated within grant"),
      }),
    ],
  };

  const inventory = buildReviewProviderFlagInventory(request);
  const entry = inventory.groups[0].flags[0];
  assert.equal(entry.itemCount, 2);
  assert.deepEqual(entry.questionItemIds, ["item-1"]);
  assert.deepEqual(
    entry.items.map((item) => ({
      id: item.id,
      version: item.version,
      repo: item.origin?.repo,
      outcome: item.decision.outcome,
    })),
    [
      {
        id: "item-1",
        version: "commit-1111111111",
        repo: "github.com/acme/one",
        outcome: "approval-required",
      },
      {
        id: "item-2",
        version: "commit-2222222222",
        repo: "github.com/acme/two",
        outcome: "soft-warning",
      },
    ],
  );

  const html = renderNodes([reviewProviderFlagInventorySection(request)]);
  assert.match(html, /github\.com\/acme\/one/);
  assert.match(html, /github\.com\/acme\/two/);
  assert.match(html, /commit-1111111111/);
  assert.match(html, /commit-2222222222/);
  assert.match(html, /soft-warning/);
  assert.match(html, /covered, not a question/);
});

test("retains a paused item with its existing decision state without adding it to questions", () => {
  const request = {
    requestId: "req-paused",
    belt: "paused-belt",
    items: [
      makeItem("paused-skill", {
        name: "Paused Tool",
        version: "commit-paused-999",
        flags: ["scan-alert"],
        decision: makeDecision("paused", "The security scan failed."),
      }),
      makeItem("pending-skill", {
        name: "Pending Skill",
        version: "commit-pending-111",
        flags: ["scan-alert"],
        decision: makeDecision("approval-required", "Needs review."),
      }),
    ],
  };

  const inventory = buildReviewProviderFlagInventory(request);
  assert.deepEqual(inventory.questionIds, ["pending-skill"]);
  const group = inventory.groups[0];
  assert.equal(group.blockedCount, 1);
  assert.equal(group.questionCount, 1);

  const pausedItem = group.flags[0].items.find(
    (item) => item.id === "paused-skill",
  );
  assert.ok(pausedItem);
  assert.equal(pausedItem.bucket, "blocked");
  assert.equal(pausedItem.isQuestion, false);
  assert.equal(pausedItem.decision.outcome, "paused");
  assert.equal(pausedItem.decision.reason, "The security scan failed.");

  const html = renderNodes([reviewProviderFlagInventorySection(request)]);
  assert.match(html, /paused/);
  assert.match(html, /The security scan failed\./);
  assert.doesNotMatch(html, /<(form|input|button|select)\b/i);
});

test("preserves the unknown provider group and distinguishes a literal fallback provider name", () => {
  const request = {
    requestId: "req-unknown",
    belt: "unknown-belt",
    items: [
      makeItem("unknown-item", {
        provider: null,
        flags: ["network"],
        origin: undefined,
      }),
      makeItem("named-fallback", {
        provider: "Provider not known",
        flags: ["network"],
      }),
    ],
  };

  const inventory = buildReviewProviderFlagInventory(request);
  assert.deepEqual(
    inventory.groups.map((group) => ({
      provider: group.provider,
      label: group.label,
    })),
    [
      {
        provider: "Provider not known",
        label: "Provider not known (named provider)",
      },
      {
        provider: null,
        label: "Provider not known (unknown publisher)",
      },
    ],
  );
  assert.equal(inventory.groups[1].flags[0].items[0].origin, null);

  const html = renderNodes([reviewProviderFlagInventorySection(request)]);
  assert.match(html, /Provider not known \(named provider\)/);
  assert.match(html, /Provider not known \(unknown publisher\)/);
  assert.match(html, /Origin not supplied/);
});

test("preserves an empty flag group and handles an empty request", () => {
  const request = {
    requestId: "req-empty-group",
    belt: "empty-group-belt",
    items: [
      makeItem("clean-item", {
        provider: "CleanCo",
        flags: [],
        decision: makeDecision("allowed", "covered"),
      }),
      makeItem("flagged-item", {
        provider: "FlagCo",
        flags: ["external-link"],
        decision: makeDecision("approval-required", "review"),
      }),
    ],
  };

  const inventory = buildReviewProviderFlagInventory(request);
  assert.equal(inventory.groups.length, 2);
  assert.deepEqual(inventory.groups[0].flags, []);
  assert.equal(inventory.groups[0].label, "CleanCo");
  assert.equal(inventory.groups[0].coveredCount, 1);
  assert.deepEqual(inventory.groups[0].questionIds, []);
  assert.equal(inventory.groups[1].flags.length, 1);

  const html = renderNodes([reviewProviderFlagInventorySection(request)]);
  assert.match(html, /CleanCo/);
  assert.match(html, /No supplied flags in this provider group\./);

  const emptyInventory = buildReviewProviderFlagInventory({
    requestId: "req-none",
    belt: "none-belt",
    items: [],
  });
  assert.equal(emptyInventory.totalItems, 0);
  assert.deepEqual(emptyInventory.groups, []);
  assert.deepEqual(emptyInventory.questionIds, []);

  const emptyHtml = renderNodes([
    reviewProviderFlagInventorySection({
      requestId: "req-none",
      belt: "none-belt",
      items: [],
    }),
  ]);
  assert.match(emptyHtml, /No items in this approval request\./);
});

test("refreshing after one flag is cleared updates the section without stale flags or controls", () => {
  const initial = {
    requestId: "req-refresh",
    belt: "refresh-belt",
    items: [
      makeItem("alpha", {
        name: "Alpha",
        flags: ["network", "writes-files"],
      }),
    ],
  };
  const refreshed = {
    requestId: "req-refresh",
    belt: "refresh-belt",
    items: [
      makeItem("alpha", {
        name: "Alpha",
        flags: ["network"],
      }),
    ],
  };

  const first = buildReviewProviderFlagInventory(initial);
  const second = buildReviewProviderFlagInventory(refreshed);

  assert.deepEqual(
    first.groups[0].flags.map((entry) => entry.flag),
    ["network", "writes-files"],
  );
  assert.deepEqual(
    second.groups[0].flags.map((entry) => entry.flag),
    ["network"],
  );

  const html = renderNodes([reviewProviderFlagInventorySection(refreshed)]);
  assert.match(html, /network/);
  assert.doesNotMatch(html, /writes-files/);
  assert.doesNotMatch(html, /<(form|input|button|select|a)\b/i);
  assert.doesNotMatch(
    html,
    /\b(safe|unsafe|risky|malicious|recommended|approved automatically)\b/i,
  );
});

test("rejects duplicate item identifiers instead of merging distinct items", () => {
  const request = {
    requestId: "req-dup-id",
    belt: "dup-id-belt",
    items: [makeItem("same-id"), makeItem("same-id")],
  };

  assert.throws(() => buildReviewProviderFlagInventory(request), {
    name: "TypeError",
  });
});
