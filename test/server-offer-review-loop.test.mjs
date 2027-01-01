import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION,
  SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION,
  createServerOfferReviewLoop,
} from "../packages/picker/src/server-offer-review-loop.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const TWO_SERVER_BELT_YAML = `format_version: 1
name: multi-server-belt
version: 1.0.0
description: Belt with one skill, one already-present server, and two missing servers.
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
    server: remote-docs
    url: https://docs.example.test/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_1}
`;

const CHANGED_TWO_SERVER_BELT_YAML = `format_version: 1
name: multi-server-belt
version: 1.0.0
description: Updated belt with changed server version and HTTPS address.
items:
  - kind: skill
    name: check-links
    repo: github.com/example-org/sample-skills
    path: skills/check-links
    commit: ${COMMIT_B}
  - kind: tool
    server: existing-tools
    package: npm:@example-org/existing-tools@1.0.0
    tools:
      - name: read_status
        fingerprint: ${FP_1}
  - kind: tool
    server: local-scanner
    package: npm:@example-org/local-scanner@3.0.0
    tools:
      - name: scan_repo
        fingerprint: ${FP_2}
  - kind: tool
    server: remote-docs
    url: https://docs-v2.example.test/mcp
    tools:
      - name: fetch_page
        fingerprint: ${FP_3}
`;

const NO_MISSING_SERVER_BELT_YAML = `format_version: 1
name: already-ready-belt
version: 1.0.0
description: Belt whose only server is already configured.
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
`;

const SKILL_ONLY_BELT_YAML = `format_version: 1
name: skill-only-belt
version: 1.0.0
description: Belt containing one skill and no tool servers.
items:
  - kind: skill
    name: check-links
    repo: github.com/example-org/sample-skills
    path: skills/check-links
    commit: ${COMMIT_A}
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

test("keeps separate server offers visible for a reviewed belt with two servers", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
  });

  assert.equal(loop.getStage(), "server-offers");
  assert.equal(loop.getOutcome().status, "pending");
  assert.equal(loop.getSummary(), null);
  assert.ok(loop.getCurrentPreviewId());

  const html = await loop.page();
  assert.match(html, /already been reviewed/i);
  assert.match(html, /separate answer/i);

  // First server: exact package, version, inert command arguments, affected tools.
  assert.match(html, /Runs a program on this computer/);
  assert.ok(html.includes("local-scanner"));
  assert.ok(html.includes("@example-org/local-scanner"));
  assert.ok(html.includes("2.3.4"));
  assert.ok(html.includes("scan_repo"));
  assert.ok(html.includes("list_findings"));
  assert.ok(html.includes("<code>npx</code>"));

  // Second server: supplied HTTPS address (inert, not a clickable link), affected tools.
  assert.match(html, /Contacts an HTTPS address/);
  assert.ok(html.includes("remote-docs"));
  assert.ok(html.includes("https://docs.example.test/mcp"));
  assert.equal(html.includes('href="https://docs.example.test/mcp"'), false);
  assert.ok(html.includes("search_docs"));

  // Already-present server is listed separately.
  assert.match(html, /Already present/);
  assert.ok(html.includes("existing-tools"));

  // No pre-selected decisions, no password/key inputs, return to complete import & cancel present.
  assert.equal(html.includes(" checked"), false);
  assert.equal(html.includes('type="password"'), false);
  assert.ok(html.includes(`value="${SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION}"`));
  assert.ok(html.includes(`value="${IMPORT_REVIEW_CANCEL_ACTION}"`));
});

test("records refusal alongside an unanswered question and keeps them distinct", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  const summaries = [];
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onSummary(summary) {
      summaries.push(summary);
    },
  });
  const previewId = loop.getCurrentPreviewId();
  assert.ok(previewId);

  // Refuse offer 0 (local-scanner) and leave offer 1 (remote-docs) unanswered.
  const firstUpdate = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["refuse"],
  });

  const summary = loop.getSummary();
  assert.ok(summary);
  assertInertSummary(summary);
  assert.equal(summaries.length, 1);
  assert.equal(summary.hasRefused, true);
  assert.equal(summary.hasUnanswered, true);
  assert.equal(summary.beltName, "multi-server-belt");
  assert.equal(summary.beltVersion, "1.0.0");

  assert.deepEqual(
    summary.choices.map((c) => ({ server: c.server, decision: c.decision })),
    [
      { server: "local-scanner", decision: "refuse" },
      { server: "remote-docs", decision: "unanswered" },
    ],
  );

  // Refused server is excluded; unanswered server is pending (distinct from excluded).
  assert.deepEqual(
    summary.excluded.map((e) => ({
      server: e.server,
      reason: e.reason,
      tools: e.tools,
    })),
    [
      {
        server: "local-scanner",
        reason: "refused",
        tools: ["scan_repo", "list_findings"],
      },
    ],
  );
  assert.deepEqual(
    summary.pendingOffers.map((p) => ({
      server: p.server,
      status: p.status,
      tools: p.tools,
    })),
    [
      {
        server: "remote-docs",
        status: "unanswered",
        tools: ["search_docs"],
      },
    ],
  );
  assert.deepEqual(summary.needsSetup, []);

  // Unaffected remainder preserves the skill and already-present server.
  assert.deepEqual(summary.preservedSkills, ["check-links"]);
  assert.deepEqual(
    summary.presentServers.map((s) => s.server),
    ["existing-tools"],
  );
  assert.equal(summary.emptyRemainder, false);
  assert.equal(summary.remainder.items.length, 2);

  // Rendered update keeps both the separate question and the inert summary visible.
  assert.match(firstUpdate.main, /Excluded \(refused or blocked\)/i);
  assert.match(firstUpdate.main, /Waiting for an answer/i);
  assert.match(firstUpdate.main, /check-links/);
  assert.match(firstUpdate.main, /existing-tools/);
  assert.match(firstUpdate.main, /Nothing was installed/i);

  // User can subsequently propose adding the previously unanswered server.
  await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["refuse"],
    [serverOfferFieldName(1)]: ["add"],
  });

  const updated = loop.getSummary();
  assert.ok(updated);
  assertInertSummary(updated);
  assert.equal(updated.hasRefused, true);
  assert.equal(updated.hasUnanswered, false);
  assert.equal(updated.pendingOffers.length, 0);
  assert.deepEqual(
    updated.needsSetup.map((s) => ({
      server: s.server,
      status: s.status,
      installed: s.installed,
      tools: s.tools,
    })),
    [
      {
        server: "remote-docs",
        status: "needs-setup",
        installed: false,
        tools: ["search_docs"],
      },
    ],
  );
});

test("rejects invalid and stale choice submissions without side effects", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  const summaries = [];
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onSummary(summary) {
      summaries.push(summary);
    },
  });
  const previewId = loop.getCurrentPreviewId();
  assert.ok(previewId);

  // Invalid decision value.
  const badDecision = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["trust-forever"],
  });
  assert.match(badDecision.main, /not valid/i);
  assert.equal(loop.getSummary(), null);
  assert.equal(summaries.length, 0);

  // Wrong action name.
  const badAction = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: ["something-else"],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["add"],
  });
  assert.match(badAction.main, /not valid/i);
  assert.equal(loop.getSummary(), null);
  assert.equal(summaries.length, 0);

  // Duplicate values for one radio group.
  const dupField = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
    [serverOfferFieldName(0)]: ["add", "refuse"],
  });
  assert.match(dupField.main, /not valid/i);
  assert.equal(loop.getSummary(), null);
  assert.equal(summaries.length, 0);

  // Missing preview binding is rejected even when the offer fields are valid.
  const missingBinding = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["add"],
  });
  assert.match(missingBinding.main, /no longer matches/i);
  assert.equal(loop.getSummary(), null);
  assert.equal(summaries.length, 0);

  // Mismatched previewId binding.
  const staleBinding = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: ["0:wrong-id"],
    [serverOfferFieldName(0)]: ["add"],
  });
  assert.match(staleBinding.main, /no longer matches/i);
  assert.equal(loop.getSummary(), null);
  assert.equal(summaries.length, 0);
});

test("returns to the complete import and preserves choices when unchanged", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
  });

  const initialId = loop.getCurrentPreviewId();
  assert.ok(initialId);

  // Record one refusal first.
  await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [initialId],
    [serverOfferFieldName(0)]: ["refuse"],
  });
  assert.equal(loop.getSummary()?.hasRefused, true);

  // Return to the complete import before answering the second server.
  const importUpdate = await loop.actions[SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION](
    {
      action: [SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION],
    },
  );
  assert.equal(loop.getStage(), "import-review");
  assert.equal(importUpdate.title, "Import review");
  assert.ok(importUpdate.main.includes("multi-server-belt"));
  assert.ok(importUpdate.main.includes(COMMIT_A));
  assert.ok(importUpdate.main.includes(FP_2));
  assert.ok(importUpdate.main.includes("https://docs.example.test/mcp"));

  // Submitting server choices directly while on import-review is refused.
  const blockedSubmit = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [initialId],
    [serverOfferFieldName(1)]: ["add"],
  });
  assert.equal(loop.getStage(), "import-review");
  assert.match(blockedSubmit.main, /Return to the server questions/i);
  assert.equal(loop.getSummary()?.hasUnanswered, true);

  // Continue back to server offers with matching previewId.
  const backToOffers = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [initialId],
  });
  assert.equal(loop.getStage(), "server-offers");
  assert.match(
    backToOffers.main,
    /Review missing servers|already been reviewed/i,
  );
  assert.equal(loop.getSummary()?.hasRefused, true);
  assert.equal(loop.getSummary()?.hasUnanswered, true);
});

test("clears prior choices and rejects stale previewId when returning to a changed import", async () => {
  const previewV1 = await loadPreview(TWO_SERVER_BELT_YAML);
  const previewV2 = await loadPreview(CHANGED_TWO_SERVER_BELT_YAML);

  const loop = createServerOfferReviewLoop({
    initialPreview: previewV1,
    knownServers: KNOWN_SERVERS,
    async loadPreview(fixtureId) {
      if (fixtureId === "v2") return previewV2;
      throw new Error("unknown fixture");
    },
  });

  const idV1 = loop.getCurrentPreviewId();
  const revV1 = loop.getRevision();
  assert.ok(idV1);
  const renderedV1 = await loop.page();
  assert.ok(renderedV1.includes(`name="previewId" value="${idV1}"`));

  // Propose adding local-scanner@2.3.4 in v1.
  await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [idV1],
    [serverOfferFieldName(0)]: ["add"],
    [serverOfferFieldName(1)]: ["refuse"],
  });
  assert.ok(loop.getSummary());

  // Switch to a changed import that keeps the same belt name and version.
  const changedImportView = await loop.actions[
    SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION
  ]({
    action: [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION],
    fixtureId: ["v2"],
  });

  assert.equal(loop.getStage(), "import-review");
  assert.ok(loop.getRevision() > revV1);
  const idV2 = loop.getCurrentPreviewId();
  assert.ok(idV2);
  assert.notEqual(idV2, idV1);

  // Previous summary/choices are retired immediately.
  assert.equal(loop.getSummary(), null);
  assert.equal(loop.getOutcome().status, "pending");

  // Changed import details are shown first before answering new server questions.
  assert.ok(changedImportView.main.includes(COMMIT_B));
  assert.ok(changedImportView.main.includes("3.0.0"));
  assert.ok(
    changedImportView.main.includes("https://docs-v2.example.test/mcp"),
  );

  // Stale continue action with v1 previewId is refused.
  const staleContinue = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [idV1],
  });
  assert.equal(loop.getStage(), "import-review");
  assert.match(staleContinue.main, /does not match/i);

  // Continuing with v2 previewId shows the updated server offers with NO pre-selected choices.
  const v2Offers = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [idV2],
  });
  assert.equal(loop.getStage(), "server-offers");
  assert.ok(v2Offers.main.includes("3.0.0"));
  assert.ok(v2Offers.main.includes("https://docs-v2.example.test/mcp"));
  assert.ok(v2Offers.main.includes("fetch_page"));
  assert.equal(v2Offers.main.includes(" checked"), false);

  // The old rendered form binding is refused after the import switch.
  const staleChoice = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [idV1],
    [serverOfferFieldName(0)]: ["add"],
  });
  assert.match(staleChoice.main, /no longer matches/i);
  assert.equal(loop.getSummary(), null);
});

test("ignores a late loadPreview resolution after a newer load", async () => {
  const previewV1 = await loadPreview(TWO_SERVER_BELT_YAML);
  const previewV2 = await loadPreview(CHANGED_TWO_SERVER_BELT_YAML);
  const slow = deferred();

  const loop = createServerOfferReviewLoop({
    initialPreview: previewV1,
    knownServers: KNOWN_SERVERS,
    loadPreview(fixtureId) {
      if (fixtureId === "slow") return slow.promise;
      return previewV2;
    },
  });

  const slowPromise = loop.actions[SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION]({
    action: [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION],
    fixtureId: ["slow"],
  });
  await loop.actions[SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION]({
    action: [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION],
    fixtureId: ["fast"],
  });
  const fastId = loop.getCurrentPreviewId();

  slow.resolve(previewV1);
  await slowPromise;

  assert.equal(loop.getCurrentPreviewId(), fastId);
  assert.equal(loop.getStage(), "import-review");
});

test("cancellation clears state, fires onCancel once, and blocks all later actions", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  let cancelCount = 0;
  let summaryCount = 0;
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
    onSummary() {
      summaryCount += 1;
    },
    onCancel() {
      cancelCount += 1;
    },
  });

  const cancelUpdate = await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.equal(loop.getStage(), "cancelled");
  assert.equal(loop.getOutcome().status, "cancelled");
  assert.equal(loop.getSummary(), null);
  assert.equal(loop.getCurrentPreviewId(), null);
  assert.equal(cancelCount, 1);
  assert.match(cancelUpdate.main, /cancelled/i);

  // Repeat actions after cancellation have no effect.
  await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(0)]: ["add"],
  });
  await loop.actions[SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION]({
    action: [SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION],
  });
  await loop.actions[SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION]({
    action: [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION],
    fixtureId: ["v2"],
  });

  assert.equal(loop.getOutcome().status, "cancelled");
  assert.equal(loop.getSummary(), null);
  assert.equal(cancelCount, 1);
  assert.equal(summaryCount, 0);
});

test("handles a reviewed belt with no missing servers cleanly", async () => {
  const preview = await loadPreview(NO_MISSING_SERVER_BELT_YAML);
  const loop = createServerOfferReviewLoop({
    initialPreview: preview,
    knownServers: KNOWN_SERVERS,
  });

  assert.equal(loop.getStage(), "server-offers");
  const html = await loop.page();
  assert.match(html, /No missing servers to offer/i);
  assert.match(html, /Already present/);
  assert.ok(html.includes("existing-tools"));
  assert.ok(html.includes(`value="${SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION}"`));
});

test("continues a skill-only belt to an inert remainder summary", async () => {
  const preview = await loadPreview(SKILL_ONLY_BELT_YAML);
  const loop = createServerOfferReviewLoop({ initialPreview: preview });

  const html = await loop.page();
  assert.match(html, /No missing servers to offer/i);
  assert.match(html, /Continue with remainder/);
  assert.equal(loop.getOutcome().status, "pending");

  const previewId = loop.getCurrentPreviewId();
  assert.ok(previewId);
  const update = await loop.actions[SERVER_OFFER_REVIEW_ACTION]({
    action: [SERVER_OFFER_REVIEW_ACTION],
    previewId: [previewId],
  });

  const summary = loop.getSummary();
  assert.ok(summary);
  assertInertSummary(summary);
  assert.equal(summary.choices.length, 0);
  assert.equal(summary.hasUnanswered, false);
  assert.equal(summary.hasRefused, false);
  assert.deepEqual(summary.preservedSkills, ["check-links"]);
  assert.equal(summary.remainder.items.length, 1);
  assert.match(update.main, /check-links/);
  assert.match(update.main, /Proposed choices recorded for review only/);
});

test("supports starting without an initial preview and loading one via action", async () => {
  const preview = await loadPreview(TWO_SERVER_BELT_YAML);
  const loop = createServerOfferReviewLoop({
    knownServers: KNOWN_SERVERS,
    async loadPreview() {
      return preview;
    },
  });

  assert.equal(loop.getStage(), "no-import");
  const initialHtml = await loop.page();
  assert.match(initialHtml, /No reviewed import is loaded/i);

  const loaded = await loop.actions[SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION]({
    action: [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION],
    fixtureId: ["belt-a"],
  });
  assert.equal(loop.getStage(), "import-review");
  assert.ok(loaded.main.includes("multi-server-belt"));

  const id = loop.getCurrentPreviewId();
  assert.ok(id);
  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [id],
  });
  assert.equal(loop.getStage(), "server-offers");
});
