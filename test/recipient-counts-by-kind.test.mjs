import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function sectionHeading(html, prefix) {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`<h3>(${escaped} \\([^)]+\\))</h3>`));
  assert.ok(match, `expected heading starting with "${prefix}"`);
  return match[1];
}

function countByKind(items) {
  let skills = 0;
  let tools = 0;
  let servers = 0;
  for (const item of items) {
    if (item.kind === "skill") {
      skills += 1;
    } else {
      servers += 1;
      tools += item.tools.length;
    }
  }
  return { skills, tools, servers };
}

function formatExpectedBreakdown({ skills, tools, servers }) {
  const parts = [];
  if (skills > 0) {
    parts.push(`${skills} ${skills === 1 ? "skill" : "skills"}`);
  }
  if (servers > 0) {
    parts.push(
      `${tools} ${tools === 1 ? "tool" : "tools"} in ${servers} ${servers === 1 ? "server group" : "server groups"}`,
    );
  }
  return parts.length === 0 ? "0 items" : parts.join(" and ");
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("singular wording for one unavailable skill and one remaining server with one tool", () => {
  const belt = {
    name: "singular-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "solo-skill",
        repo: "github.com/example-org/private-skills",
        path: "skills/solo-skill",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "solo-remote",
        package: "npm:@example-org/solo-remote@1.0.0",
        tools: [{ name: "ping", fingerprint: FP_1 }],
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (1 skill)",
  );
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (1 tool in 1 server group)",
  );
  assert.equal(
    update.announcement,
    "Unavailable: 1 skill; remaining: 1 tool in 1 server group for singular-belt.",
  );

  // Detailed rows and action binding remain intact
  assert.ok(html.includes("<strong>solo-skill</strong>"));
  assert.ok(html.includes("<strong>solo-remote</strong>"));
  assert.ok(html.includes("<li>ping</li>"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);

  const selected = readRecipientChoice(
    formValues(review.reviewId, "load-rest"),
    review,
  );
  assert.equal(selected.status, "continue");
  assert.equal(selected.reviewId, review.reviewId);
  assert.equal(
    formatExpectedBreakdown(countByKind(selected.items)),
    "1 tool in 1 server group",
  );
  assert.deepEqual(selected.items, [belt.items[1]]);

  const cancelled = readRecipientChoice(
    formValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("single unavailable server group with multiple tools counts each tool, not one record", () => {
  const belt = {
    name: "grouped-server-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "local-suite",
        tools: [
          { name: "read_local", fingerprint: FP_1 },
          { name: "write_local", fingerprint: FP_2 },
          { name: "delete_local", fingerprint: FP_3 },
        ],
      },
      {
        kind: "skill",
        name: "open-skill",
        repo: "github.com/example-org/open-skills",
        path: "skills/open-skill",
        commit: COMMIT_A,
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (3 tools in 1 server group)",
  );
  assert.ok(!html.includes("Unavailable items (1)"));
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (1 skill)",
  );
  assert.equal(
    update.announcement,
    "Unavailable: 3 tools in 1 server group; remaining: 1 skill for grouped-server-belt.",
  );

  // Detailed server row still lists every affected tool
  assert.ok(html.includes("<strong>local-suite</strong>"));
  assert.ok(
    html.includes(
      "<dt>Affected tools</dt><dd><ul><li>read_local</li><li>write_local</li><li>delete_local</li></ul></dd>",
    ),
  );

  const selected = readRecipientChoice(
    formValues(review.reviewId, "load-rest"),
    review,
  );
  assert.equal(selected.status, "continue");
  assert.equal(formatExpectedBreakdown(countByKind(selected.items)), "1 skill");
  assert.deepEqual(selected.items, [belt.items[1]]);
});

test("two unavailable server groups with overlapping tool names count all individual tools per group", () => {
  const belt = {
    name: "overlap-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "local-alpha",
        tools: [
          { name: "read_entry", fingerprint: FP_1 },
          { name: "search_entries", fingerprint: FP_2 },
        ],
      },
      {
        kind: "tool",
        server: "local-beta",
        tools: [
          { name: "read_entry", fingerprint: FP_3 },
          { name: "write_entry", fingerprint: FP_4 },
        ],
      },
      {
        kind: "skill",
        name: "guide-a",
        repo: "github.com/example-org/open-skills",
        path: "skills/guide-a",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "guide-b",
        repo: "github.com/example-org/open-skills",
        path: "skills/guide-b",
        commit: COMMIT_B,
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  // Overlapping "read_entry" belongs to two separate server groups -> 4 tools, not 3
  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (4 tools in 2 server groups)",
  );
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (2 skills)",
  );
  assert.equal(
    update.announcement,
    "Unavailable: 4 tools in 2 server groups; remaining: 2 skills for overlap-belt.",
  );

  // Both server groups keep their own detailed rows
  assert.ok(html.includes("<strong>local-alpha</strong>"));
  assert.ok(html.includes("<strong>local-beta</strong>"));

  const selected = readRecipientChoice(
    formValues(review.reviewId, "load-rest"),
    review,
  );
  assert.equal(selected.status, "continue");
  assert.equal(
    formatExpectedBreakdown(countByKind(selected.items)),
    "2 skills",
  );
  assert.deepEqual(selected.items, [belt.items[2], belt.items[3]]);

  const cancelled = readRecipientChoice(
    formValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("mixed remainder agrees across headings, announcement, and selected items without mutating input", () => {
  const belt = Object.freeze({
    name: "mixed-remainder-belt",
    version: "2.1.0",
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: "blocked-skill",
        repo: "github.com/example-org/private-skills",
        path: "skills/blocked-skill",
        commit: COMMIT_A,
      }),
      Object.freeze({
        kind: "tool",
        server: "missing-local",
        tools: Object.freeze([
          Object.freeze({ name: "local_a", fingerprint: FP_1 }),
          Object.freeze({ name: "local_b", fingerprint: FP_2 }),
        ]),
      }),
      Object.freeze({
        kind: "skill",
        name: "ready-skill-a",
        repo: "github.com/example-org/open-skills",
        path: "skills/ready-skill-a",
        commit: COMMIT_A,
      }),
      Object.freeze({
        kind: "skill",
        name: "ready-skill-b",
        repo: "github.com/example-org/open-skills",
        path: "skills/ready-skill-b",
        commit: COMMIT_B,
      }),
      Object.freeze({
        kind: "tool",
        server: "ready-remote-a",
        package: "npm:@example-org/ready-remote-a@1.0.0",
        tools: Object.freeze([
          Object.freeze({ name: "remote_1", fingerprint: FP_3 }),
          Object.freeze({ name: "remote_2", fingerprint: FP_4 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: "ready-remote-b",
        url: "https://tools.example.org/mcp",
        tools: Object.freeze([
          Object.freeze({ name: "remote_3", fingerprint: FP_1 }),
        ]),
      }),
    ]),
  });
  const snapshot = JSON.stringify(belt);

  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/open-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(JSON.stringify(belt), snapshot);
  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (1 skill and 2 tools in 1 server group)",
  );
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (2 skills and 3 tools in 2 server groups)",
  );
  assert.equal(
    update.announcement,
    "Unavailable: 1 skill and 2 tools in 1 server group; remaining: 2 skills and 3 tools in 2 server groups for mixed-remainder-belt.",
  );

  // Stale reviewId is refused with no items
  const stale = readRecipientChoice(
    formValues("wrong-review-id", "load-rest"),
    review,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  // load-rest returns exact remainder matching heading & announcement
  const selected = readRecipientChoice(
    formValues(review.reviewId, "load-rest"),
    review,
  );
  assert.equal(selected.status, "continue");
  assert.equal(selected.choice, "load-rest");
  assert.equal(selected.reviewId, review.reviewId);
  assert.equal(
    formatExpectedBreakdown(countByKind(selected.items)),
    "2 skills and 3 tools in 2 server groups",
  );
  assert.deepEqual(selected.items, belt.items.slice(2));
});

test("no available items reports grouped unavailable counts, offers only cancel, and yields no items", () => {
  const belt = {
    name: "none-available-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "absent-a",
        tools: [
          { name: "shared_tool", fingerprint: FP_1 },
          { name: "extra_a", fingerprint: FP_2 },
        ],
      },
      {
        kind: "tool",
        server: "absent-b",
        tools: [{ name: "shared_tool", fingerprint: FP_3 }],
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (3 tools in 2 server groups)",
  );
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (0)",
  );
  assert.equal(
    update.announcement,
    "No items are available for none-available-belt; unavailable: 3 tools in 2 server groups.",
  );
  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.ok(html.includes("No items can be loaded from this belt."));

  for (const choice of ["load-all", "load-rest"]) {
    const refused = readRecipientChoice(
      formValues(review.reviewId, choice),
      review,
    );
    assert.equal(refused.status, "needs-choice");
    assert.equal(refused.reason, "invalid-choice");
    assert.deepEqual(refused.items, []);
  }

  const cancelled = readRecipientChoice(
    formValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("full availability reports skill and tool group counts and load-all matches the breakdown", () => {
  const belt = {
    name: "full-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "ready-skill",
        repo: "github.com/example-org/open-skills",
        path: "skills/ready-skill",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "ready-local",
        tools: [
          { name: "tool_a", fingerprint: FP_1 },
          { name: "tool_b", fingerprint: FP_2 },
        ],
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (0)",
  );
  assert.equal(
    sectionHeading(html, "Items that remain"),
    "Items that remain (1 skill and 2 tools in 1 server group)",
  );
  assert.equal(
    update.announcement,
    "All items are available for full-belt: 1 skill and 2 tools in 1 server group.",
  );
  assert.deepEqual(offeredChoices(html), ["load-all", "cancel"]);

  const selected = readRecipientChoice(
    formValues(review.reviewId, "load-all"),
    review,
  );
  assert.equal(selected.status, "continue");
  assert.equal(selected.choice, "load-all");
  assert.equal(
    formatExpectedBreakdown(countByKind(selected.items)),
    "1 skill and 2 tools in 1 server group",
  );
  assert.deepEqual(selected.items, belt.items);

  const cancelled = readRecipientChoice(
    formValues(review.reviewId, "cancel"),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("empty server group still identifies the server group explicitly", () => {
  const belt = {
    name: "empty-server-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "empty-local",
        tools: [],
      },
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(
    sectionHeading(html, "Unavailable items"),
    "Unavailable items (0 tools in 1 server group)",
  );
  assert.equal(
    update.announcement,
    "No items are available for empty-server-belt; unavailable: 0 tools in 1 server group.",
  );
  assert.deepEqual(offeredChoices(html), ["cancel"]);
});
