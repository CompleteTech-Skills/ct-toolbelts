import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION,
  createServerOfferReviewLoop,
} from "../packages/picker/src/server-offer-review-loop.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

const MIXED_BELT_YAML = `format_version: 1
name: mixed-server-offer-belt
version: 1.0.0
description: Belt with one skill, one known server, and two missing servers with distinct exact packages.
items:
  - kind: skill
    name: check-links
    repo: github.com/example-org/sample-skills
    path: skills/check-links
    commit: ${COMMIT_A}
  - kind: tool
    server: existing-tools
    package: npm:@example-org/existing-tools@1.0.0
    tools:
      - name: read_status
        fingerprint: ${FP_1}
  - kind: tool
    server: local-scanner
    package: npm:@example-org/local-scanner@2.3.4
    tools:
      - name: scan_repo
        fingerprint: ${FP_2}
      - name: list_findings
        fingerprint: ${FP_3}
  - kind: tool
    server: container-checker
    package: oci:registry.example/team/checker@1.5.0
    tools:
      - name: verify_bundle
        fingerprint: ${FP_4}
`;

const ALL_MISSING_BELT_YAML = `format_version: 1
name: all-missing-servers-belt
version: 1.0.0
description: Belt made entirely of two missing tool servers with distinct exact packages.
items:
  - kind: tool
    server: local-scanner
    package: npm:@example-org/local-scanner@2.3.4
    tools:
      - name: scan_repo
        fingerprint: ${FP_2}
      - name: list_findings
        fingerprint: ${FP_3}
  - kind: tool
    server: container-checker
    package: oci:registry.example/team/checker@1.5.0
    tools:
      - name: verify_bundle
        fingerprint: ${FP_4}
`;

const KNOWN_SERVERS = [
  {
    server: "existing-tools",
    package: "npm:@example-org/existing-tools@1.0.0",
  },
];

async function loadPreview(yamlText) {
  const bytes = new TextEncoder().encode(yamlText);
  const result = await previewImport(
    { kind: "file", path: "/fixture/belt.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("network fetch must not be called");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function assertPackageDetailsVisibleBeforeAnswer(html) {
  assert.match(html, /Runs a program on this computer/);
  assert.ok(html.includes("local-scanner"));
  assert.ok(html.includes("@example-org/local-scanner"));
  assert.ok(html.includes("2.3.4"));
  assert.ok(html.includes("<code>npx</code>"));
  assert.ok(html.includes("<code>--yes</code>"));
  assert.ok(html.includes("<code>@example-org/local-scanner@2.3.4</code>"));
  assert.ok(html.includes("scan_repo"));
  assert.ok(html.includes("list_findings"));

  assert.ok(html.includes("container-checker"));
  assert.ok(html.includes("registry.example/team/checker"));
  assert.ok(html.includes("1.5.0"));
  assert.ok(html.includes("<code>docker</code>"));
  assert.ok(html.includes("<code>registry.example/team/checker:1.5.0</code>"));
  assert.ok(html.includes("verify_bundle"));

  // Neither offer may be pre-selected or collect credentials.
  assert.equal(html.includes(" checked"), false);
  assert.equal(html.includes('type="password"'), false);
  assert.match(html, /proposed choice only/i);
}

function assertInertSummary(summary) {
  assert.equal(summary.status, "proposed");
  assert.equal(summary.proposedOnly, true);
  assert.equal(summary.installed, false);
  assert.equal(summary.contacted, false);
  assert.equal(summary.executed, false);
  assert.equal(summary.agentSettingsChanged, false);
  assert.equal(summary.keysCollected, false);
  assert.equal(summary.permissionsGranted, false);
}

test("declining all proposed additions keeps unaffected entries and preserves full preview on return", async () => {
  const preview = await loadPreview(MIXED_BELT_YAML);
  const originalItemCount = preview.belt.items.length;
  const toolItems = preview.belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, KNOWN_SERVERS);

  assert.deepEqual(plan.present, ["existing-tools"]);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(
    plan.offers.map((offer) => offer.server),
    ["local-scanner", "container-checker"],
  );

  // Compose details view before any answer is given.
  const initialDetailsHtml = renderPage(serverOfferDetailsView(plan));
  assertPackageDetailsVisibleBeforeAnswer(initialDetailsHtml);
  assert.ok(initialDetailsHtml.includes("existing-tools"));
  assert.ok(initialDetailsHtml.includes("Already present"));

  // Decline every proposed addition through the choice reader.
  const choiceResult = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(choiceResult.status, "proposed");
  assert.equal(choiceResult.proposedOnly, true);
  assert.equal(choiceResult.hasRefused, true);
  assert.equal(choiceResult.hasUnanswered, false);
  assert.deepEqual(
    choiceResult.choices.map((entry) => [entry.server, entry.decision]),
    [
      ["local-scanner", "refuse"],
      ["container-checker", "refuse"],
    ],
  );

  // Updated details view retains exact package details and marks both as Do not add.
  const afterRefusalHtml = renderPage(choiceResult.view);
  assert.ok(afterRefusalHtml.includes("@example-org/local-scanner"));
  assert.ok(afterRefusalHtml.includes("2.3.4"));
  assert.ok(afterRefusalHtml.includes("registry.example/team/checker"));
  assert.ok(afterRefusalHtml.includes("1.5.0"));
  assert.match(afterRefusalHtml, /Current proposed choice: Do not add/);

  // Compose refusal remainder from the read choices.
  const answers = new Map(
    choiceResult.choices.map((entry) => [entry.server, entry.decision]),
  );
  const remainderResult = buildServerRefusalRemainder({
    belt: preview.belt,
    known: KNOWN_SERVERS,
    answers,
  });

  assert.equal(remainderResult.proposedOnly, true);
  assert.equal(remainderResult.emptyRemainder, false);
  assert.deepEqual(remainderResult.preservedSkills, ["check-links"]);
  assert.deepEqual(remainderResult.presentServers, [
    { itemIndex: 1, server: "existing-tools", tools: ["read_status"] },
  ]);
  assert.deepEqual(
    remainderResult.remainder.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["check-links", "existing-tools"],
  );
  assert.deepEqual(
    remainderResult.excluded.map((entry) => ({
      server: entry.server,
      reason: entry.reason,
      tools: entry.tools,
    })),
    [
      {
        server: "local-scanner",
        reason: "refused",
        tools: ["scan_repo", "list_findings"],
      },
      {
        server: "container-checker",
        reason: "refused",
        tools: ["verify_bundle"],
      },
    ],
  );
  assert.deepEqual(remainderResult.pendingOffers, []);
  assert.deepEqual(remainderResult.needsSetup, []);

  // Exercise the same flow through the review loop and return to the original preview.
  let cancelledCount = 0;
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onCancel() {
      cancelledCount += 1;
    },
  });

  // Package details are visible before answering in the loop as well.
  const initialLoopHtml = await loop.page();
  assertPackageDetailsVisibleBeforeAnswer(initialLoopHtml);
  assert.equal(loop.getOutcome().status, "pending");

  const previewId = loop.getCurrentPreviewId();
  assert.ok(previewId);

  const declinedUpdate = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["refuse"],
    [serverOfferFieldName(1)]: ["refuse"],
  });
  const summary = loop.getSummary();
  assert.ok(summary);
  assertInertSummary(summary);
  assert.equal(summary.emptyRemainder, false);
  assert.deepEqual(summary.preservedSkills, ["check-links"]);
  assert.deepEqual(
    summary.presentServers.map((entry) => entry.server),
    ["existing-tools"],
  );
  assert.equal(summary.excluded.length, 2);
  assert.equal(cancelledCount, 0);
  assert.ok(
    declinedUpdate.main.includes(
      "Unaffected items remain available in the remainder.",
    ),
  );

  // Return to the original import preview and verify every tool is still described.
  const returnedPreview = await loop.actions[
    SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION
  ]({});
  assert.equal(loop.getStage(), "import-review");
  assert.ok(returnedPreview.main.includes("check-links"));
  assert.ok(returnedPreview.main.includes("existing-tools"));
  assert.ok(returnedPreview.main.includes("read_status"));
  assert.ok(returnedPreview.main.includes("local-scanner"));
  assert.ok(returnedPreview.main.includes("scan_repo"));
  assert.ok(returnedPreview.main.includes("list_findings"));
  assert.ok(returnedPreview.main.includes("container-checker"));
  assert.ok(returnedPreview.main.includes("verify_bundle"));
  assert.ok(
    returnedPreview.main.includes("npm:@example-org/local-scanner@2.3.4"),
  );
  assert.ok(
    returnedPreview.main.includes("oci:registry.example/team/checker@1.5.0"),
  );

  // Review the server offers again from the returned preview.
  const reviewedAgain = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [previewId],
  });
  assert.equal(loop.getStage(), "server-offers");
  assert.ok(reviewedAgain.main.includes("@example-org/local-scanner"));
  assert.ok(reviewedAgain.main.includes("2.3.4"));
  assert.ok(reviewedAgain.main.includes("registry.example/team/checker"));
  assert.ok(reviewedAgain.main.includes("1.5.0"));
  assert.ok(reviewedAgain.main.includes("scan_repo"));
  assert.ok(reviewedAgain.main.includes("list_findings"));
  assert.ok(reviewedAgain.main.includes("verify_bundle"));
  assert.match(reviewedAgain.main, /Current proposed choice: Do not add/);
  assert.equal(preview.belt.items.length, originalItemCount);
  assert.equal(cancelledCount, 0);
});

test("all-missing belt yields a distinguishable empty remainder versus cancellation", async () => {
  const preview = await loadPreview(ALL_MISSING_BELT_YAML);
  const toolItems = preview.belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, KNOWN_SERVERS);

  assert.deepEqual(plan.present, []);
  assert.deepEqual(plan.blocked, []);
  assert.equal(plan.offers.length, 2);

  // Package details are visible before any answer.
  assertPackageDetailsVisibleBeforeAnswer(
    renderPage(serverOfferDetailsView(plan)),
  );

  const choiceResult = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(choiceResult.status, "proposed");

  const remainderResult = buildServerRefusalRemainder({
    belt: preview.belt,
    known: KNOWN_SERVERS,
    answers: Object.fromEntries(
      choiceResult.choices.map((entry) => [entry.server, entry.decision]),
    ),
  });
  assert.equal(remainderResult.emptyRemainder, true);
  assert.deepEqual(remainderResult.remainder.items, []);
  assert.deepEqual(remainderResult.preservedSkills, []);
  assert.deepEqual(remainderResult.presentServers, []);
  assert.deepEqual(
    remainderResult.excluded.map((entry) => entry.reason),
    ["refused", "refused"],
  );

  // Loop 1: decline all missing servers -> proposed summary with empty remainder.
  let emptyLoopCancelled = 0;
  const emptyLoop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onCancel() {
      emptyLoopCancelled += 1;
    },
  });
  assertPackageDetailsVisibleBeforeAnswer(await emptyLoop.page());

  const emptyUpdate = await emptyLoop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [emptyLoop.getCurrentPreviewId()],
    [serverOfferFieldName(0)]: ["refuse"],
    [serverOfferFieldName(1)]: ["refuse"],
  });
  const emptyOutcome = emptyLoop.getOutcome();
  assert.equal(emptyOutcome.status, "proposed");
  assertInertSummary(emptyOutcome);
  assert.equal(emptyOutcome.emptyRemainder, true);
  assert.equal(emptyOutcome.remainder.items.length, 0);
  assert.equal(emptyOutcome.excluded.length, 2);
  assert.equal(emptyLoopCancelled, 0);
  assert.match(emptyUpdate.main, /No belt items remain unaffected/);
  assert.equal(emptyUpdate.main.includes("Import cancelled"), false);

  // Loop 2: cancel before answering -> cancelled outcome with no remainder summary.
  let cancelLoopCalled = 0;
  const cancelLoop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onCancel() {
      cancelLoopCalled += 1;
    },
  });
  const cancelUpdate = await cancelLoop.actions[IMPORT_REVIEW_CANCEL_ACTION](
    {},
  );
  const cancelledOutcome = cancelLoop.getOutcome();
  assert.equal(cancelledOutcome.status, "cancelled");
  assert.equal(cancelLoop.getStage(), "cancelled");
  assert.equal(cancelLoop.getSummary(), null);
  assert.equal(cancelLoopCalled, 1);
  assert.match(cancelUpdate.main, /Import cancelled/);
  assert.equal(
    cancelUpdate.main.includes("No belt items remain unaffected"),
    false,
  );

  // Empty remainder and cancelled results stay unambiguously distinguishable.
  assert.notEqual(emptyOutcome.status, cancelledOutcome.status);
  assert.equal("emptyRemainder" in cancelledOutcome, false);
  assert.equal("remainder" in cancelledOutcome, false);
});
