import assert from "node:assert/strict";
import test from "node:test";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

function server(name, tools, source = {}) {
  return {
    kind: "tool",
    server: name,
    ...source,
    tools: tools.map((tool, index) => ({
      name: tool,
      fingerprint: "sha256:" + String(index + 1).repeat(64),
    })),
  };
}

const blocked = {
  kind: "skill",
  name: "private-guide",
  repo: "github.com/example-org/private",
  path: "skills/private-guide",
  commit: "a".repeat(40),
};
const packaged = server("reports", ["read_report", "list_reports"], {
  package: "npm:@example-org/reports@1.0.0",
});
const remote = server("catalog", ["find_entry"], {
  url: "https://catalog.example.org/mcp",
});
const present = server("notes", ["read_note"]);
const missing = server("archive", ["open_record", "list_records"]);
const belt = {
  name: "mixed",
  version: "1.0.0",
  items: [blocked, packaged, present, missing, remote],
};

function forms(main) {
  return [...main.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs)].map(([, body]) =>
    Object.fromEntries(
      [...body.matchAll(/name="([^"]+)" value="([^"]+)"/g)].map(
        ([, name, value]) => [name, [value]],
      ),
    ),
  );
}

test("only package and URL rows flag separate setup beside the affected tools", () => {
  const checked = [];
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent(name) {
      checked.push(name);
      return name === present.server;
    },
  });
  const { main, announcement } = renderUpdate(recipientChoiceView(review));
  assert.deepEqual(checked, ["notes", "archive"]);
  assert.equal(
    announcement,
    "Unavailable: 1 skill and 2 tools in 1 server group; remaining: 4 tools in 3 server groups for mixed.",
  );

  const [unavailable, remaining] = main.split("Items that remain");
  assert.match(unavailable, /private-guide.*Repository not accessible/s);
  assert.match(
    unavailable,
    /archive.*Local server not present and has no address.*open_record.*list_records/s,
  );
  assert.doesNotMatch(unavailable, /setup|continuing does not add/i);
  const rows = [
    ...remaining.matchAll(/<strong>(.*?)<\/strong><dl>(.*?)<\/dl>/gs),
  ];
  assert.deepEqual(
    rows.map(([, name]) => name),
    ["reports", "notes", "catalog"],
  );
  for (const [index, item] of [packaged, present, remote].entries()) {
    const details = rows[index][2];
    assert.deepEqual(
      [...details.matchAll(/<li>(.*?)<\/li>/g)].map(([, name]) => name),
      item.tools.map(({ name }) => name),
    );
    if (item === present) {
      assert.match(details, /Local server.*already present/is);
      assert.doesNotMatch(details, /setup|continuing does not add/i);
    } else {
      assert.ok(details.includes(item.package ?? item.url));
      assert.match(details, /may still require separate setup/i);
      assert.match(details, /continuing does not add this server/i);
    }
  }
});

test("the rendered choices select only the reviewed remainder and reject a changed address", () => {
  const facts = {
    repoAccess: () => "no-access",
    serverPresent: (name) => name === present.server,
  };
  const review = reviewRecipientAvailability(belt, facts);
  const before = structuredClone(review);
  const { main } = renderUpdate(recipientChoiceView(review));
  const actions = forms(main);
  assert.deepEqual(
    actions,
    ["load-rest", "cancel"].map((choice) => ({
      action: ["recipient-choice"],
      reviewId: [review.reviewId],
      choice: [choice],
    })),
  );
  const [load, cancel] = actions;
  assert.deepEqual(readRecipientChoice(load, review), {
    status: "continue",
    choice: "load-rest",
    reviewId: review.reviewId,
    items: [packaged, present, remote],
  });
  const cancelled = readRecipientChoice(cancel, review);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  const refused = readRecipientChoice(
    { ...load, choice: ["load-all"] },
    review,
  );
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
  assert.deepEqual(review, before);

  const changed = structuredClone(belt);
  changed.items.at(-1).url = "https://catalog.example.org/v2";
  const current = reviewRecipientAvailability(changed, facts);
  const stale = readRecipientChoice(load, current);
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  const refreshed = renderUpdate(stale.view);
  assert.ok(refreshed.main.includes(changed.items.at(-1).url));
  assert.deepEqual(forms(refreshed.main)[0].reviewId, [current.reviewId]);
});
