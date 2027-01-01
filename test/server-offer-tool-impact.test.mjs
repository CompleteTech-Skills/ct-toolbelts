import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_OFFER_RETURN_ACTION,
  readServerOfferReturn,
  summarizeServerOfferToolImpact,
} from "../packages/picker/src/server-offer-tool-impact.ts";

function toActionValues(hiddenFields) {
  const values = { action: [SERVER_OFFER_RETURN_ACTION] };
  for (const [key, value] of Object.entries(hiddenFields)) {
    values[key] = [value];
  }
  return values;
}

test("separates unanswered, declined, proposed additions, and missing-address servers", () => {
  const plan = planServerOffers(
    [
      {
        server: "alpha-tools",
        package: "npm:@example-org/alpha@1.2.3",
        tools: [{ name: "search" }, { name: "read_item" }],
      },
      {
        server: "beta-tools",
        url: "https://beta.example.test/mcp",
        tools: [{ name: "search" }],
      },
      {
        server: "gamma-tools",
        package: "oci:registry.example/team/gamma@3.4.5",
        tools: [{ name: "check_status" }],
      },
      {
        server: "no-addr-server",
        tools: [{ name: "orphan_tool" }],
      },
      {
        server: "existing-server",
        package: "npm:@example-org/other@2.0.0",
        tools: [{ name: "conflict_tool" }],
      },
    ],
    [{ server: "existing-server", package: "npm:@example-org/one@1.0.0" }],
  );

  const choicesResult = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(choicesResult.status, "proposed");

  const summary = summarizeServerOfferToolImpact(plan, choicesResult.choices);
  assert.equal(summary.proposedOnly, true);
  assert.equal(summary.hasPendingDecisions, true);
  assert.equal(summary.staleChoiceCount, 0);

  assert.deepEqual(
    summary.proposedAdditions.map((group) => group.server),
    ["alpha-tools"],
  );
  assert.deepEqual(
    summary.declined.map((group) => group.server),
    ["beta-tools"],
  );
  assert.deepEqual(
    summary.unanswered.map((group) => group.server),
    ["gamma-tools"],
  );
  assert.deepEqual(summary.missingAddress, [
    { server: "no-addr-server", reason: "no-address" },
  ]);
  assert.deepEqual(summary.otherBlocked, [
    { server: "existing-server", reason: "name-in-use" },
  ]);

  assert.deepEqual(
    summary.toolsNeedingDecision.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
      source: entry.source.display,
    })),
    [
      {
        server: "gamma-tools",
        tool: "check_status",
        source: "registry.example/team/gamma@3.4.5",
      },
    ],
  );

  const html = renderPage(summary.view);
  const update = renderUpdate(summary.view);

  const waitingIdx = html.indexOf("Tools waiting for a setup decision");
  const declinedIdx = html.indexOf("Proposed declines");
  const addIdx = html.indexOf("Proposed additions (not installed or approved)");
  const noAddrIdx = html.indexOf("Servers without an address");
  const otherBlockedIdx = html.indexOf("Other blocked servers");

  assert.ok(waitingIdx >= 0);
  assert.ok(declinedIdx > waitingIdx);
  assert.ok(addIdx > declinedIdx);
  assert.ok(noAddrIdx > addIdx);
  assert.ok(otherBlockedIdx > noAddrIdx);

  const waitingSection = html.slice(waitingIdx, declinedIdx);
  const declinedSection = html.slice(declinedIdx, addIdx);
  const addSection = html.slice(addIdx, noAddrIdx);
  const noAddrSection = html.slice(noAddrIdx, otherBlockedIdx);

  assert.ok(waitingSection.includes("gamma-tools"));
  assert.ok(waitingSection.includes("check_status"));
  assert.ok(waitingSection.includes("registry.example/team/gamma"));
  assert.ok(waitingSection.includes("3.4.5"));

  assert.ok(declinedSection.includes("beta-tools"));
  assert.ok(declinedSection.includes("search"));
  assert.ok(declinedSection.includes("https://beta.example.test/mcp"));

  assert.ok(addSection.includes("alpha-tools"));
  assert.ok(addSection.includes("@example-org/alpha"));
  assert.ok(addSection.includes("1.2.3"));
  assert.match(
    addSection,
    /Nothing has been installed, contacted, or approved/i,
  );

  assert.ok(noAddrSection.includes("no-addr-server"));
  assert.match(noAddrSection, /lack a package or HTTPS address/i);

  // Never presents a proposal as installation or approval, and keeps URLs inert.
  assert.match(html, /proposed server choices only/i);
  assert.match(html, /no credentials/i);
  assert.match(html, /no agent settings/i);
  assert.equal(html.includes('href="https://beta.example.test/mcp"'), false);
  assert.equal(html.includes('type="password"'), false);
  assert.match(
    update.announcement ?? "",
    /1 unanswered \(1 tool waiting\); 1 declined; 1 proposed additions \(not installed or approved\); 1 without an address/,
  );
});

test("keeps duplicate tool labels tied to distinct servers and package version or HTTPS address", () => {
  const plan = planServerOffers(
    [
      {
        server: "docs-local",
        package: "npm:@example-org/docs@1.0.0",
        tools: [{ name: "search" }, { name: "search" }],
      },
      {
        server: "docs-remote",
        url: "https://docs.example.test/v2/mcp",
        tools: [{ name: "search" }],
      },
      {
        server: "docs-local",
        package: "npm:@example-org/docs@2.1.0",
        tools: [{ name: "search" }],
      },
    ],
    [],
  );

  const summary = summarizeServerOfferToolImpact(plan);

  assert.equal(summary.toolsNeedingDecision.length, 4);
  assert.deepEqual(
    summary.toolsNeedingDecision.map((entry) => ({
      offerIndex: entry.offerIndex,
      server: entry.server,
      tool: entry.tool,
      sourceKind: entry.source.kind,
      display: entry.source.display,
    })),
    [
      {
        offerIndex: 0,
        server: "docs-local",
        tool: "search",
        sourceKind: "package",
        display: "@example-org/docs@1.0.0",
      },
      {
        offerIndex: 0,
        server: "docs-local",
        tool: "search",
        sourceKind: "package",
        display: "@example-org/docs@1.0.0",
      },
      {
        offerIndex: 1,
        server: "docs-remote",
        tool: "search",
        sourceKind: "url",
        display: "https://docs.example.test/v2/mcp",
      },
      {
        offerIndex: 2,
        server: "docs-local",
        tool: "search",
        sourceKind: "package",
        display: "@example-org/docs@2.1.0",
      },
    ],
  );

  const html = renderPage(summary.view);
  assert.ok(html.includes("@example-org/docs"));
  assert.ok(html.includes("1.0.0"));
  assert.ok(html.includes("2.1.0"));
  assert.ok(html.includes("https://docs.example.test/v2/mcp"));
  assert.equal(html.includes('href="https://docs.example.test/v2/mcp"'), false);
  assert.ok(html.includes("offer 1"));
  assert.ok(html.includes("offer 2"));
  assert.ok(html.includes("offer 3"));
});

test("supports a corrected answer and returns to the relevant offer with other choices intact", () => {
  const plan = planServerOffers(
    [
      {
        server: "one",
        package: "npm:@example-org/one@1.0.0",
        tools: [{ name: "shared" }],
      },
      {
        server: "two",
        url: "https://two.example.test/mcp",
        tools: [{ name: "shared" }],
      },
      {
        server: "three",
        package: "npm:@example-org/three@3.0.0",
        tools: [{ name: "lint" }],
      },
    ],
    [],
  );

  const initial = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    plan,
  );
  assert.equal(initial.status, "proposed");

  const firstSummary = summarizeServerOfferToolImpact(plan, initial.choices);
  const targetGroup = firstSummary.declined[0];
  assert.equal(targetGroup.server, "two");
  assert.equal(targetGroup.returnHiddenFields.offerIndex, "1");
  assert.equal(typeof targetGroup.returnHiddenFields.planIdentity, "string");
  assert.equal(targetGroup.returnHiddenFields[serverOfferFieldName(0)], "add");
  assert.equal(
    targetGroup.returnHiddenFields[serverOfferFieldName(1)],
    "refuse",
  );

  // Follow the return path back to offer 2 ("two").
  const returned = readServerOfferReturn(
    toActionValues(targetGroup.returnHiddenFields),
    plan,
  );
  assert.equal(returned.status, "ok");
  assert.equal(returned.proposedOnly, true);
  assert.equal(returned.targetIndex, 1);
  assert.equal(returned.targetFieldName, serverOfferFieldName(1));
  assert.equal(returned.targetServer, "two");
  assert.deepEqual(
    returned.choices.map((entry) => entry.decision),
    ["add", "refuse", "unanswered"],
  );

  // Correct only offer 2 from "refuse" to "add"; offer 1 and offer 3 stay intact.
  const corrected = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["add"],
    },
    plan,
  );
  assert.equal(corrected.status, "proposed");

  const afterSummary = summarizeServerOfferToolImpact(plan, corrected.choices);
  assert.equal(afterSummary.declined.length, 0);
  assert.deepEqual(
    afterSummary.proposedAdditions.map((group) => group.server),
    ["one", "two"],
  );
  assert.deepEqual(
    afterSummary.unanswered.map((group) => group.server),
    ["three"],
  );
  assert.deepEqual(
    afterSummary.toolsNeedingDecision.map((entry) => entry.tool),
    ["lint"],
  );
});

test("resets stale or conflicting choices when the ServerPlan changes", () => {
  const oldPlan = planServerOffers(
    [
      {
        server: "first",
        package: "npm:@example-org/first@1.0.0",
        tools: [{ name: "run" }],
      },
      {
        server: "second",
        url: "https://second.example.test/mcp",
        tools: [{ name: "fetch" }],
      },
    ],
    [],
  );

  const oldChoices = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
      [serverOfferFieldName(1)]: ["refuse"],
    },
    oldPlan,
  ).choices;

  // Plan reordered and server kind changed for "second".
  const newPlan = planServerOffers(
    [
      {
        server: "second",
        package: "npm:@example-org/second@2.0.0",
        tools: [{ name: "fetch" }],
      },
      {
        server: "first",
        package: "npm:@example-org/first@1.0.0",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );

  const summary = summarizeServerOfferToolImpact(newPlan, oldChoices);
  assert.equal(summary.staleChoiceCount, 2);
  assert.equal(summary.proposedAdditions.length, 0);
  assert.equal(summary.declined.length, 0);
  assert.equal(summary.unanswered.length, 2);
  assert.equal(summary.hasPendingDecisions, true);

  const html = renderPage(summary.view);
  assert.match(html, /2 prior choices did not match the current plan/i);

  // Duplicate conflicting choices for the same offer also fall back to unanswered.
  const duplicateSummary = summarizeServerOfferToolImpact(newPlan, [
    { index: 0, server: "second", kind: "runs-program", decision: "add" },
    { index: 0, server: "second", kind: "runs-program", decision: "refuse" },
  ]);
  assert.equal(duplicateSummary.staleChoiceCount, 2);
  assert.equal(duplicateSummary.proposedAdditions.length, 0);
  assert.equal(duplicateSummary.unanswered[0].server, "second");
});

test("rejects invalid return requests and never treats invalid values as add", () => {
  const plan = planServerOffers(
    [
      {
        server: "one",
        package: "npm:@example-org/one@1.0.0",
        tools: [{ name: "a" }],
      },
      {
        server: "two",
        url: "https://two.example.test/mcp",
        tools: [{ name: "b" }],
      },
    ],
    [],
  );

  const nonObject = readServerOfferReturn(null, plan);
  assert.equal(nonObject.status, "invalid");
  assert.equal(nonObject.proposedOnly, true);

  const badAction = readServerOfferReturn(
    {
      action: ["other"],
      offerIndex: ["0"],
      [serverOfferFieldName(0)]: ["add"],
    },
    plan,
  );
  assert.equal(badAction.status, "invalid");
  assert.deepEqual(badAction.invalidFields, ["action"]);
  assert.deepEqual(
    badAction.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );

  const badIndex = readServerOfferReturn(
    {
      action: [SERVER_OFFER_RETURN_ACTION],
      planIdentity: [
        summarizeServerOfferToolImpact(plan).unanswered[0].returnHiddenFields
          .planIdentity,
      ],
      offerIndex: ["5"],
      [serverOfferFieldName(0)]: ["add"],
    },
    plan,
  );
  assert.equal(badIndex.status, "invalid");
  assert.deepEqual(badIndex.invalidFields, ["offerIndex"]);

  const badChoice = readServerOfferReturn(
    {
      action: [SERVER_OFFER_RETURN_ACTION],
      planIdentity: [
        summarizeServerOfferToolImpact(plan).unanswered[0].returnHiddenFields
          .planIdentity,
      ],
      offerIndex: ["0"],
      [serverOfferFieldName(0)]: ["maybe"],
      [serverOfferFieldName(1)]: ["add", "refuse"],
    },
    plan,
  );
  assert.equal(badChoice.status, "invalid");
  assert.deepEqual(badChoice.invalidFields, [
    serverOfferFieldName(0),
    serverOfferFieldName(1),
  ]);
  assert.deepEqual(
    badChoice.choices.map((entry) => entry.decision),
    ["unanswered", "unanswered"],
  );
});

test("resets choices when only a package version or HTTPS address changes", () => {
  const packagePlan = planServerOffers(
    [
      {
        server: "same",
        package: "npm:@example/first@1.0.0",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );
  const packageChoice = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["add"],
    },
    packagePlan,
  ).choices;
  assert.equal(
    packageChoice[0].source,
    '["package","@example/first","1.0.0",["npx","--yes","@example/first@1.0.0"],["run"]]',
  );
  const changedPackagePlan = planServerOffers(
    [
      {
        server: "same",
        package: "npm:@example/first@2.0.0",
        tools: [{ name: "run" }],
      },
    ],
    [],
  );
  const changedPackage = summarizeServerOfferToolImpact(
    changedPackagePlan,
    packageChoice,
  );
  assert.equal(changedPackage.staleChoiceCount, 1);
  assert.deepEqual(
    changedPackage.choices.map((choice) => choice.decision),
    ["unanswered"],
  );

  const urlPlan = planServerOffers(
    [
      {
        server: "same-url",
        url: "https://one.example.test/mcp",
        tools: [{ name: "fetch" }],
      },
    ],
    [],
  );
  const urlChoice = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
    },
    urlPlan,
  ).choices;
  assert.equal(
    urlChoice[0].source,
    '["url","https://one.example.test/mcp",["fetch"]]',
  );
  const changedUrlPlan = planServerOffers(
    [
      {
        server: "same-url",
        url: "https://two.example.test/mcp",
        tools: [{ name: "fetch" }],
      },
    ],
    [],
  );
  const changedUrl = summarizeServerOfferToolImpact(changedUrlPlan, urlChoice);
  assert.equal(changedUrl.staleChoiceCount, 1);
  assert.deepEqual(
    changedUrl.choices.map((choice) => choice.decision),
    ["unanswered"],
  );
});

test("resets choices and rejects return forms when a runner or tool list changes", () => {
  const plan = (command, tools) => ({
    present: [],
    offers: [
      {
        server: "same",
        tools,
        kind: "runs-program",
        package: "tool",
        version: "1.0.0",
        command,
      },
    ],
    blocked: [],
  });
  const original = plan(["npx", "--yes", "tool@1.0.0"], ["run"]);
  const originalSummary = summarizeServerOfferToolImpact(original);
  const chosen = {
    ...originalSummary.choices[0],
    decision: "add",
  };
  const returnFields = originalSummary.unanswered[0].returnHiddenFields;

  const changedRunner = plan(["docker", "run", "tool:1.0.0"], ["run"]);
  const runnerSummary = summarizeServerOfferToolImpact(changedRunner, [chosen]);
  assert.equal(runnerSummary.staleChoiceCount, 1);
  assert.deepEqual(
    runnerSummary.choices.map((choice) => choice.decision),
    ["unanswered"],
  );
  const staleReturn = readServerOfferReturn(
    toActionValues(returnFields),
    changedRunner,
  );
  assert.equal(staleReturn.status, "invalid");
  assert.deepEqual(staleReturn.invalidFields, ["planIdentity"]);
  assert.deepEqual(
    staleReturn.choices.map((choice) => choice.decision),
    ["unanswered"],
  );

  const changedTools = plan(
    ["npx", "--yes", "tool@1.0.0"],
    ["delete_all", "run"],
  );
  const toolsSummary = summarizeServerOfferToolImpact(changedTools, [chosen]);
  assert.equal(toolsSummary.staleChoiceCount, 1);
  assert.deepEqual(
    toolsSummary.choices.map((choice) => choice.decision),
    ["unanswered"],
  );
  assert.deepEqual(
    toolsSummary.toolsNeedingDecision.map((entry) => entry.tool),
    ["delete_all", "run"],
  );
});

test("rejects return fields after offers with duplicate names are reordered", () => {
  const original = planServerOffers(
    [
      {
        server: "duplicate",
        package: "npm:@example/one@1.0.0",
        tools: [{ name: "one" }],
      },
      {
        server: "duplicate",
        package: "npm:@example/two@2.0.0",
        tools: [{ name: "two" }],
      },
    ],
    [],
  );
  const summary = summarizeServerOfferToolImpact(original, [
    {
      index: 0,
      server: "duplicate",
      kind: "runs-program",
      source:
        '["package","@example/one","1.0.0",["npx","--yes","@example/one@1.0.0"],["one"]]',
      decision: "add",
    },
    {
      index: 1,
      server: "duplicate",
      kind: "runs-program",
      source:
        '["package","@example/two","2.0.0",["npx","--yes","@example/two@2.0.0"],["two"]]',
      decision: "refuse",
    },
  ]);
  const fields = summary.proposedAdditions[0].returnHiddenFields;
  const refreshed = planServerOffers(
    [
      {
        server: "duplicate",
        package: "npm:@example/two@2.0.0",
        tools: [{ name: "two" }],
      },
      {
        server: "duplicate",
        package: "npm:@example/one@1.0.0",
        tools: [{ name: "one" }],
      },
    ],
    [],
  );
  const returned = readServerOfferReturn(toActionValues(fields), refreshed);
  assert.equal(returned.status, "invalid");
  assert.deepEqual(returned.invalidFields, ["planIdentity"]);
  assert.deepEqual(
    returned.choices.map((choice) => choice.decision),
    ["unanswered", "unanswered"],
  );
});

test("escapes untrusted text, strips control/bidi characters, and does not mutate inputs", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "bad-<server>\u202e",
        tools: ["<script>alert(1)</script>\u0007"],
        kind: "runs-program",
        package: "@scope/pkg",
        version: "1.0.0\u202d",
        command: ["npx", "--yes", "@scope/pkg@1.0.0"],
      },
    ],
    blocked: [{ server: "missing-<addr>\u0007", reason: "no-address" }],
  };
  const choices = [
    {
      index: 0,
      server: "bad-<server>\u202e",
      kind: "runs-program",
      decision: "unanswered",
    },
  ];
  const planSnapshot = structuredClone(plan);
  const choicesSnapshot = structuredClone(choices);

  const summary = summarizeServerOfferToolImpact(plan, choices);
  const html = renderPage(summary.view);

  assert.deepEqual(plan, planSnapshot);
  assert.deepEqual(choices, choicesSnapshot);
  assert.ok(html.includes("bad-&lt;server&gt;"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("missing-&lt;addr&gt;"));
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u202d"), false);
  assert.equal(html.includes("\u0007"), false);
});
