import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";
import {
  SERVER_OFFER_INSPECT_ACTION,
  inspectServerOfferTools,
  openServerOfferChoiceScreen,
  returnToServerOfferChoices,
} from "../packages/picker/src/server-offer-choice-return.ts";
import { serverOfferFingerprintContinuity } from "../packages/picker/src/server-offer-fingerprint-continuity.ts";

const fp = (ch) => `sha256:${ch.repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function packageServer(server, pkg, tools) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
  };
}

function urlServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
  };
}

function makeBelt(items, name = "fingerprint-exchange-belt") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    description: "Synthetic in-memory belt for fingerprint exchange tests",
    items,
  };
}

function formValues(action, entries = []) {
  return {
    action: [action],
    ...Object.fromEntries(
      entries.map(([index, decision]) => [
        serverOfferFieldName(index),
        [decision],
      ]),
    ),
  };
}

function toolItems(belt) {
  return belt.items.filter((item) => item.kind === "tool");
}

function byServer(entries) {
  return new Map(entries.map((entry) => [entry.server, entry]));
}

function serverSectionHtml(html, server) {
  const escaped = server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<h3>${escaped}</h3>.*?</p></li>`, "s");
  const match = html.match(pattern);
  assert.ok(match, `expected continuity section for ${server}`);
  return match[0];
}

test("flags both servers for fresh review after exchanging identically named tool fingerprints while carrying an unrelated unchanged offer", () => {
  const initialBelt = makeBelt([
    skill("site-check"),
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      { name: "query", fingerprint: fp("a") },
    ]),
    urlServer("beta", "https://beta.example.test/mcp", [
      { name: "query", fingerprint: fp("b") },
    ]),
    packageServer("gamma", "npm:@example-org/gamma@1.0.0", [
      { name: "read_docs", fingerprint: fp("g") },
    ]),
  ]);

  const exchangedBelt = makeBelt([
    skill("site-check"),
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      { name: "query", fingerprint: fp("b") },
    ]),
    urlServer("beta", "https://beta.example.test/mcp", [
      { name: "query", fingerprint: fp("a") },
    ]),
    packageServer("gamma", "npm:@example-org/gamma@1.0.0", [
      { name: "read_docs", fingerprint: fp("g") },
    ]),
  ]);

  const initialSnapshot = structuredClone(initialBelt);
  const exchangedSnapshot = structuredClone(exchangedBelt);

  const inspected = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [
      [0, "add"],
      [1, "add"],
      [2, "add"],
    ]),
    offerIndex: 0,
  });
  assert.equal(inspected.screen, "inspect-tools");
  assert.equal(inspected.status, "proposed");
  assert.equal(inspected.proposedOnly, true);
  assert.equal(inspected.inspectedServer, "alpha");
  assert.equal(inspected.inspectedDecision, "add");
  assert.deepEqual(inspected.inspectedTools, ["query"]);

  const returned = returnToServerOfferChoices({
    belt: exchangedBelt,
    known: [],
    state: inspected.state,
  });
  assert.equal(returned.screen, "choice");
  assert.equal(returned.proposedOnly, true);
  assert.equal(returned.carriedCount, 1);
  assert.equal(returned.hasUnanswered, true);
  assert.equal(returned.hasRefused, false);
  assert.equal(returned.removed.length, 0);

  const returnedChoices = byServer(returned.choices);
  assert.equal(returnedChoices.get("alpha").decision, "unanswered");
  assert.equal(returnedChoices.get("beta").decision, "unanswered");
  assert.equal(returnedChoices.get("gamma").decision, "add");

  const expectedSources = byServer(
    returned.plan.offers.map((offer) => ({
      server: offer.server,
      source: serverOfferSourceIdentity(offer),
    })),
  );
  for (const server of ["alpha", "beta", "gamma"]) {
    assert.equal(
      returnedChoices.get(server).source,
      expectedSources.get(server).source,
    );
  }

  const reviewByServer = byServer(returned.needsReview);
  assert.deepEqual([...reviewByServer.keys()].sort(), ["alpha", "beta"]);
  assert.equal(reviewByServer.get("alpha").reason, "definition-changed");
  assert.equal(reviewByServer.get("alpha").previousDecision, "add");
  assert.equal(
    reviewByServer.get("alpha").previousDestination,
    "npm:@example-org/alpha@1.0.0",
  );
  assert.equal(
    reviewByServer.get("alpha").currentDestination,
    "npm:@example-org/alpha@1.0.0",
  );
  assert.equal(reviewByServer.get("beta").reason, "definition-changed");
  assert.equal(reviewByServer.get("beta").previousDecision, "add");
  assert.equal(
    reviewByServer.get("beta").previousDestination,
    "https://beta.example.test/mcp",
  );
  assert.equal(
    reviewByServer.get("beta").currentDestination,
    "https://beta.example.test/mcp",
  );

  const returnedHtml = renderPage(returned.view);
  assert.match(returnedHtml, /Proposals that need another look/);
  assert.match(returnedHtml, /Tool definition changed/);
  assert.match(returnedHtml, /Offer 1: alpha/);
  assert.match(returnedHtml, /Offer 2: beta/);
  assert.match(
    returnedHtml,
    /2 proposals need another look because the offer changed\./,
  );
  assert.match(
    returned.view.announcement,
    /Returned to Offer 1: alpha \(unanswered\)/,
  );

  const continuity = serverOfferFingerprintContinuity({
    previousServers: toolItems(initialBelt),
    currentServers: toolItems(exchangedBelt),
    known: [],
    previousChoices: inspected.choices,
  });
  assert.equal(continuity.readOnly, true);
  assert.equal(continuity.carryForwardAnswers, false);
  assert.equal(continuity.hasChanges, true);

  const rowsByServer = byServer(continuity.rows);
  const alphaRow = rowsByServer.get("alpha");
  const betaRow = rowsByServer.get("beta");
  const gammaRow = rowsByServer.get("gamma");

  assert.equal(alphaRow.status, "tools-changed");
  assert.equal(alphaRow.sameAddress, true);
  assert.equal(alphaRow.requiresFreshReview, true);
  assert.deepEqual(alphaRow.counts, {
    changed: 1,
    added: 0,
    removed: 0,
    unchanged: 0,
  });
  assert.deepEqual(alphaRow.tools, [
    {
      name: "query",
      status: "changed",
      previousFingerprint: fp("a"),
      currentFingerprint: fp("b"),
    },
  ]);

  assert.equal(betaRow.status, "tools-changed");
  assert.equal(betaRow.sameAddress, true);
  assert.equal(betaRow.requiresFreshReview, true);
  assert.deepEqual(betaRow.counts, {
    changed: 1,
    added: 0,
    removed: 0,
    unchanged: 0,
  });
  assert.deepEqual(betaRow.tools, [
    {
      name: "query",
      status: "changed",
      previousFingerprint: fp("b"),
      currentFingerprint: fp("a"),
    },
  ]);

  assert.equal(gammaRow.status, "unchanged");
  assert.equal(gammaRow.sameAddress, true);
  assert.equal(gammaRow.requiresFreshReview, false);
  assert.deepEqual(gammaRow.counts, {
    changed: 0,
    added: 0,
    removed: 0,
    unchanged: 1,
  });
  assert.deepEqual(gammaRow.tools, [
    {
      name: "read_docs",
      status: "unchanged",
      previousFingerprint: fp("g"),
      currentFingerprint: fp("g"),
    },
  ]);

  // Verify the continuity report agrees with returnToServerOfferChoices on which servers need fresh review.
  assert.deepEqual(
    continuity.rows
      .filter((row) => row.requiresFreshReview)
      .map((row) => row.server)
      .sort(),
    returned.needsReview.map((entry) => entry.server).sort(),
  );

  // Verify each server's own HTML block shows its own old and new fingerprint in order.
  const continuityHtml = renderPage(continuity.view);
  const alphaHtml = serverSectionHtml(continuityHtml, "alpha");
  const betaHtml = serverSectionHtml(continuityHtml, "beta");
  const gammaHtml = serverSectionHtml(continuityHtml, "gamma");

  assert.match(
    alphaHtml,
    new RegExp(
      `Previous fingerprint</dt><dd><code>${fp("a")}</code></dd><dt>Current fingerprint</dt><dd><code>${fp("b")}</code></dd>`,
    ),
  );
  assert.match(
    betaHtml,
    new RegExp(
      `Previous fingerprint</dt><dd><code>${fp("b")}</code></dd><dt>Current fingerprint</dt><dd><code>${fp("a")}</code></dd>`,
    ),
  );
  assert.match(
    gammaHtml,
    new RegExp(`Recorded fingerprint</dt><dd><code>${fp("g")}</code></dd>`),
  );

  // Continuity never copies earlier choices into its controls, even for the unchanged offer.
  assert.doesNotMatch(renderPage(continuity.detailsView), / checked/);

  assert.deepEqual(initialBelt, initialSnapshot);
  assert.deepEqual(exchangedBelt, exchangedSnapshot);
});

test("control: tool reordering at the same address is unchanged in continuity but clears the carried choice on return", () => {
  const initialBelt = makeBelt([
    urlServer("reordered", "https://reordered.example.test/mcp", [
      { name: "first", fingerprint: fp("1") },
      { name: "second", fingerprint: fp("2") },
    ]),
  ]);

  const reorderedBelt = makeBelt([
    urlServer("reordered", "https://reordered.example.test/mcp", [
      { name: "second", fingerprint: fp("2") },
      { name: "first", fingerprint: fp("1") },
    ]),
  ]);

  const continuity = serverOfferFingerprintContinuity({
    previousServers: toolItems(initialBelt),
    currentServers: toolItems(reorderedBelt),
    known: [],
  });
  assert.equal(continuity.hasChanges, false);
  assert.equal(continuity.rows.length, 1);
  assert.equal(continuity.rows[0].status, "unchanged");
  assert.equal(continuity.rows[0].sameAddress, true);
  assert.equal(continuity.rows[0].requiresFreshReview, false);
  assert.deepEqual(continuity.rows[0].counts, {
    changed: 0,
    added: 0,
    removed: 0,
    unchanged: 2,
  });

  const inspected = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [[0, "add"]]),
    offerIndex: 0,
  });
  assert.equal(inspected.status, "proposed");

  const returned = returnToServerOfferChoices({
    belt: reorderedBelt,
    known: [],
    state: inspected.state,
  });
  // returnToServerOfferChoices preserves tool array order in its identity key,
  // so it fails closed and flags the reordered offer for another look.
  assert.equal(returned.carriedCount, 0);
  assert.equal(returned.choices[0].decision, "unanswered");
  assert.equal(returned.hasUnanswered, true);
  assert.equal(returned.needsReview.length, 1);
  assert.equal(returned.needsReview[0].server, "reordered");
  assert.equal(returned.needsReview[0].reason, "tools-changed");
  assert.equal(returned.needsReview[0].previousDecision, "add");
  assert.match(renderPage(returned.view), /Affected tools changed/);
});

test("declining one server after fingerprint exchange leaves the remaining selection accurate by server identity", () => {
  const initialBelt = makeBelt([
    skill("site-check"),
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      { name: "query", fingerprint: fp("a") },
    ]),
    urlServer("beta", "https://beta.example.test/mcp", [
      { name: "query", fingerprint: fp("b") },
    ]),
    packageServer("gamma", "npm:@example-org/gamma@1.0.0", [
      { name: "read_docs", fingerprint: fp("g") },
    ]),
  ]);

  const exchangedBelt = makeBelt([
    skill("site-check"),
    packageServer("alpha", "npm:@example-org/alpha@1.0.0", [
      { name: "query", fingerprint: fp("b") },
    ]),
    urlServer("beta", "https://beta.example.test/mcp", [
      { name: "query", fingerprint: fp("a") },
    ]),
    packageServer("gamma", "npm:@example-org/gamma@1.0.0", [
      { name: "read_docs", fingerprint: fp("g") },
    ]),
  ]);

  const initial = openServerOfferChoiceScreen({ belt: initialBelt, known: [] });
  const beforeExchange = inspectServerOfferTools({
    belt: initialBelt,
    known: [],
    values: formValues(SERVER_OFFER_INSPECT_ACTION, [
      [0, "add"],
      [1, "add"],
      [2, "add"],
    ]),
    offerIndex: 1,
    state: initial.state,
  });
  const afterExchange = returnToServerOfferChoices({
    belt: exchangedBelt,
    known: [],
    state: beforeExchange.state,
  });

  // Decline beta (index 1) while leaving alpha unanswered and keeping gamma as add.
  const declinedInspection = inspectServerOfferTools({
    belt: exchangedBelt,
    known: [],
    values: formValues(SERVER_OFFER_REVIEW_ACTION, [
      [1, "refuse"],
      [2, "add"],
    ]),
    offerIndex: 1,
    state: afterExchange.state,
  });
  assert.equal(declinedInspection.status, "proposed");
  assert.equal(declinedInspection.inspectedServer, "beta");
  assert.equal(declinedInspection.inspectedDecision, "refuse");
  assert.equal(
    declinedInspection.returnLabel,
    "Return to Offer 2: beta (proposed: do not add)",
  );

  // Check remainder preview isolates the refused, pending, and approved servers by identity.
  assert.deepEqual(
    declinedInspection.preview.excluded.map((entry) => entry.server),
    ["beta"],
  );
  assert.deepEqual(
    declinedInspection.preview.pending.map((entry) => entry.server),
    ["alpha"],
  );
  assert.deepEqual(
    declinedInspection.preview.needsSetup.map((entry) => entry.server),
    ["gamma"],
  );
  assert.deepEqual(
    declinedInspection.preview.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:site-check"],
  );

  const returned = returnToServerOfferChoices({
    belt: exchangedBelt,
    known: [],
    state: declinedInspection.state,
  });
  assert.equal(returned.carriedCount, 3);
  assert.equal(returned.needsReview.length, 0);
  assert.equal(returned.hasRefused, true);
  assert.equal(returned.hasUnanswered, true);

  const choicesByServer = byServer(returned.choices);
  const sourcesByServer = byServer(
    returned.plan.offers.map((offer) => ({
      server: offer.server,
      source: serverOfferSourceIdentity(offer),
    })),
  );
  assert.deepEqual(
    ["alpha", "beta", "gamma"].map((server) => ({
      server,
      source: choicesByServer.get(server).source,
      decision: choicesByServer.get(server).decision,
    })),
    [
      {
        server: "alpha",
        source: sourcesByServer.get("alpha").source,
        decision: "unanswered",
      },
      {
        server: "beta",
        source: sourcesByServer.get("beta").source,
        decision: "refuse",
      },
      {
        server: "gamma",
        source: sourcesByServer.get("gamma").source,
        decision: "add",
      },
    ],
  );
  assert.deepEqual(returned.returnTarget, {
    index: 1,
    server: "beta",
    fieldName: "offer-1",
    decision: "refuse",
  });
});
