import assert from "node:assert/strict";
import test from "node:test";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientRecheckWorklist,
  refreshRecipientRecheckWorklist,
} from "../packages/picker/src/recipient-recheck-worklist.ts";

const shared = "github.com/example/shared";
const restricted = "github.com/example/restricted";
const other = "github.com/example/other";

function skill(repo, path) {
  return { kind: "skill", name: "review", repo, path, commit: "a".repeat(40) };
}

function server(server, ...names) {
  return {
    kind: "tool",
    server,
    tools: names.map((name) => ({
      name,
      fingerprint: "sha256:" + "b".repeat(64),
    })),
  };
}

const belt = {
  name: "site-review",
  version: "1.0.0",
  items: [
    skill(shared, "docs/review"),
    server("preview", "open_page", "list_pages"),
    skill(restricted, "release/review"),
    skill(shared, "code/review"),
    server("missing", "publish", "unpublish"),
    skill(other, "tests/review"),
    {
      ...server("portable", "check_links"),
      package: "npm:example-tools@1.0.0",
    },
  ],
};

const unknownFacts = {
  repoAccess: () => "unknown",
  serverPresent() {
    throw new Error("unavailable");
  },
};

const initialFacts = {
  repoAccess(repo) {
    if (repo === shared) throw new Error("temporary lookup failure");
    return repo === restricted ? "no-access" : "readable";
  },
  serverPresent(name) {
    if (name === "preview") throw new Error("temporary inventory failure");
    return false;
  },
};

test("the current result gives one immutable check per repo or server, separate from definite omissions", () => {
  const availability = checkAvailability(belt.items, initialFacts);
  const before = structuredClone(availability);
  const list = buildRecipientRecheckWorklist(availability);
  assert.deepEqual(list.repositories, [
    {
      repo: shared,
      skills: [
        { name: "review", path: "docs/review" },
        { name: "review", path: "code/review" },
      ],
    },
  ]);
  assert.deepEqual(list.servers, [
    { server: "preview", tools: ["open_page", "list_pages"] },
  ]);
  assert.deepEqual(list.confirmedUnavailable, [
    {
      reason: "repo-no-access",
      repo: restricted,
      name: "review",
      path: "release/review",
    },
    {
      reason: "server-without-address",
      server: "missing",
      tools: ["publish", "unpublish"],
    },
  ]);
  assert.deepEqual(list.choices, ["load-rest", "cancel"]);
  assert.deepEqual(availability, before);
  assert.throws(() => (list.repositories[0].skills[0].path = "."), TypeError);
  assert.throws(() => list.servers[0].tools.pop(), TypeError);
  assert.throws(
    () => list.confirmedUnavailable[1].tools.push("extra"),
    TypeError,
  );
  assert.throws(() => list.choices.push("load-all"), TypeError);
  availability.unavailable[1].tools.pop();
  assert.equal(list.servers[0].tools.length, 2);
});

test("group supplied rows by exact server, even when names of tools overlap", () => {
  const availability = checkAvailability(
    [
      server("local", "list_pages"),
      server("backup", "list_pages"),
      server("local", "open_page"),
    ],
    unknownFacts,
  );
  const list = buildRecipientRecheckWorklist(availability);
  assert.deepEqual(list.servers, [
    { server: "local", tools: ["list_pages", "open_page"] },
    { server: "backup", tools: ["list_pages"] },
  ]);
  assert.deepEqual(list.choices, ["cancel"]);
});

function submittedChoices(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map((form) => {
      const values = Object.fromEntries(
        form.children
          .filter((node) => node.tag === "input")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      );
      assert.deepEqual(values.action, [RECIPIENT_CHOICE_ACTION]);
      return values;
    });
}

test("a check that stays unknown remains in the announcement beside new checks", () => {
  const first = refreshRecipientRecheckWorklist(belt, initialFacts);
  const next = refreshRecipientRecheckWorklist(belt, {
    repoAccess: (repo) => (repo === restricted ? "no-access" : "unknown"),
    serverPresent: unknownFacts.serverPresent,
  });
  assert.equal(
    next.view.announcement,
    `4 checks remain. Check access to ${shared}. Check access to ${other}. Check for local server preview. Check for local server missing.`,
  );
  assert.deepEqual(
    next.worklist.repositories[0],
    first.worklist.repositories[0],
  );
  assert.deepEqual(next.worklist.servers[0], first.worklist.servers[0]);
  assert.deepEqual(next.worklist.confirmedUnavailable, [
    first.worklist.confirmedUnavailable[0],
  ]);
});

test("each refresh announces all current checks, including newly unknown facts and excluding confirmed denials", () => {
  const checkedServers = [];
  const first = refreshRecipientRecheckWorklist(belt, {
    ...initialFacts,
    serverPresent(name) {
      checkedServers.push(name);
      return initialFacts.serverPresent(name);
    },
  });
  assert.deepEqual(checkedServers, ["preview", "missing"]);
  assert.equal(
    first.view.announcement,
    `2 checks remain. Check access to ${shared}. Check for local server preview.`,
  );
  const html = renderPage(first.view);
  const section = html.slice(
    html.indexOf("Checks still needed"),
    html.indexOf("</section>"),
  );
  assert.match(section, /docs\/review.*code\/review/s);
  assert.match(section, /open_page.*list_pages/s);
  assert.doesNotMatch(section, /restricted|missing|temporary/);
  assert.match(html, /Confirmed unavailable/);
  assert.doesNotMatch(html, /temporary/);
  assert.match(html, /Load remaining items/);
  assert.match(html, /Cancel import/);

  const second = refreshRecipientRecheckWorklist(belt, {
    repoAccess: (repo) =>
      repo === other
        ? "unknown"
        : repo === restricted
          ? "no-access"
          : "readable",
    serverPresent: (name) => name === "preview",
  });
  assert.equal(
    second.view.announcement,
    `1 check remains. Check access to ${other}.`,
  );
  assert.deepEqual(second.worklist.servers, []);
  assert.deepEqual(
    second.worklist.repositories.map((r) => r.repo),
    [other],
  );
  assert.equal(first.worklist.repositories[0].repo, shared);
  assert.deepEqual(second.worklist.choices, ["load-rest", "cancel"]);
  const [oldRest] = submittedChoices(first.view);
  const [loadRest, cancelImport] = submittedChoices(second.view);
  const stale = readRecipientChoice(oldRest, second.review);
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  const cancel = readRecipientChoice(cancelImport, second.review);
  assert.equal(cancel.status, "cancelled");
  assert.deepEqual(cancel.items, []);
  const rest = readRecipientChoice(loadRest, second.review);
  assert.equal(rest.status, "continue");
  assert.deepEqual(rest.items, [
    belt.items[0],
    belt.items[1],
    belt.items[3],
    belt.items[6],
  ]);
});

test("one pending server check can confirm two unavailable tools", () => {
  const local = {
    ...belt,
    items: [server("example-mcp-server", "create_page", "publish_page")],
  };
  const pending = refreshRecipientRecheckWorklist(local, unknownFacts);
  assert.equal(
    pending.view.announcement,
    "1 check remains. Check for local server example-mcp-server.",
  );

  const { view } = refreshRecipientRecheckWorklist(local, {
    ...unknownFacts,
    serverPresent: () => false,
  });
  assert.match(
    renderPage(view),
    /Unavailable items \(2 tools in 1 server group\)/,
  );
  assert.equal(
    view.announcement,
    "No checks remain. 2 items are confirmed unavailable.",
  );
});

test("finishing all checks can mean a denial, a partial import or full availability", () => {
  const denied = { repoAccess: () => "no-access", serverPresent: () => false };
  const local = { ...belt, items: belt.items.slice(0, 2) };
  const unknown = refreshRecipientRecheckWorklist(local, unknownFacts);
  assert.deepEqual(unknown.worklist.choices, ["cancel"]);
  const none = refreshRecipientRecheckWorklist(local, denied);
  assert.equal(
    none.view.announcement,
    "No checks remain. 3 items are confirmed unavailable.",
  );
  assert.match(
    renderPage(none.view),
    /Unavailable items \(1 skill and 2 tools in 1 server group\)/,
  );
  assert.deepEqual(none.worklist.choices, ["cancel"]);
  const [onlyChoice] = submittedChoices(none.view);
  const invalid = readRecipientChoice(
    { ...onlyChoice, choice: ["load-rest"] },
    none.review,
  );
  assert.equal(invalid.reason, "invalid-choice");
  assert.deepEqual(invalid.items, []);
  assert.doesNotMatch(
    renderPage(none.view),
    /Load remaining items|Load all items/,
  );
  const partial = refreshRecipientRecheckWorklist(local, {
    ...denied,
    serverPresent: () => true,
  });
  assert.equal(
    partial.view.announcement,
    "No checks remain. 1 item is confirmed unavailable.",
  );
  assert.deepEqual(partial.worklist.choices, ["load-rest", "cancel"]);
  const full = refreshRecipientRecheckWorklist(local, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  assert.equal(full.view.announcement, "No checks remain.");
  assert.deepEqual(full.worklist.choices, ["load-all", "cancel"]);
});
