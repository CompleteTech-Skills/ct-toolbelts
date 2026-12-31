import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const COMMIT_PUBLIC = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_PRIVATE = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_RESTRICTED = "1111111111111111111111111111111111111111";

const fp = (hex) => `sha256:${hex.repeat(64)}`;

const PUBLIC_SKILL = {
  kind: "skill",
  name: "public-skill",
  repo: "github.com/example-org/public-skills",
  path: "skills/public-skill",
  commit: COMMIT_PUBLIC,
};

const PRIVATE_SKILL = {
  kind: "skill",
  name: "private-skill",
  repo: "github.com/example-org/private-skills",
  path: "skills/private-skill",
  commit: COMMIT_PRIVATE,
};

const RESTRICTED_SKILL = {
  kind: "skill",
  name: "still-private-skill",
  repo: "github.com/example-org/restricted-skills",
  path: "skills/still-private-skill",
  commit: COMMIT_RESTRICTED,
};

const PRESENT_SERVER = {
  kind: "tool",
  server: "present-srv",
  package: "npm:@example-org/present-tools@1.0.0",
  tools: [
    { name: "read_item", fingerprint: fp("1") },
    { name: "check_status", fingerprint: fp("2") },
    { name: "present_only", fingerprint: fp("3") },
  ],
};

const REFUSED_SERVER = {
  kind: "tool",
  server: "alpha-npm",
  package: "npm:@example-org/alpha-tools@1.2.3",
  tools: [
    { name: "read_item", fingerprint: fp("4") },
    { name: "check_status", fingerprint: fp("5") },
    { name: "alpha_only", fingerprint: fp("6") },
  ],
};

const UNANSWERED_SERVER = {
  kind: "tool",
  server: "beta-remote",
  url: "https://beta.example.test/mcp",
  tools: [
    { name: "read_item", fingerprint: fp("7") },
    { name: "check_status", fingerprint: fp("8") },
    { name: "beta_only", fingerprint: fp("9") },
  ],
};

const ADDRESSLESS_SERVER = {
  kind: "tool",
  server: "local-orphan",
  tools: [
    { name: "read_item", fingerprint: fp("a") },
    { name: "orphan_only", fingerprint: fp("b") },
  ],
};

function freezeBelt(belt) {
  return Object.freeze({
    ...belt,
    tasks: Object.freeze([...belt.tasks]),
    items: Object.freeze(
      belt.items.map((item) =>
        item.kind === "tool"
          ? Object.freeze({
              ...item,
              tools: Object.freeze(
                item.tools.map((tool) => Object.freeze({ ...tool })),
              ),
            })
          : Object.freeze({ ...item }),
      ),
    ),
  });
}

function makePreviewBelt({ includePresent = false } = {}) {
  const items = [
    PUBLIC_SKILL,
    PRIVATE_SKILL,
    RESTRICTED_SKILL,
    ...(includePresent ? [PRESENT_SERVER] : []),
    REFUSED_SERVER,
    UNANSWERED_SERVER,
    ADDRESSLESS_SERVER,
  ];
  return freezeBelt({
    format_version: 1,
    name: "refusal-recheck-preview",
    version: "1.0.0",
    description: "Synthetic preview for server refusal recipient recheck.",
    license: "CC-BY-4.0",
    tasks: ["review server refusal across availability recheck"],
    category: "testing-and-quality",
    items,
  });
}

function recipientForm(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function offerForm(plan, decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (Object.hasOwn(decisions, offer.server)) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  return values;
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

function toolFingerprintsByServer(belt) {
  return belt.items
    .filter((item) => item.kind === "tool")
    .map((item) => ({
      server: item.server,
      address: item.package ?? item.url ?? null,
      tools: item.tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
    }));
}

function initialFacts(known) {
  return {
    repoAccess: (repo) =>
      repo.endsWith("/public-skills") ? "readable" : "no-access",
    serverPresent: (server) => known.some((entry) => entry.server === server),
  };
}

function privateFolderRecoveredFacts(baseFacts) {
  return {
    repoAccess: (repo) =>
      repo.endsWith("/private-skills")
        ? "readable"
        : baseFacts.repoAccess(repo),
    serverPresent: baseFacts.serverPresent,
  };
}

test("refusal and unanswered server choices survive a second recipient check when an unrelated private folder becomes readable", () => {
  const belt = makePreviewBelt({ includePresent: true });
  const before = JSON.stringify(belt);
  const known = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
  ];

  // First recipient availability check: only public-skill and present-srv are available.
  const baseFacts = initialFacts(known);
  const shownReview = reviewRecipientAvailability(belt, baseFacts);
  assert.deepEqual(shownReview.availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(
    shownReview.availability.unavailable.map(({ label, reason }) => ({
      label,
      reason,
    })),
    [
      { label: "private-skill", reason: "repo-no-access" },
      { label: "still-private-skill", reason: "repo-no-access" },
      { label: "local-orphan", reason: "server-without-address" },
    ],
  );

  // Use the real offer form to decline alpha-npm and leave beta-remote unanswered.
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  assert.deepEqual(plan.present, ["present-srv"]);
  assert.deepEqual(
    plan.offers.map((offer) => ({ server: offer.server, kind: offer.kind })),
    [
      { server: "alpha-npm", kind: "runs-program" },
      { server: "beta-remote", kind: "contacts-address" },
    ],
  );
  assert.deepEqual(
    plan.blocked.map(({ server, reason }) => ({ server, reason })),
    [{ server: "local-orphan", reason: "no-address" }],
  );

  const values = offerForm(plan, { "alpha-npm": "refuse" });
  const choiceResult = readServerOfferChoices(values, plan);
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.proposedOnly, true);
  assert.equal(choiceResult.hasRefused, true);
  assert.equal(choiceResult.hasUnanswered, true);
  assert.deepEqual(
    choiceResult.choices.map(({ server, decision }) => ({ server, decision })),
    [
      { server: "alpha-npm", decision: "refuse" },
      { server: "beta-remote", decision: "unanswered" },
    ],
  );

  const detailsHtml = renderPage(
    serverOfferDetailsView(plan, { choices: choiceResult.choices }),
  );
  assert.match(detailsHtml, /@example-org\/alpha-tools/);
  assert.match(detailsHtml, /1\.2\.3/);
  assert.match(detailsHtml, /https:\/\/beta\.example\.test\/mcp/);

  const answers = new Map(
    choiceResult.choices.map((choice) => [choice.server, choice.decision]),
  );
  const initialDirect = buildServerRefusalRemainder({ belt, known, answers });
  assert.equal(initialDirect.proposedOnly, true);
  assert.deepEqual(initialDirect.needsSetup, []);
  assert.deepEqual(
    initialDirect.excluded.map(({ server, reason }) => ({ server, reason })),
    [
      { server: "alpha-npm", reason: "refused" },
      { server: "local-orphan", reason: "no-address" },
    ],
  );
  assert.deepEqual(
    initialDirect.pendingOffers.map(({ server, status }) => ({
      server,
      status,
    })),
    [{ server: "beta-remote", status: "unanswered" }],
  );

  // Refresh only repository access facts: private-skills becomes readable; server facts are unchanged.
  const refreshedFacts = privateFolderRecoveredFacts(baseFacts);
  const rechecked = recheckRecipientChoice(
    recipientForm(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    refreshedFacts,
  );
  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.notEqual(rechecked.review.reviewId, shownReview.reviewId);
  assert.deepEqual(
    rechecked.review.availability.unavailable.map(({ label, reason }) => ({
      label,
      reason,
    })),
    [
      { label: "still-private-skill", reason: "repo-no-access" },
      { label: "local-orphan", reason: "server-without-address" },
    ],
  );

  // Accept the refreshed availability review to get the candidate items before applying server choices.
  const accepted = recheckRecipientChoice(
    recipientForm(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    refreshedFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(
    accepted.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    [
      "skill:public-skill",
      "skill:private-skill",
      "tool:present-srv",
      "tool:alpha-npm",
      "tool:beta-remote",
    ],
  );

  // Reconstruct the proposed remainder from the reviewed choices against the refreshed candidate items.
  const candidateBelt = {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    description: belt.description,
    license: belt.license,
    tasks: belt.tasks,
    category: belt.category,
    items: accepted.items,
  };
  const refreshedPlan = planServerOffers(
    candidateBelt.items.filter((item) => item.kind === "tool"),
    known,
  );
  assert.deepEqual(
    refreshedPlan.offers.map((offer) => offer.server),
    ["alpha-npm", "beta-remote"],
  );
  const refreshedValues = offerForm(refreshedPlan, {
    "alpha-npm": "refuse",
  });
  const reconstructedPreview = serverOfferRemainderPreview({
    belt: candidateBelt,
    known,
    values: refreshedValues,
  });
  const reconstructedDirect = buildServerRefusalRemainder({
    belt: candidateBelt,
    known,
    answers,
  });

  assert.equal(reconstructedPreview.status, "proposed");
  assert.equal(reconstructedPreview.proposedOnly, true);
  assert.equal(reconstructedDirect.proposedOnly, true);
  assert.deepEqual(reconstructedPreview.needsSetup, []);
  assert.deepEqual(reconstructedDirect.needsSetup, []);
  assert.deepEqual(
    reconstructedPreview.remainder,
    reconstructedDirect.remainder,
  );
  assert.deepEqual(reconstructedPreview.excluded, reconstructedDirect.excluded);
  assert.deepEqual(
    reconstructedPreview.pending,
    reconstructedDirect.pendingOffers,
  );

  // Recovered private-skill returns; still-private-skill remains absent; refused and unanswered servers stay out.
  assert.deepEqual(reconstructedDirect.preservedSkills, [
    "public-skill",
    "private-skill",
  ]);
  assert.deepEqual(
    reconstructedPreview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:public-skill", "skill:private-skill", "tool:present-srv"],
  );
  assert.deepEqual(toolFingerprintsByServer(reconstructedPreview.remainder), [
    {
      server: "present-srv",
      address: PRESENT_SERVER.package,
      tools: PRESENT_SERVER.tools,
    },
  ]);
  assert.deepEqual(
    reconstructedPreview.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "alpha-npm",
        reason: "refused",
        tools: ["read_item", "check_status", "alpha_only"],
      },
    ],
  );
  assert.deepEqual(
    reconstructedPreview.pending.map(({ server, status, tools }) => ({
      server,
      status,
      tools,
    })),
    [
      {
        server: "beta-remote",
        status: "unanswered",
        tools: ["read_item", "check_status", "beta_only"],
      },
    ],
  );

  const html = renderPage(reconstructedPreview.view);
  const availableSection = sectionHtml(html, "Available tools");
  assert.match(availableSection, /present-srv/);
  assert.match(availableSection, /read_item/);
  assert.match(availableSection, /check_status/);
  assert.match(availableSection, /present_only/);
  assert.doesNotMatch(availableSection, /alpha-npm/);
  assert.doesNotMatch(availableSection, /beta-remote/);
  assert.doesNotMatch(availableSection, /local-orphan/);

  const excludedSection = sectionHtml(html, "Excluded tools");
  assert.match(excludedSection, /alpha-npm/);
  assert.match(excludedSection, /refused/);
  assert.match(excludedSection, /alpha_only/);
  assert.doesNotMatch(excludedSection, /present-srv/);
  assert.doesNotMatch(excludedSection, /beta-remote/);

  const pendingSection = sectionHtml(html, "Waiting for an answer");
  assert.match(pendingSection, /beta-remote/);
  assert.match(pendingSection, /beta_only/);
  assert.doesNotMatch(pendingSection, /present-srv/);
  assert.doesNotMatch(pendingSection, /alpha-npm/);

  assert.equal(JSON.stringify(belt), before);
});

test("recovered skills return with no tools when the preview has only missing addressed servers and an addressless server", () => {
  const belt = makePreviewBelt({ includePresent: false });
  const before = JSON.stringify(belt);
  const known = [];

  const baseFacts = initialFacts(known);
  const shownReview = reviewRecipientAvailability(belt, baseFacts);
  const refreshedFacts = privateFolderRecoveredFacts(baseFacts);
  const rechecked = recheckRecipientChoice(
    recipientForm(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    refreshedFacts,
  );
  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");

  const accepted = recheckRecipientChoice(
    recipientForm(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    refreshedFacts,
  );
  assert.equal(accepted.status, "continue");

  // Reconstruct from the full belt using the same reviewed choices:
  // skills come from accepted items while blocked addressless server stays visible as excluded.
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const values = offerForm(plan, { "alpha-npm": "refuse" });
  const choiceResult = readServerOfferChoices(values, plan);
  assert.equal(choiceResult.status, "proposed");
  const answers = new Map(
    choiceResult.choices.map((choice) => [choice.server, choice.decision]),
  );

  const candidateBelt = {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    items: accepted.items,
  };
  const reconstructed = buildServerRefusalRemainder({
    belt: candidateBelt,
    known,
    answers,
  });

  assert.equal(reconstructed.emptyRemainder, false);
  assert.deepEqual(reconstructed.preservedSkills, [
    "public-skill",
    "private-skill",
  ]);
  assert.deepEqual(reconstructed.presentServers, []);
  assert.deepEqual(reconstructed.needsSetup, []);
  assert.deepEqual(
    reconstructed.remainder.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["public-skill", "private-skill"],
  );
  assert.deepEqual(
    reconstructed.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "alpha-npm",
        reason: "refused",
        tools: ["read_item", "check_status", "alpha_only"],
      },
    ],
  );
  assert.deepEqual(
    reconstructed.pendingOffers.map(({ server, status, tools }) => ({
      server,
      status,
      tools,
    })),
    [
      {
        server: "beta-remote",
        status: "unanswered",
        tools: ["read_item", "check_status", "beta_only"],
      },
    ],
  );

  // Also confirm the full preview keeps all three servers separate with their shared tool names.
  const fullPreview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(fullPreview.status, "proposed");
  assert.deepEqual(fullPreview.available, []);
  assert.deepEqual(
    fullPreview.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "alpha-npm",
        reason: "refused",
        tools: ["read_item", "check_status", "alpha_only"],
      },
      {
        server: "local-orphan",
        reason: "no-address",
        tools: ["read_item", "orphan_only"],
      },
    ],
  );
  assert.deepEqual(
    fullPreview.pending.map(({ server, status, tools }) => ({
      server,
      status,
      tools,
    })),
    [
      {
        server: "beta-remote",
        status: "unanswered",
        tools: ["read_item", "check_status", "beta_only"],
      },
    ],
  );
  assert.equal(JSON.stringify(belt), before);
});

test("cancelling on the refreshed recipient review returns no items and skips further checks", () => {
  const belt = makePreviewBelt({ includePresent: true });
  const before = JSON.stringify(belt);
  const known = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
  ];

  const baseFacts = initialFacts(known);
  const shownReview = reviewRecipientAvailability(belt, baseFacts);
  const refreshedFacts = privateFolderRecoveredFacts(baseFacts);
  const rechecked = recheckRecipientChoice(
    recipientForm(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    refreshedFacts,
  );
  assert.equal(rechecked.status, "refreshed");

  let checkCalls = 0;
  const spyFacts = {
    repoAccess: () => {
      checkCalls += 1;
      return "readable";
    },
    serverPresent: () => {
      checkCalls += 1;
      return true;
    },
  };

  const cancelled = recheckRecipientChoice(
    recipientForm(rechecked.review.reviewId, "cancel"),
    rechecked.review,
    belt,
    spyFacts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.match(cancelled.message, /cancelled/i);
  assert.equal(checkCalls, 0);
  assert.equal(JSON.stringify(belt), before);
});

test("stale reviewId is rejected without rechecking and absent add choice stays in needs-setup", () => {
  const belt = makePreviewBelt({ includePresent: true });
  const known = [
    { server: PRESENT_SERVER.server, package: PRESENT_SERVER.package },
  ];

  const baseFacts = initialFacts(known);
  const shownReview = reviewRecipientAvailability(belt, baseFacts);
  const refreshedFacts = privateFolderRecoveredFacts(baseFacts);
  const rechecked = recheckRecipientChoice(
    recipientForm(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    refreshedFacts,
  );
  assert.equal(rechecked.status, "refreshed");

  let checkCalls = 0;
  const spyFacts = {
    repoAccess: () => {
      checkCalls += 1;
      return "readable";
    },
    serverPresent: () => {
      checkCalls += 1;
      return true;
    },
  };

  const stale = recheckRecipientChoice(
    recipientForm(shownReview.reviewId, "load-rest"),
    rechecked.review,
    belt,
    spyFacts,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.equal(checkCalls, 0);

  // Even if the user explicitly marks beta-remote as "add" while it is still absent,
  // it stays in needsSetup with installed: false and never joins the remainder.
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const values = offerForm(plan, {
    "alpha-npm": "refuse",
    "beta-remote": "add",
  });
  const preview = serverOfferRemainderPreview({ belt, known, values });
  assert.equal(preview.status, "proposed");
  assert.deepEqual(preview.pending, []);
  assert.deepEqual(
    preview.needsSetup.map(({ server, status, installed, tools }) => ({
      server,
      status,
      installed,
      tools,
    })),
    [
      {
        server: "beta-remote",
        status: "needs-setup",
        installed: false,
        tools: ["read_item", "check_status", "beta_only"],
      },
    ],
  );
  assert.deepEqual(
    preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    [
      "skill:public-skill",
      "skill:private-skill",
      "skill:still-private-skill",
      "tool:present-srv",
    ],
  );
});
