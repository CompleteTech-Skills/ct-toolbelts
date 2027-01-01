import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { chooseItems } from "../packages/core/src/unavailable-items.ts";
import {
  diffRecipientAvailability,
  recheckRecipientChoiceWithDiff,
} from "../packages/picker/src/recipient-availability-diff.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientSurvivorReviewView } from "../packages/picker/src/recipient-survivor-review.ts";

function sources(team, pin, companion) {
  return {
    skill: {
      kind: "skill",
      name: "site-review",
      repo: `github.com/example-org/${team}`,
      path: "skills/site-review",
      commit: pin.repeat(40),
    },
    server: {
      kind: "tool",
      server: `${team}-tools`,
      tools: [
        { name: "preview", fingerprint: `sha256:${pin.repeat(64)}` },
        { name: companion, fingerprint: `sha256:${"0".repeat(63)}${pin}` },
      ],
    },
  };
}

const north = sources("north", "a", "inspect");
const south = sources("south", "b", "compare");
// This server survives both swaps and must never count as a recovery.
const shared = {
  kind: "tool",
  server: "shared",
  package: "npm:shared@1.0.0",
  tools: [{ name: "lint", fingerprint: `sha256:${"c".repeat(64)}` }],
};

async function importFixture() {
  const text = JSON.stringify({
    format_version: 1,
    name: "review-site",
    version: "1.0.0",
    items: [north.skill, south.skill, shared, north.server, south.server],
  });
  const preview = await previewImport(
    { kind: "file", path: "review-site.yaml" },
    {
      async openFile() {
        async function* chunks() {
          yield new TextEncoder().encode(text);
        }
        return { isFile: true, chunks: chunks() };
      },
      fetch: () => assert.fail("Unexpected network request"),
    },
  );
  assert.equal(preview.status, "preview");
  return preview.belt;
}

function factsFor({ skill, server }) {
  return {
    repoAccess: (repo) => (repo === skill.repo ? "readable" : "no-access"),
    serverPresent: (name) => name === server.server,
  };
}

function submit(belt, review, choice, facts) {
  return recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: [choice],
    },
    review,
    belt,
    facts,
  );
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function lines(node) {
  return typeof node === "string" ? [node] : node.children.flatMap(lines);
}

function memberRows(item) {
  return item.kind === "skill"
    ? [[item.name, `Folder: ${item.repo}/${item.path}`]]
    : item.tools.map(({ name }) => [`${item.server} / ${name}`]);
}

const labels = {
  "repo-no-access": "Repository not accessible",
  "server-without-address": "Local server not present and has no address",
};

function checkReview(belt, review, present, missing) {
  const { availability } = review;
  assert.deepEqual(availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(chooseItems(availability, "load-all"), {
    status: "needs-choice",
    items: [],
  });
  const selected = chooseItems(availability, "load-rest");
  assert.deepEqual(selected, {
    status: "continue",
    items: [present.skill, shared, present.server],
  });
  assert.deepEqual(availability.available, selected.items);
  assert.deepEqual(
    availability.unavailable.map(({ item, reason }) => [item, reason]),
    [
      [missing.skill, "repo-no-access"],
      [missing.server, "server-without-address"],
    ],
  );

  const facts = factsFor(present);
  const view = recipientSurvivorReviewView(belt, facts);
  assert.deepEqual(elements(view.body, "th").flatMap(lines), [
    "Retained (4)",
    "Omitted (3)",
  ]);
  const columns = elements(view.body, "td").map((cell) =>
    elements(cell.children, "li").map(lines),
  );
  const omitted = availability.unavailable.flatMap(
    ({ item, reason, message }) => {
      assert.ok(message.includes(item.repo ?? item.server));
      return memberRows(item).map((row) => [
        ...row,
        `Reason: ${labels[reason]}`,
        message,
      ]);
    },
  );
  assert.deepEqual(columns, [selected.items.flatMap(memberRows), omitted]);

  const confirmed = submit(belt, review, "load-rest", facts);
  assert.equal(confirmed.status, "continue");
  assert.deepEqual(confirmed.items, selected.items);
}

function changeDetails(item) {
  if (item.kind === "skill") {
    const { kind, name, repo, path } = item;
    return {
      item,
      label: name,
      identity: { kind, name, repo, path },
      tools: [],
    };
  }
  const tools = item.tools.map(({ name }) => name);
  return {
    item,
    label: item.server,
    identity: { kind: "tool", server: item.server, tools },
    tools,
  };
}

function swap(belt, previous, present, missing) {
  const result = submit(belt, previous, "load-rest", factsFor(present));
  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "availability-changed");
  assert.deepEqual(result.items, []);
  const current = result.review;
  assert.notEqual(current.reviewId, previous.reviewId);
  assert.equal(
    current.availability.available.length,
    previous.availability.available.length,
  );
  checkReview(belt, current, present, missing);

  // Both omitted items recover and both formerly available sources drop out.
  const diff = diffRecipientAvailability(previous, current);
  assert.deepEqual(result.diff, diff);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.allUnavailable, false);
  assert.deepEqual(diff.changedReasons, []);
  assert.deepEqual(
    diff.newlyUnavailable,
    current.availability.unavailable.map(({ item, reason, message }) => ({
      ...changeDetails(item),
      reason,
      reasonLabel: labels[reason],
      message,
    })),
  );
  assert.deepEqual(
    diff.returned,
    previous.availability.unavailable.map(({ item, reason, message }) => ({
      ...changeDetails(item),
      previousReason: reason,
      previousReasonLabel: labels[reason],
      previousMessage: message,
    })),
  );
  return current;
}

test("equal survivor counts still require a new choice when same-named skills and tools swap sources", async (t) => {
  const belt = await importFixture();
  const original = structuredClone(belt);
  const initial = reviewRecipientAvailability(belt, factsFor(north));
  checkReview(belt, initial, north, south);

  const swapped = swap(belt, initial, south, north);
  assert.deepEqual(belt, original);
  assert.deepEqual(chooseItems(swapped.availability, "cancel"), {
    status: "cancelled",
    items: [],
  });
  const probe = t.mock.fn();
  const cancelled = submit(belt, swapped, "cancel", {
    repoAccess: probe,
    serverPresent: probe,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(probe.mock.callCount(), 0);
  assert.deepEqual(belt, original);

  const restored = swap(belt, swapped, north, south);
  assert.deepEqual(restored, initial);
  assert.deepEqual(belt, original);
});
