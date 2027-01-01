import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import {
  recipientRemainderByServerSection,
  summarizeRecipientRemainderByServer,
  withRecipientRemainderByServer,
} from "../packages/picker/src/recipient-remainder-by-server.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const fp = (digit) => `sha256:${digit.repeat(64)}`;

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: COMMIT,
});

const tool = (server, toolDefs, extra = {}) => ({
  kind: "tool",
  server,
  ...extra,
  tools: toolDefs.map(([name, fingerprint]) => ({ name, fingerprint })),
});

const formChoices = (html) =>
  [...html.matchAll(/name="choice"\s+value="([^"]+)"/g)].map((m) => m[1]);

const sectionAfter = (html, heading) => {
  const idx = html.indexOf(heading);
  assert.notEqual(idx, -1, `Expected heading: ${heading}`);
  return html.slice(idx);
};

test("groups complete server entries by availability, lists every tool under its server with reason, and keeps skills separate", () => {
  const items = [
    skill("guide", "github.com/example/pub", "skills/guide"),
    tool("alpha", [
      ["search", fp("1")],
      ["fetch", fp("2")],
    ]),
    tool(
      "beta",
      [
        ["search", fp("3")],
        ["write", fp("4")],
      ],
      { package: "npm:@example/beta@1.0.0" },
    ),
    tool("gamma", [["inspect", fp("5")]]),
    skill("secret", "github.com/example/priv", "skills/secret"),
  ];
  const availability = checkAvailability(items, {
    repoAccess: (repo) => (repo.endsWith("/pub") ? "readable" : "no-access"),
    serverPresent: (server) => {
      if (server === "alpha") return false;
      throw new Error("presence check unavailable");
    },
  });

  const breakdown = summarizeRecipientRemainderByServer(availability);
  assert.deepEqual(breakdown.choices, ["load-rest", "cancel"]);
  assert.equal(breakdown.availableServers.length, 1);
  assert.equal(breakdown.availableServers[0].server, "beta");
  assert.equal(breakdown.availableServers[0].source, "npm:@example/beta@1.0.0");
  assert.equal(breakdown.availableServers[0].reason, null);
  assert.deepEqual(
    breakdown.availableServers[0].tools.map((t) => [
      t.server,
      t.name,
      t.fingerprint,
    ]),
    [
      ["beta", "search", fp("3")],
      ["beta", "write", fp("4")],
    ],
  );

  assert.equal(breakdown.unavailableServers.length, 2);
  assert.equal(breakdown.unavailableServers[0].server, "alpha");
  assert.equal(
    breakdown.unavailableServers[0].reason,
    "server-without-address",
  );
  assert.equal(
    breakdown.unavailableServers[0].reasonLabel,
    "Local server not present and has no address",
  );
  assert.match(breakdown.unavailableServers[0].message ?? "", /alpha/);
  assert.deepEqual(
    breakdown.unavailableServers[0].tools.map((t) => [
      t.server,
      t.name,
      t.fingerprint,
    ]),
    [
      ["alpha", "search", fp("1")],
      ["alpha", "fetch", fp("2")],
    ],
  );

  assert.equal(breakdown.unavailableServers[1].server, "gamma");
  assert.equal(
    breakdown.unavailableServers[1].reason,
    "server-presence-not-checked",
  );
  assert.equal(
    breakdown.unavailableServers[1].reasonLabel,
    "Local server presence could not be checked",
  );

  assert.equal(breakdown.availableSkills.length, 1);
  assert.equal(breakdown.availableSkills[0].name, "guide");
  assert.equal(breakdown.unavailableSkills.length, 1);
  assert.equal(breakdown.unavailableSkills[0].name, "secret");
  assert.equal(breakdown.unavailableSkills[0].reason, "repo-no-access");

  assert.deepEqual(breakdown.totals, {
    availableServers: 1,
    unavailableServers: 2,
    availableTools: 2,
    unavailableTools: 3,
    availableSkills: 1,
    unavailableSkills: 1,
    availableItems: 2,
    unavailableItems: 3,
    loadRestOffered: true,
    loadRestItems: 2,
    reconciledWithLoadRest: true,
  });

  const rest = chooseItems(availability, "load-rest");
  assert.equal(rest.status, "continue");
  assert.equal(rest.items.length, breakdown.totals.loadRestItems);
});

test("preserves exact tool identities when tool names repeat across available and unavailable servers", () => {
  const items = [
    tool("down-server", [["query", fp("a")]]),
    tool("up-server", [["query", fp("b")]], {
      url: "https://example.com/mcp",
    }),
    tool("up-local", [["query", fp("c")]]),
  ];
  const availability = checkAvailability(items, {
    repoAccess: () => "readable",
    serverPresent: (server) => server === "up-local",
  });

  const breakdown = summarizeRecipientRemainderByServer(availability);
  const availIds = breakdown.availableServers.flatMap((s) =>
    s.tools.map((t) => t.id),
  );
  const unavailIds = breakdown.unavailableServers.flatMap((s) =>
    s.tools.map((t) => t.id),
  );

  assert.equal(availIds.length, 2);
  assert.equal(unavailIds.length, 1);
  assert.equal(new Set([...availIds, ...unavailIds]).size, 3);

  const html = renderPage({
    title: "Test",
    body: [recipientRemainderByServerSection(availability)],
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
  assert.ok(availBlock.includes("up-server / query"));
  assert.ok(availBlock.includes(fp("b")));
  assert.ok(availBlock.includes("up-local / query"));
  assert.ok(availBlock.includes(fp("c")));
  assert.ok(!availBlock.includes("down-server / query"));
  assert.ok(unavailBlock.includes("down-server / query"));
  assert.ok(unavailBlock.includes(fp("a")));
});

test("accompanies recipientChoiceView keeping original action order and never mutating inputs", () => {
  const belt = {
    name: "sample-belt",
    version: "1.0.0",
    items: [
      tool("missing", [["read", fp("1")]]),
      skill("kept", "github.com/example/kept", "skills/kept"),
      tool("remote", [["run", fp("2")]], {
        package: "npm:@example/remote@2.0.0",
      }),
    ],
  };
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const baseView = recipientChoiceView(review);
  const baseBodyLength = baseView.body.length;
  const enriched = withRecipientRemainderByServer(
    baseView,
    review.availability,
  );

  assert.equal(baseView.body.length, baseBodyLength);
  const baseHtml = renderPage(baseView);
  const enrichedHtml = renderPage(enriched);
  assert.deepEqual(formChoices(enrichedHtml), formChoices(baseHtml));
  assert.deepEqual(formChoices(enrichedHtml), ["load-rest", "cancel"]);
  assert.ok(
    enrichedHtml.indexOf("Remainder by server") < enrichedHtml.indexOf("<form"),
  );
  assert.ok(enrichedHtml.includes("Reconciled with load-rest: 2 items"));
  assert.ok(sectionAfter(enrichedHtml, "Skills (1 available, 0 unavailable)"));
});

test("reflects recovery after recheck without changing access or ordering", () => {
  const belt = {
    name: "recheck-belt",
    version: "1.0.0",
    items: [
      tool("local-a", [["ping", fp("1")]]),
      tool("local-b", [["pong", fp("2")]]),
      skill("docs", "github.com/example/docs", "skills/docs"),
    ],
  };
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const before = summarizeRecipientRemainderByServer(shownReview.availability);
  assert.equal(before.totals.availableServers, 0);
  assert.equal(before.totals.unavailableServers, 2);
  assert.equal(before.totals.loadRestItems, 1);

  let serverAccessCalls = 0;
  const rechecked = recheckRecipientChoice(
    {
      action: ["recipient-choice"],
      reviewId: [shownReview.reviewId],
      choice: ["load-rest"],
    },
    shownReview,
    belt,
    {
      repoAccess: () => "readable",
      serverPresent: (server) => {
        serverAccessCalls += 1;
        return server === "local-a";
      },
    },
  );
  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.equal(serverAccessCalls, 2);

  const after = summarizeRecipientRemainderByServer(
    rechecked.review.availability,
  );
  assert.equal(after.totals.availableServers, 1);
  assert.equal(after.availableServers[0].server, "local-a");
  assert.equal(after.totals.unavailableServers, 1);
  assert.equal(after.unavailableServers[0].server, "local-b");
  assert.equal(after.totals.availableSkills, 1);
  assert.equal(after.totals.loadRestItems, 2);
  assert.equal(after.totals.reconciledWithLoadRest, true);

  const rest = chooseItems(rechecked.review.availability, "load-rest");
  assert.equal(rest.status, "continue");
  assert.deepEqual(
    rest.items.map((item) => (item.kind === "tool" ? item.server : item.name)),
    ["local-a", "docs"],
  );
});

test("all unavailable keeps cancel as the only choice and zero available items", () => {
  const belt = {
    name: "blocked-belt",
    version: "1.0.0",
    items: [
      tool("gone-a", [
        ["read", fp("1")],
        ["write", fp("2")],
      ]),
      tool("gone-b", [["list", fp("3")]]),
      skill("private-skill", "github.com/example/priv", "skills/priv"),
    ],
  };
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const breakdown = summarizeRecipientRemainderByServer(review.availability);
  assert.deepEqual(breakdown.choices, ["cancel"]);
  assert.equal(breakdown.totals.availableServers, 0);
  assert.equal(breakdown.totals.unavailableServers, 2);
  assert.equal(breakdown.totals.availableTools, 0);
  assert.equal(breakdown.totals.unavailableTools, 3);
  assert.equal(breakdown.totals.availableSkills, 0);
  assert.equal(breakdown.totals.unavailableSkills, 1);
  assert.equal(breakdown.totals.loadRestOffered, false);
  assert.equal(breakdown.totals.loadRestItems, 0);
  assert.equal(breakdown.totals.reconciledWithLoadRest, true);
  assert.match(breakdown.summary, /only cancel is offered/);

  const html = renderPage(
    withRecipientRemainderByServer(
      recipientChoiceView(review),
      review.availability,
    ),
  );
  assert.deepEqual(formChoices(html), ["cancel"]);
  assert.ok(html.includes("No servers are available."));
});

test("cancellation returns no items and leaves remainder summary unchanged", () => {
  const belt = {
    name: "cancel-belt",
    version: "1.0.0",
    items: [
      tool("down", [["op", fp("1")]]),
      tool("up", [["op", fp("2")]], { package: "npm:@example/up@1.0.0" }),
    ],
  };
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const before = summarizeRecipientRemainderByServer(review.availability);

  const cancelled = readRecipientChoice(
    {
      action: ["recipient-choice"],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const after = summarizeRecipientRemainderByServer(review.availability);
  assert.deepEqual(after, before);
  assert.equal(after.totals.availableServers, 1);
  assert.equal(after.totals.unavailableServers, 1);
});

test("sanitizes unsafe control and bidi characters in server, tool, and skill text", () => {
  const items = [
    tool("srv\u202e-bad", [["tool\u0007name", fp("9")]]),
    skill("sk\u202eill", "github.com/example/r\u200fe", "skills/p\u0008ath"),
  ];
  const availability = checkAvailability(items, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const html = renderPage({
    title: "Sanitize",
    body: [recipientRemainderByServerSection(availability)],
    announcement: null,
  });
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u200f"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(!html.includes("\u0008"));
  assert.ok(html.includes("srv-bad / toolname"));
});
