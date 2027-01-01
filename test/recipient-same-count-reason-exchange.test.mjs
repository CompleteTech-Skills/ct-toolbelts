import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import {
  diffRecipientAvailability,
  recheckRecipientChoiceWithDiff,
} from "../packages/picker/src/recipient-availability-diff.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientSurvivorReviewView } from "../packages/picker/src/recipient-survivor-review.ts";

const repoOne = "github.com/example-org/one";
const repoTwo = "github.com/example-org/two";
const folderOne = {
  kind: "skill",
  name: "one-guide",
  repo: repoOne,
  path: "skills/one-guide",
  commit: "a".repeat(40),
};
const folderTwo = {
  kind: "skill",
  name: "two-guide",
  repo: repoTwo,
  path: "skills/two-guide",
  commit: "b".repeat(40),
};
const serverOne = {
  kind: "tool",
  server: "one-local",
  tools: [
    { name: "one_read", fingerprint: `sha256:${"1".repeat(64)}` },
    { name: "one_write", fingerprint: `sha256:${"2".repeat(64)}` },
  ],
};
const serverTwo = {
  kind: "tool",
  server: "two-local",
  tools: [
    { name: "two_search", fingerprint: `sha256:${"3".repeat(64)}` },
    { name: "two_open", fingerprint: `sha256:${"4".repeat(64)}` },
  ],
};
const belt = {
  name: "reason-exchange",
  version: "1.0.0",
  items: [folderOne, folderTwo, serverOne, serverTwo],
};

function facts(access, presence) {
  return {
    repoAccess(repo) {
      const state = access.get(repo);
      if (state === "throws") throw new Error("synthetic repo check failure");
      return state;
    },
    serverPresent(server) {
      const state = presence.get(server);
      if (state === "throws") throw new Error("synthetic server check failure");
      return state;
    },
  };
}

const firstFacts = facts(
  new Map([
    [repoOne, "no-access"],
    [repoTwo, "unknown"],
  ]),
  new Map([
    [serverOne.server, false],
    [serverTwo.server, "throws"],
  ]),
);
const exchangedFacts = facts(
  new Map([
    [repoOne, "unknown"],
    [repoTwo, "no-access"],
  ]),
  new Map([
    [serverOne.server, "throws"],
    [serverTwo.server, false],
  ]),
);
const recoveredFacts = facts(
  new Map([
    [repoOne, "readable"],
    [repoTwo, "no-access"],
  ]),
  new Map([
    [serverOne.server, true],
    [serverTwo.server, false],
  ]),
);

function itemLabel(item) {
  return item.kind === "skill" ? item.name : item.server;
}

function reasonMap(availability) {
  return new Map(
    availability.unavailable.map(({ item, reason }) => [
      itemLabel(item),
      reason,
    ]),
  );
}

function submit(review, choice, currentFacts) {
  return recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: [choice],
    },
    review,
    belt,
    currentFacts,
  );
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

function survivorRows(factsForReview) {
  const view = recipientSurvivorReviewView(belt, factsForReview);
  const [header] = elements(view.body, "tr");
  const cells = elements(header.children, "th").map(textOf);
  const [row] = elements(view.body, "tbody").flatMap((body) =>
    elements(body.children, "tr"),
  );
  const columns = elements(row.children, "td").map((cell) =>
    elements(cell.children, "li").map(textOf),
  );
  return { cells, columns };
}

function assertSnapshot(review, currentFacts, expectedReasons) {
  const direct = checkAvailability(belt.items, currentFacts);
  assert.deepEqual(review.availability, direct);
  assert.deepEqual(reasonMap(review.availability), new Map(expectedReasons));

  const selected = chooseItems(review.availability, "load-rest");
  if (review.availability.available.length === 0) {
    assert.deepEqual(selected, { status: "needs-choice", items: [] });
  } else {
    assert.deepEqual(selected, {
      status: "continue",
      items: review.availability.available,
    });
  }

  const { cells, columns } = survivorRows(currentFacts);
  assert.deepEqual(cells, [
    `Retained (${review.availability.available.reduce((n, item) => n + (item.kind === "tool" ? item.tools.length : 1), 0)})`,
    `Omitted (${review.availability.unavailable.reduce((n, entry) => n + (entry.item.kind === "tool" ? entry.item.tools.length : 1), 0)})`,
  ]);
  assert.deepEqual(
    columns[0],
    review.availability.available.flatMap((item) =>
      item.kind === "skill"
        ? [`${item.name}Folder: ${item.repo}/${item.path}`]
        : item.tools.map((tool) => `${item.server} / ${tool.name}`),
    ),
  );
  assert.deepEqual(
    columns[1],
    review.availability.unavailable.flatMap(({ item, reason, message }) =>
      item.kind === "skill"
        ? [
            `${item.name}Folder: ${item.repo}/${item.path}Reason: ${reasonLabel(reason)}${message}`,
          ]
        : item.tools.map(
            (tool) =>
              `${item.server} / ${tool.name}Reason: ${reasonLabel(reason)}${message}`,
          ),
    ),
  );
}

function reasonLabel(reason) {
  return {
    "repo-no-access": "Repository not accessible",
    "repo-not-checked": "Repository access could not be checked",
    "server-without-address": "Local server not present and has no address",
    "server-presence-not-checked": "Local server presence could not be checked",
  }[reason];
}

test("same-count reason exchanges preserve exact recipient explanations and recover only one repository and server", () => {
  const original = structuredClone(belt);
  const first = reviewRecipientAvailability(belt, firstFacts);
  assertSnapshot(first, firstFacts, [
    [folderOne.name, "repo-no-access"],
    [folderTwo.name, "repo-not-checked"],
    [serverOne.server, "server-without-address"],
    [serverTwo.server, "server-presence-not-checked"],
  ]);
  assert.equal(first.availability.available.length, 0);
  assert.deepEqual(first.availability.choices, ["cancel"]);

  const exchangedResult = submit(first, "cancel", exchangedFacts);
  assert.equal(exchangedResult.status, "cancelled");
  assert.deepEqual(exchangedResult.items, []);

  const exchanged = reviewRecipientAvailability(belt, exchangedFacts);
  assert.equal(
    exchanged.availability.unavailable.length,
    first.availability.unavailable.length,
  );
  assert.equal(
    exchanged.availability.available.length,
    first.availability.available.length,
  );
  assertSnapshot(exchanged, exchangedFacts, [
    [folderOne.name, "repo-not-checked"],
    [folderTwo.name, "repo-no-access"],
    [serverOne.server, "server-presence-not-checked"],
    [serverTwo.server, "server-without-address"],
  ]);
  const exchangeDiff = diffRecipientAvailability(first, exchanged);
  assert.deepEqual(
    exchangeDiff.changedReasons.map(
      ({ label, previousReason, currentReason }) => [
        label,
        previousReason,
        currentReason,
      ],
    ),
    [
      [folderOne.name, "repo-no-access", "repo-not-checked"],
      [folderTwo.name, "repo-not-checked", "repo-no-access"],
      [
        serverOne.server,
        "server-without-address",
        "server-presence-not-checked",
      ],
      [
        serverTwo.server,
        "server-presence-not-checked",
        "server-without-address",
      ],
    ],
  );
  assert.deepEqual(exchangeDiff.newlyUnavailable, []);
  assert.deepEqual(exchangeDiff.returned, []);

  const recovered = reviewRecipientAvailability(belt, recoveredFacts);
  assertSnapshot(recovered, recoveredFacts, [
    [folderTwo.name, "repo-no-access"],
    [serverTwo.server, "server-without-address"],
  ]);
  assert.deepEqual(
    diffRecipientAvailability(exchanged, recovered).returned.map(
      ({ label, previousReason, tools }) => [label, previousReason, tools],
    ),
    [
      [folderOne.name, "repo-not-checked", []],
      [
        serverOne.server,
        "server-presence-not-checked",
        ["one_read", "one_write"],
      ],
    ],
  );
  assert.deepEqual(
    diffRecipientAvailability(exchanged, recovered).changedReasons,
    [],
  );
  assert.deepEqual(
    diffRecipientAvailability(exchanged, recovered).newlyUnavailable,
    [],
  );

  const selected = submit(recovered, "load-rest", recoveredFacts);
  assert.equal(selected.status, "continue");
  assert.deepEqual(selected.items, [folderOne, serverOne]);
  assert.deepEqual(chooseItems(recovered.availability, "load-rest"), {
    status: "continue",
    items: [folderOne, serverOne],
  });

  const probes = { repo: 0, server: 0 };
  const cancelled = submit(recovered, "cancel", {
    repoAccess() {
      probes.repo += 1;
      throw new Error("cancel should not check repository access");
    },
    serverPresent() {
      probes.server += 1;
      throw new Error("cancel should not check server presence");
    },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.deepEqual(probes, { repo: 0, server: 0 });
  assert.deepEqual(belt, original);
});
