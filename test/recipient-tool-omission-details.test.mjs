import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  RECIPIENT_TOOL_OMISSION_RETURN_ACTION,
  RECIPIENT_TOOL_OMISSION_SEARCH_ACTION,
  handleRecipientToolOmissionAction,
  recheckRecipientToolOmissionDetails,
  recipientToolOmissionDetails,
  searchRecipientToolOmissions,
} from "../packages/picker/src/recipient-tool-omission-details.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_A =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_B =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_C =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function collectText(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  return (node.children ?? []).map(collectText).join(" ");
}

function viewText(view) {
  return [view.title, view.announcement ?? "", ...view.body.map(collectText)]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function collectForms(node, forms = []) {
  if (!node || typeof node !== "object") return forms;
  if (Array.isArray(node.body)) {
    for (const child of node.body) {
      collectForms(child, forms);
    }
    return forms;
  }
  if (node.tag === "form") {
    const fields = {};
    for (const child of node.children ?? []) {
      if (
        child &&
        typeof child === "object" &&
        child.tag === "input" &&
        child.attrs?.type === "hidden" &&
        typeof child.attrs.name === "string"
      ) {
        fields[child.attrs.name] = child.attrs.value;
      }
    }
    forms.push(fields);
  }
  for (const child of node.children ?? []) {
    collectForms(child, forms);
  }
  return forms;
}

function sampleBelt() {
  return {
    name: "web-audit-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint-pages",
        repo: "github.com/example-org/public-skills",
        path: "skills/lint-pages",
        commit: COMMIT,
      },
      {
        kind: "tool",
        server: "cobalt-bridge",
        tools: [
          { name: "fetch_dom", fingerprint: FP_A },
          { name: "read_metrics", fingerprint: FP_B },
          { name: "export_snapshot", fingerprint: FP_C },
        ],
      },
      {
        kind: "tool",
        server: "local-helper",
        tools: [{ name: "fetch_dom", fingerprint: FP_A }],
      },
      {
        kind: "tool",
        server: "hosted-tools",
        package: "npm:@example-org/hosted-tools@1.0.0",
        tools: [{ name: "fetch_dom", fingerprint: FP_A }],
      },
    ],
  };
}

function syntheticFacts({
  presentServers = new Set(["local-helper"]),
  throwForServers = new Set(),
  repoAccess = () => "readable",
} = {}) {
  return {
    repoAccess,
    serverPresent(server) {
      if (throwForServers.has(server)) {
        throw new Error(`simulated check error for ${server}`);
      }
      return presentServers.has(server);
    },
  };
}

test("lists multiple tools behind one missing server with parent reason", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const details = recipientToolOmissionDetails(review);

  assert.equal(details.allOmittedTools.length, 3);
  assert.deepEqual(
    details.allOmittedTools.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
      reason: entry.reason,
      qualifiedName: entry.qualifiedName,
    })),
    [
      {
        server: "cobalt-bridge",
        tool: "fetch_dom",
        reason: "server-without-address",
        qualifiedName: "cobalt-bridge / fetch_dom",
      },
      {
        server: "cobalt-bridge",
        tool: "read_metrics",
        reason: "server-without-address",
        qualifiedName: "cobalt-bridge / read_metrics",
      },
      {
        server: "cobalt-bridge",
        tool: "export_snapshot",
        reason: "server-without-address",
        qualifiedName: "cobalt-bridge / export_snapshot",
      },
    ],
  );
  assert.deepEqual(details.choices, ["load-rest", "cancel"]);
  assert.equal(details.remainingCount, 3);

  const text = viewText(details.view);
  assert.match(text, /cobalt-bridge \/ fetch_dom/);
  assert.match(text, /cobalt-bridge \/ read_metrics/);
  assert.match(text, /cobalt-bridge \/ export_snapshot/);
  assert.match(text, /Local server not present and has no address/);
});

test("search finds a tool when its parent server has a different name and shows parent reason", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const initial = recipientToolOmissionDetails(review);

  const searched = searchRecipientToolOmissions(initial, "READ_METRICS");
  assert.equal(searched.query, "READ_METRICS");
  assert.equal(searched.matches.length, 1);
  assert.equal(searched.matches[0].server, "cobalt-bridge");
  assert.equal(searched.matches[0].tool, "read_metrics");
  assert.equal(searched.matches[0].reason, "server-without-address");
  assert.equal(
    searched.matches[0].reasonLabel,
    "Local server not present and has no address",
  );

  const text = viewText(searched.view);
  assert.match(text, /cobalt-bridge \/ read_metrics/);
  assert.match(text, /Local server not present and has no address/);
  assert.doesNotMatch(text, /cobalt-bridge \/ fetch_dom/);
  assert.doesNotMatch(text, /cobalt-bridge \/ export_snapshot/);

  const forms = collectForms(searched.view);
  const choiceForms = forms.filter((f) => f.action === RECIPIENT_CHOICE_ACTION);
  assert.deepEqual(
    choiceForms.map((f) => f.choice),
    ["load-rest", "cancel"],
  );
  assert.ok(
    forms.some((f) => f.action === RECIPIENT_TOOL_OMISSION_RETURN_ACTION),
  );
});

test("search field has an accessible label", () => {
  const review = reviewRecipientAvailability(sampleBelt(), syntheticFacts());
  const details = recipientToolOmissionDetails(review);

  assert.deepEqual(accessibilityProblems(details.view), []);
});

test("identical tool names on usable servers are excluded from omitted tool matches", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const initial = recipientToolOmissionDetails(review);

  const searched = searchRecipientToolOmissions(initial, "fetch_dom");
  assert.equal(searched.matches.length, 1);
  assert.equal(searched.matches[0].server, "cobalt-bridge");
  assert.equal(searched.matches[0].tool, "fetch_dom");

  const text = viewText(searched.view);
  assert.match(text, /cobalt-bridge \/ fetch_dom/);
  assert.doesNotMatch(text, /local-helper \/ fetch_dom/);
  assert.doesNotMatch(text, /hosted-tools \/ fetch_dom/);
});

test("no-matches search reports empty result while keeping choices and return action", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const initial = recipientToolOmissionDetails(review);

  const searched = searchRecipientToolOmissions(initial, "nonexistent_tool");
  assert.equal(searched.matches.length, 0);
  assert.equal(searched.allOmittedTools.length, 3);
  assert.deepEqual(searched.choices, ["load-rest", "cancel"]);

  const text = viewText(searched.view);
  assert.match(text, /No omitted tools match "nonexistent_tool"/);
  assert.match(text, /Load remaining items/);
  assert.match(text, /Cancel import/);

  const forms = collectForms(searched.view);
  const choiceForms = forms.filter((f) => f.action === RECIPIENT_CHOICE_ACTION);
  assert.deepEqual(
    choiceForms.map((f) => f.choice),
    ["load-rest", "cancel"],
  );
  assert.ok(
    forms.some((f) => f.action === RECIPIENT_TOOL_OMISSION_RETURN_ACTION),
  );
});

test("returning from search preserves complete remainder and cancel choices", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const searched = searchRecipientToolOmissions(
    recipientToolOmissionDetails(review),
    "export_snapshot",
  );

  const returned = handleRecipientToolOmissionAction(searched, {
    action: [RECIPIENT_TOOL_OMISSION_RETURN_ACTION],
    reviewId: [review.reviewId],
  });

  assert.equal(returned.status, "returned");
  assert.equal(returned.details.query, "");
  assert.equal(returned.view.title, "Check item availability");

  const text = viewText(returned.view);
  assert.match(text, /Items that remain/);
  assert.match(text, /lint-pages/);
  assert.match(text, /local-helper/);
  assert.match(text, /hosted-tools/);

  const forms = collectForms(returned.view);
  const choiceForms = forms.filter((f) => f.action === RECIPIENT_CHOICE_ACTION);
  assert.deepEqual(
    choiceForms.map((f) => ({ reviewId: f.reviewId, choice: f.choice })),
    [
      { reviewId: review.reviewId, choice: "load-rest" },
      { reviewId: review.reviewId, choice: "cancel" },
    ],
  );

  const loadRest = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(loadRest.status, "continue");
  assert.equal(loadRest.items.length, 3);
});

test("stale reviewId and invalid action are refused without changing state", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const initial = recipientToolOmissionDetails(review, "read_metrics");

  const staleSearch = handleRecipientToolOmissionAction(initial, {
    action: [RECIPIENT_TOOL_OMISSION_SEARCH_ACTION],
    reviewId: ["stale-review-id"],
    query: ["fetch_dom"],
  });
  assert.equal(staleSearch.status, "refused");
  assert.equal(staleSearch.reason, "stale-review");
  assert.equal(staleSearch.details.query, "read_metrics");
  assert.equal(staleSearch.details.matches.length, 1);

  const staleReturn = handleRecipientToolOmissionAction(initial, {
    action: [RECIPIENT_TOOL_OMISSION_RETURN_ACTION],
    reviewId: ["stale-review-id"],
  });
  assert.equal(staleReturn.status, "refused");
  assert.equal(staleReturn.reason, "stale-review");
  assert.equal(staleReturn.details.query, "read_metrics");

  const badAction = handleRecipientToolOmissionAction(initial, {
    action: ["unknown-action"],
    reviewId: [review.reviewId],
  });
  assert.equal(badAction.status, "refused");
  assert.equal(badAction.reason, "invalid-action");
  assert.equal(badAction.details.query, "read_metrics");
});

test("handles server-presence-not-checked reason next to omitted tools", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(
    belt,
    syntheticFacts({ throwForServers: new Set(["cobalt-bridge"]) }),
  );
  const details = recipientToolOmissionDetails(review, "export_snapshot");

  assert.equal(details.matches.length, 1);
  assert.equal(details.matches[0].reason, "server-presence-not-checked");
  assert.equal(
    details.matches[0].reasonLabel,
    "Local server presence could not be checked",
  );
  assert.match(
    viewText(details.view),
    /Local server presence could not be checked/,
  );
});

test("recheck restoring the missing group removes omitted tools and updates choices", () => {
  const belt = sampleBelt();
  const snapshot = JSON.stringify(belt);
  const initialReview = reviewRecipientAvailability(belt, syntheticFacts());
  const initialDetails = recipientToolOmissionDetails(
    initialReview,
    "read_metrics",
  );
  assert.equal(initialDetails.matches.length, 1);
  assert.deepEqual(initialDetails.choices, ["load-rest", "cancel"]);

  const restored = recheckRecipientToolOmissionDetails(
    initialDetails,
    belt,
    syntheticFacts({
      presentServers: new Set(["local-helper", "cobalt-bridge"]),
    }),
  );

  assert.equal(restored.restoredTools.length, 3);
  assert.equal(restored.details.allOmittedTools.length, 0);
  assert.equal(restored.details.matches.length, 0);
  assert.equal(restored.details.groups.length, 0);
  assert.equal(restored.details.remainingCount, 4);
  assert.deepEqual(restored.details.choices, ["load-all", "cancel"]);
  assert.notEqual(restored.details.review.reviewId, initialReview.reviewId);
  assert.match(
    restored.details.view.announcement ?? "",
    /Recheck restored 3 tools/,
  );
  assert.equal(JSON.stringify(belt), snapshot);
});

test("recheck reason changes do not report unavailable tools as restored", () => {
  const belt = sampleBelt();
  const initialReview = reviewRecipientAvailability(
    belt,
    syntheticFacts({ throwForServers: new Set(["cobalt-bridge"]) }),
  );
  const initialDetails = recipientToolOmissionDetails(initialReview);
  const rechecked = recheckRecipientToolOmissionDetails(
    initialDetails,
    belt,
    syntheticFacts(),
  );

  assert.deepEqual(rechecked.restoredTools, []);
  assert.deepEqual(rechecked.newlyOmittedTools, []);
  assert.match(
    rechecked.details.view.announcement ?? "",
    /Recheck found no changes to omitted tools/,
  );
});

test("control and bidi characters are stripped from rendered search queries", () => {
  const belt = sampleBelt();
  const review = reviewRecipientAvailability(belt, syntheticFacts());
  const details = recipientToolOmissionDetails(
    review,
    "read_\u202emetrics\u0007",
  );
  const text = viewText(details.view);
  assert.doesNotMatch(text, /[\u202e\u0007]/);
  assert.equal(details.query, "read_metrics");
  assert.equal(details.matches.length, 1);
});
