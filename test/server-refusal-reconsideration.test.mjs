import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_REFUSAL_RECONSIDER_BACK_ACTION,
  reconsiderRefusedServer,
} from "../packages/picker/src/server-refusal-reconsideration.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
    found_on: ["catalog"],
  };
}

function packageServer(name, pkg, tools) {
  return {
    kind: "tool",
    server: name,
    package: pkg,
    tools: tools.map((tool) => ({ name: tool, fingerprint })),
  };
}

function urlServer(name, url, tools) {
  return {
    kind: "tool",
    server: name,
    url,
    tools: tools.map((tool) => ({ name: tool, fingerprint })),
  };
}

function offerValues(decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  decisions.forEach((decision, index) => {
    if (decision !== undefined) {
      values[serverOfferFieldName(index)] = [decision];
    }
  });
  return values;
}

function planFor(belt, known = []) {
  return planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
}

test("previews reconsidering one refused server without altering other choices or writing anything", () => {
  const belt = {
    format_version: 1,
    name: "reconsider-belt",
    version: "1.0.0",
    items: [
      skill("unrelated-skill"),
      packageServer("existing", "npm:@example-org/existing@1.0.0", [
        "read_note",
      ]),
      packageServer("alpha", "npm:@example-org/alpha@2.3.4", [
        "alpha_run",
        "alpha_check",
      ]),
      urlServer("beta", "https://beta.example.test/mcp", ["beta_fetch"]),
      packageServer("gamma", "npm:@example-org/gamma@0.9.1", ["gamma_scan"]),
      {
        kind: "tool",
        server: "blocked-no-addr",
        tools: [{ name: "blocked_tool", fingerprint }],
      },
    ],
  };
  const known = [
    { server: "existing", package: "npm:@example-org/existing@1.0.0" },
  ];
  const originalBelt = structuredClone(belt);
  const originalKnown = structuredClone(known);
  const values = offerValues(["refuse", "refuse", undefined]);
  const originalValues = structuredClone(values);
  const expectedPlan = planFor(belt, known);

  const result = reconsiderRefusedServer({
    belt,
    known,
    values,
    offerIndex: 0,
    expectedPlan,
  });

  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.equal(result.target.server, "alpha");
  assert.equal(result.target.address, "npm:@example-org/alpha@2.3.4");
  assert.deepEqual(result.target.command, [
    "npx",
    "--yes",
    "@example-org/alpha@2.3.4",
  ]);
  assert.deepEqual(
    result.movedToNeedsSetup.map((entry) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tool: entry.tool,
      toolIndex: entry.toolIndex,
    })),
    [
      { itemIndex: 2, server: "alpha", tool: "alpha_run", toolIndex: 0 },
      { itemIndex: 2, server: "alpha", tool: "alpha_check", toolIndex: 1 },
    ],
  );
  assert.deepEqual(
    result.remainingExcluded.map((entry) => ({
      server: entry.server,
      reason: entry.reason,
      tools: entry.tools,
    })),
    [
      { server: "beta", reason: "refused", tools: ["beta_fetch"] },
      {
        server: "blocked-no-addr",
        reason: "no-address",
        tools: ["blocked_tool"],
      },
    ],
  );
  assert.deepEqual(
    result.remainingPending.map((entry) => ({
      server: entry.server,
      tools: entry.tools,
    })),
    [{ server: "gamma", tools: ["gamma_scan"] }],
  );
  assert.deepEqual(result.preservedSkills, ["unrelated-skill"]);
  assert.deepEqual(
    result.presentServers.map((entry) => entry.server),
    ["existing"],
  );
  assert.deepEqual(
    result.previousChoices.map((choice) => ({
      server: choice.server,
      decision: choice.decision,
    })),
    [
      { server: "alpha", decision: "refuse" },
      { server: "beta", decision: "refuse" },
      { server: "gamma", decision: "unanswered" },
    ],
  );
  assert.deepEqual(
    result.reconsideredChoices.map((choice) => ({
      server: choice.server,
      decision: choice.decision,
    })),
    [
      { server: "alpha", decision: "add" },
      { server: "beta", decision: "refuse" },
      { server: "gamma", decision: "unanswered" },
    ],
  );

  // Inputs remain completely untouched.
  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(known, originalKnown);
  assert.deepEqual(values, originalValues);

  const html = renderPage(result.view);
  assert.match(html, /npm:@example-org\/alpha@2\.3\.4/);
  assert.match(html, /alpha_run/);
  assert.match(html, /alpha_check/);
  assert.match(html, /beta_fetch/);
  assert.match(html, /blocked_tool/);
  assert.match(html, /gamma_scan/);
  assert.match(html, /unrelated-skill/);
  assert.match(html, /unanswered/i);
  assert.match(html, /not installed|separate setup/i);
  assert.match(html, new RegExp(SERVER_REFUSAL_RECONSIDER_BACK_ACTION));
});

test("keeps two servers sharing a package completely separate", () => {
  const sharedPkg = "npm:@example-org/shared-mcp@1.4.0";
  const belt = {
    format_version: 1,
    name: "shared-package-belt",
    version: "1.0.0",
    items: [
      packageServer("shared-one", sharedPkg, ["one_tool"]),
      packageServer("shared-two", sharedPkg, ["two_tool"]),
    ],
  };

  const result = reconsiderRefusedServer({
    belt,
    known: [],
    values: offerValues(["refuse", "refuse"]),
    offerIndex: 0,
    expectedPlan: planFor(belt),
  });

  assert.equal(result.status, "proposed");
  assert.equal(result.target.server, "shared-one");
  assert.equal(result.target.address, sharedPkg);
  assert.deepEqual(
    result.movedToNeedsSetup.map((entry) => ({
      server: entry.server,
      tool: entry.tool,
    })),
    [{ server: "shared-one", tool: "one_tool" }],
  );
  assert.deepEqual(
    result.remainingExcluded.map((entry) => ({
      server: entry.server,
      reason: entry.reason,
      tools: entry.tools,
    })),
    [{ server: "shared-two", reason: "refused", tools: ["two_tool"] }],
  );
  assert.deepEqual(
    result.reconsideredChoices.map((c) => c.decision),
    ["add", "refuse"],
  );
  assert.deepEqual(
    result.previousChoices.map((c) => c.decision),
    ["refuse", "refuse"],
  );
});

test("preserves repeated tool names on the same server and across servers", () => {
  const belt = {
    format_version: 1,
    name: "repeated-tools-belt",
    version: "1.0.0",
    items: [
      skill("notes-helper"),
      packageServer("first", "npm:@example-org/first@1.0.0", [
        "search",
        "search",
        "read",
      ]),
      packageServer("second", "npm:@example-org/second@2.0.0", [
        "search",
        "write",
      ]),
    ],
  };

  const result = reconsiderRefusedServer({
    belt,
    known: [],
    values: offerValues(["refuse", "refuse"]),
    offerIndex: 0,
    expectedPlan: planFor(belt),
  });

  assert.equal(result.status, "proposed");
  assert.deepEqual(
    result.movedToNeedsSetup.map((entry) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tool: entry.tool,
      toolIndex: entry.toolIndex,
    })),
    [
      { itemIndex: 1, server: "first", tool: "search", toolIndex: 0 },
      { itemIndex: 1, server: "first", tool: "search", toolIndex: 1 },
      { itemIndex: 1, server: "first", tool: "read", toolIndex: 2 },
    ],
  );
  assert.deepEqual(
    result.remainingExcluded.map((entry) => ({
      server: entry.server,
      tools: entry.tools,
    })),
    [{ server: "second", tools: ["search", "write"] }],
  );
  assert.deepEqual(result.preservedSkills, ["notes-helper"]);
});

test("keeps HTTPS address verbatim for contacts-address offers", () => {
  const rawUrl = "https://mcp.example.test/api/v2/mcp";
  const belt = {
    format_version: 1,
    name: "https-offer-belt",
    version: "1.0.0",
    items: [urlServer("remote", rawUrl, ["list_items"])],
  };

  const result = reconsiderRefusedServer({
    belt,
    known: [],
    values: offerValues(["refuse"]),
    offerIndex: 0,
    expectedPlan: planFor(belt),
  });

  assert.equal(result.status, "proposed");
  assert.equal(result.target.kind, "contacts-address");
  assert.equal(result.target.address, rawUrl);
  assert.equal(result.target.host, "mcp.example.test");
  const html = renderPage(result.view);
  assert.match(html, /https:\/\/mcp\.example\.test\/api\/v2\/mcp/);
  assert.match(html, /shown as inert text, not contacted/i);
});

test("invalidates comparison when a revised offer changes version, address, or tools", () => {
  const originalBelt = {
    format_version: 1,
    name: "revised-offer-belt",
    version: "1.0.0",
    items: [
      skill("unrelated"),
      packageServer("svc", "npm:@example-org/svc@1.0.0", ["tool_a"]),
    ],
  };
  const expectedPlan = planFor(originalBelt);

  const versionRevisedBelt = {
    ...originalBelt,
    items: [
      skill("unrelated"),
      packageServer("svc", "npm:@example-org/svc@1.0.1", ["tool_a"]),
    ],
  };
  const versionResult = reconsiderRefusedServer({
    belt: versionRevisedBelt,
    known: [],
    values: offerValues(["add"]),
    offerIndex: 0,
    expectedPlan,
  });
  assert.equal(versionResult.status, "invalid");
  assert.equal(versionResult.reason, "offer-revised");
  assert.equal(versionResult.proposedOnly, true);
  assert.match(renderPage(versionResult.view), /changed|revised|fresh review/i);
  assert.equal(versionResult.previousChoices[0].decision, "unanswered");
  assert.doesNotMatch(
    renderPage(versionResult.view),
    /name="offer-0" value="add" checked/,
  );

  const toolsRevisedBelt = {
    ...originalBelt,
    items: [
      skill("unrelated"),
      packageServer("svc", "npm:@example-org/svc@1.0.0", ["tool_a", "tool_b"]),
    ],
  };
  const toolsResult = reconsiderRefusedServer({
    belt: toolsRevisedBelt,
    known: [],
    values: offerValues(["refuse"]),
    offerIndex: 0,
    expectedPlan,
  });
  assert.equal(toolsResult.status, "invalid");
  assert.equal(toolsResult.reason, "offer-revised");
});

test("keeps unanswered offers distinct and rejects reconsidering an unanswered or already-added offer", () => {
  const belt = {
    format_version: 1,
    name: "distinct-states-belt",
    version: "1.0.0",
    items: [
      packageServer("unanswered-srv", "npm:@example-org/unanswered@1.0.0", [
        "u_tool",
      ]),
      packageServer("added-srv", "npm:@example-org/added@1.0.0", ["a_tool"]),
      packageServer("refused-srv", "npm:@example-org/refused@1.0.0", [
        "r_tool",
      ]),
    ],
  };
  const values = offerValues([undefined, "add", "refuse"]);

  const unansweredAttempt = reconsiderRefusedServer({
    belt,
    known: [],
    values,
    offerIndex: 0,
  });
  assert.equal(unansweredAttempt.status, "invalid");
  assert.equal(unansweredAttempt.reason, "offer-not-refused");
  assert.equal(unansweredAttempt.previousChoices[0].decision, "unanswered");
  assert.equal(unansweredAttempt.previousChoices[1].decision, "add");
  assert.equal(unansweredAttempt.previousChoices[2].decision, "refuse");

  const addedAttempt = reconsiderRefusedServer({
    belt,
    known: [],
    values,
    offerIndex: 1,
  });
  assert.equal(addedAttempt.status, "invalid");
  assert.equal(addedAttempt.reason, "offer-not-refused");

  const refusedAttempt = reconsiderRefusedServer({
    belt,
    known: [],
    values,
    offerIndex: 2,
  });
  assert.equal(refusedAttempt.status, "proposed");
  assert.deepEqual(
    refusedAttempt.otherNeedsSetup.map((entry) => entry.server),
    ["added-srv"],
  );
  assert.deepEqual(
    refusedAttempt.remainingPending.map((entry) => entry.server),
    ["unanswered-srv"],
  );
  assert.deepEqual(refusedAttempt.remainingExcluded, []);
});

test("rejects invalid action values and out-of-range offer indices without side effects", () => {
  const belt = {
    format_version: 1,
    name: "invalid-input-belt",
    version: "1.0.0",
    items: [packageServer("only", "npm:@example-org/only@1.0.0", ["one"])],
  };

  const badAction = reconsiderRefusedServer({
    belt,
    known: [],
    values: { action: ["wrong-action"], [serverOfferFieldName(0)]: ["refuse"] },
    offerIndex: 0,
  });
  assert.equal(badAction.status, "invalid");
  assert.equal(badAction.reason, "invalid-choices");

  const badChoice = reconsiderRefusedServer({
    belt,
    known: [],
    values: offerValues(["maybe"]),
    offerIndex: 0,
  });
  assert.equal(badChoice.status, "invalid");
  assert.equal(badChoice.reason, "invalid-choices");

  const badIndex = reconsiderRefusedServer({
    belt,
    known: [],
    values: offerValues(["refuse"]),
    offerIndex: 3,
  });
  assert.equal(badIndex.status, "invalid");
  assert.equal(badIndex.reason, "invalid-offer-index");
});
