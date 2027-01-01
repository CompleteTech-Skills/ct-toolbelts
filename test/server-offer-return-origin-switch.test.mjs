import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";
import {
  SERVER_OFFER_RETURN_ACTION,
  readServerOfferReturn,
  summarizeServerOfferToolImpact,
} from "../packages/picker/src/server-offer-tool-impact.ts";

const fingerprintA = `sha256:${"a".repeat(64)}`;
const fingerprintB = `sha256:${"b".repeat(64)}`;
const fingerprintC = `sha256:${"c".repeat(64)}`;
const fingerprintD = `sha256:${"d".repeat(64)}`;

const packageOrigin = { package: "npm:@example-org/catalog@1.2.3" };
const httpsOrigin = { url: "https://catalog.example.test/mcp" };

const unrelatedSkill = {
  kind: "skill",
  name: "catalog-notes",
  repo: "github.com/example-org/sample-skills",
  path: "skills/catalog-notes",
  commit: "0123456789abcdef0123456789abcdef01234567",
};

const presentServer = {
  kind: "tool",
  server: "existing-server",
  url: "https://existing.example.test/mcp",
  tools: [{ name: "read_existing", fingerprint: fingerprintD }],
};

const knownServers = [
  { server: "existing-server", url: "https://existing.example.test/mcp" },
];

function catalogItem(origin) {
  return {
    kind: "tool",
    server: "catalog-server",
    ...origin,
    tools: [
      { name: "lookup_entry", fingerprint: fingerprintA },
      { name: "list_entries", fingerprint: fingerprintB },
    ],
  };
}

function neighborItem() {
  return {
    kind: "tool",
    server: "helper-server",
    package: "npm:@example-org/helper@2.0.0",
    tools: [{ name: "check_status", fingerprint: fingerprintC }],
  };
}

function addresslessItem() {
  return {
    kind: "tool",
    server: "local-only-server",
    tools: [{ name: "orphan_tool", fingerprint: fingerprintA }],
  };
}

function makeBelt(origin, version) {
  return {
    format_version: 1,
    name: "origin-switch-return-fixture",
    version,
    items: [
      unrelatedSkill,
      presentServer,
      catalogItem(origin),
      neighborItem(),
      addresslessItem(),
    ],
  };
}

function planFromBelt(belt, known = knownServers) {
  return planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
}

function toActionValues(hiddenFields) {
  const values = { action: [SERVER_OFFER_RETURN_ACTION] };
  for (const [key, value] of Object.entries(hiddenFields)) {
    values[key] = [value];
  }
  return values;
}

function firstFieldset(html) {
  const match = html.match(/<fieldset>.*?<\/fieldset>/s);
  assert.ok(match, "expected at least one fieldset in rendered HTML");
  return match[0];
}

test("return path from tool impact summary when a package proposal becomes HTTPS", async (t) => {
  await t.test(
    "old return form cannot answer the changed HTTPS offer and current return discloses the new source",
    () => {
      const initialBelt = makeBelt(packageOrigin, "1.0.0");
      const changedBelt = makeBelt(httpsOrigin, "1.1.0");
      const snapshot = structuredClone({
        initialBelt,
        changedBelt,
        knownServers,
      });

      const initialPlan = planFromBelt(initialBelt);
      assert.deepEqual(initialPlan.present, ["existing-server"]);
      assert.deepEqual(
        initialPlan.offers.map((offer) => [offer.server, offer.kind]),
        [
          ["catalog-server", "runs-program"],
          ["helper-server", "runs-program"],
        ],
      );
      assert.deepEqual(initialPlan.blocked, [
        { server: "local-only-server", reason: "no-address" },
      ]);

      const initialChoicesResult = readServerOfferChoices(
        {
          action: [SERVER_OFFER_REVIEW_ACTION],
          [serverOfferFieldName(0)]: ["refuse"],
        },
        initialPlan,
      );
      assert.equal(initialChoicesResult.status, "proposed");
      assert.equal(initialChoicesResult.proposedOnly, true);
      assert.deepEqual(
        initialChoicesResult.choices.map((entry) => [
          entry.server,
          entry.decision,
        ]),
        [
          ["catalog-server", "refuse"],
          ["helper-server", "unanswered"],
        ],
      );

      const initialSummary = summarizeServerOfferToolImpact(
        initialPlan,
        initialChoicesResult.choices,
      );
      assert.equal(initialSummary.proposedOnly, true);
      assert.equal(initialSummary.staleChoiceCount, 0);
      assert.deepEqual(
        initialSummary.declined.map((group) => group.server),
        ["catalog-server"],
      );
      assert.deepEqual(
        initialSummary.unanswered.map((group) => group.server),
        ["helper-server"],
      );
      assert.deepEqual(initialSummary.missingAddress, [
        { server: "local-only-server", reason: "no-address" },
      ]);

      const oldReturnFields = initialSummary.declined[0].returnHiddenFields;
      assert.equal(oldReturnFields.offerIndex, "0");
      assert.equal(oldReturnFields[serverOfferFieldName(0)], "refuse");
      assert.equal(typeof oldReturnFields.planIdentity, "string");

      // Baseline return works against the unchanged plan.
      const baselineReturn = readServerOfferReturn(
        toActionValues(oldReturnFields),
        initialPlan,
      );
      assert.equal(baselineReturn.status, "ok");
      assert.equal(baselineReturn.proposedOnly, true);
      assert.equal(baselineReturn.targetServer, "catalog-server");
      assert.deepEqual(
        baselineReturn.choices.map((entry) => entry.decision),
        ["refuse", "unanswered"],
      );

      // Rebuild the plan after switching catalog-server to an HTTPS origin.
      const changedPlan = planFromBelt(changedBelt);
      assert.deepEqual(
        changedPlan.offers.map((offer) => [offer.server, offer.kind]),
        [
          ["catalog-server", "contacts-address"],
          ["helper-server", "runs-program"],
        ],
      );
      assert.deepEqual(changedPlan.offers[0].tools, [
        "lookup_entry",
        "list_entries",
      ]);
      assert.deepEqual(changedPlan.blocked, [
        { server: "local-only-server", reason: "no-address" },
      ]);

      // Old choices cannot answer the changed HTTPS offer.
      const rebuiltSummary = summarizeServerOfferToolImpact(
        changedPlan,
        initialChoicesResult.choices,
      );
      assert.equal(rebuiltSummary.proposedOnly, true);
      assert.equal(rebuiltSummary.staleChoiceCount, 1);
      assert.equal(rebuiltSummary.declined.length, 0);
      assert.deepEqual(
        rebuiltSummary.unanswered.map((group) => group.server),
        ["catalog-server", "helper-server"],
      );
      assert.deepEqual(rebuiltSummary.missingAddress, [
        { server: "local-only-server", reason: "no-address" },
      ]);
      assert.deepEqual(
        rebuiltSummary.toolsNeedingDecision.map((entry) => ({
          server: entry.server,
          tool: entry.tool,
          sourceKind: entry.source.kind,
          display: entry.source.display,
        })),
        [
          {
            server: "catalog-server",
            tool: "lookup_entry",
            sourceKind: "url",
            display: "https://catalog.example.test/mcp",
          },
          {
            server: "catalog-server",
            tool: "list_entries",
            sourceKind: "url",
            display: "https://catalog.example.test/mcp",
          },
          {
            server: "helper-server",
            tool: "check_status",
            sourceKind: "package",
            display: "@example-org/helper@2.0.0",
          },
        ],
      );

      const rebuiltHtml = renderPage(rebuiltSummary.view);
      assert.match(
        rebuiltHtml,
        /1 prior choice did not match the current plan and was reset to unanswered/i,
      );
      assert.ok(rebuiltHtml.includes("https://catalog.example.test/mcp"));
      assert.equal(
        rebuiltHtml.includes('href="https://catalog.example.test/mcp"'),
        false,
      );
      assert.equal(rebuiltHtml.includes('type="password"'), false);
      assert.equal(rebuiltHtml.includes("@example-org/catalog"), false);

      // Exercise the return action with old form data against the changed plan.
      const staleReturn = readServerOfferReturn(
        toActionValues(oldReturnFields),
        changedPlan,
      );
      assert.equal(staleReturn.status, "invalid");
      assert.equal(staleReturn.proposedOnly, true);
      assert.deepEqual(staleReturn.invalidFields, ["planIdentity"]);
      assert.deepEqual(
        staleReturn.choices.map((entry) => entry.decision),
        ["unanswered", "unanswered"],
      );
      assert.equal(
        staleReturn.choices[0].source,
        serverOfferSourceIdentity(changedPlan.offers[0]),
      );
      assert.notEqual(
        staleReturn.choices[0].source,
        initialChoicesResult.choices[0].source,
      );
      assert.equal(
        staleReturn.choices[1].source,
        initialChoicesResult.choices[1].source,
      );
      const staleReturnHtml = renderPage(staleReturn.view);
      assert.match(staleReturnHtml, /different server plan/i);
      assert.doesNotMatch(staleReturnHtml, / checked/);

      // Exercise the return action with current form data against the changed plan.
      const currentReturnFields =
        rebuiltSummary.unanswered[0].returnHiddenFields;
      const currentReturn = readServerOfferReturn(
        toActionValues(currentReturnFields),
        changedPlan,
      );
      assert.equal(currentReturn.status, "ok");
      assert.equal(currentReturn.proposedOnly, true);
      assert.equal(currentReturn.targetIndex, 0);
      assert.equal(currentReturn.targetFieldName, serverOfferFieldName(0));
      assert.equal(currentReturn.targetServer, "catalog-server");
      assert.deepEqual(
        currentReturn.choices.map((entry) => [
          entry.server,
          entry.kind,
          entry.decision,
        ]),
        [
          ["catalog-server", "contacts-address", "unanswered"],
          ["helper-server", "runs-program", "unanswered"],
        ],
      );

      const currentReturnHtml = renderPage(currentReturn.view);
      const catalogFieldset = firstFieldset(currentReturnHtml);
      assert.match(
        catalogFieldset,
        /<legend>Offer 1: catalog-server<\/legend>/,
      );
      assert.match(catalogFieldset, /Contacts an HTTPS address/);
      assert.match(
        catalogFieldset,
        /HTTPS address \(shown as inert text, not contacted\)/,
      );
      assert.ok(
        catalogFieldset.includes(
          "<dd><code>https://catalog.example.test/mcp</code></dd>",
        ),
      );
      assert.match(
        catalogFieldset,
        /<dt>Host<\/dt><dd><code>catalog\.example\.test<\/code><\/dd>/,
      );
      assert.match(catalogFieldset, /<code>lookup_entry<\/code>/);
      assert.match(catalogFieldset, /<code>list_entries<\/code>/);
      assert.doesNotMatch(
        catalogFieldset,
        /Runs a program|@example-org\/catalog|1\.2\.3|npx| checked/i,
      );
      assert.equal(currentReturnHtml.includes('type="password"'), false);

      assert.deepEqual({ initialBelt, changedBelt, knownServers }, snapshot);
    },
  );

  await t.test(
    "unchanged neighbor choice stays attached to its own source across the origin switch",
    () => {
      const initialBelt = makeBelt(packageOrigin, "1.0.0");
      const changedBelt = makeBelt(httpsOrigin, "1.1.0");
      const initialPlan = planFromBelt(initialBelt);
      const changedPlan = planFromBelt(changedBelt);

      const initialChoicesResult = readServerOfferChoices(
        {
          action: [SERVER_OFFER_REVIEW_ACTION],
          [serverOfferFieldName(0)]: ["refuse"],
          [serverOfferFieldName(1)]: ["add"],
        },
        initialPlan,
      );
      assert.equal(initialChoicesResult.status, "proposed");

      const initialSummary = summarizeServerOfferToolImpact(
        initialPlan,
        initialChoicesResult.choices,
      );
      const oldReturnFields = initialSummary.declined[0].returnHiddenFields;

      const rebuiltSummary = summarizeServerOfferToolImpact(
        changedPlan,
        initialChoicesResult.choices,
      );
      assert.equal(rebuiltSummary.staleChoiceCount, 1);
      assert.equal(rebuiltSummary.declined.length, 0);
      assert.deepEqual(
        rebuiltSummary.unanswered.map((group) => group.server),
        ["catalog-server"],
      );
      assert.deepEqual(
        rebuiltSummary.proposedAdditions.map((group) => group.server),
        ["helper-server"],
      );
      assert.equal(
        rebuiltSummary.choices[1].source,
        initialChoicesResult.choices[1].source,
      );
      assert.equal(rebuiltSummary.choices[1].decision, "add");
      assert.equal(rebuiltSummary.choices[0].decision, "unanswered");
      assert.notEqual(
        rebuiltSummary.choices[0].source,
        initialChoicesResult.choices[0].source,
      );

      // Old form data still fails and resets everything to unanswered.
      const staleReturn = readServerOfferReturn(
        toActionValues(oldReturnFields),
        changedPlan,
      );
      assert.equal(staleReturn.status, "invalid");
      assert.deepEqual(staleReturn.invalidFields, ["planIdentity"]);
      assert.deepEqual(
        staleReturn.choices.map((entry) => entry.decision),
        ["unanswered", "unanswered"],
      );

      // Current form data preserves only the unchanged neighbor's choice.
      const currentReturn = readServerOfferReturn(
        toActionValues(rebuiltSummary.unanswered[0].returnHiddenFields),
        changedPlan,
      );
      assert.equal(currentReturn.status, "ok");
      assert.equal(currentReturn.targetServer, "catalog-server");
      assert.deepEqual(
        currentReturn.choices.map((entry) => [entry.server, entry.decision]),
        [
          ["catalog-server", "unanswered"],
          ["helper-server", "add"],
        ],
      );
      assert.equal(
        currentReturn.choices[1].source,
        initialChoicesResult.choices[1].source,
      );
    },
  );

  await t.test(
    "fresh refusal of the HTTPS offer leaves unrelated items available",
    () => {
      const changedBelt = makeBelt(httpsOrigin, "1.1.0");
      const snapshot = structuredClone({ changedBelt, knownServers });
      const changedPlan = planFromBelt(changedBelt);

      const refuseValues = {
        action: [SERVER_OFFER_REVIEW_ACTION],
        [serverOfferFieldName(0)]: ["refuse"],
      };
      const freshChoices = readServerOfferChoices(refuseValues, changedPlan);
      assert.equal(freshChoices.status, "proposed");
      assert.equal(freshChoices.proposedOnly, true);

      const freshSummary = summarizeServerOfferToolImpact(
        changedPlan,
        freshChoices.choices,
      );
      assert.equal(freshSummary.staleChoiceCount, 0);
      assert.deepEqual(
        freshSummary.declined.map((group) => ({
          server: group.server,
          sourceKind: group.source.kind,
          display: group.source.display,
        })),
        [
          {
            server: "catalog-server",
            sourceKind: "url",
            display: "https://catalog.example.test/mcp",
          },
        ],
      );
      assert.deepEqual(
        freshSummary.unanswered.map((group) => group.server),
        ["helper-server"],
      );
      assert.deepEqual(freshSummary.missingAddress, [
        { server: "local-only-server", reason: "no-address" },
      ]);

      const returnedAfterRefusal = readServerOfferReturn(
        toActionValues(freshSummary.declined[0].returnHiddenFields),
        changedPlan,
      );
      assert.equal(returnedAfterRefusal.status, "ok");
      assert.deepEqual(
        returnedAfterRefusal.choices.map((entry) => [
          entry.server,
          entry.kind,
          entry.decision,
        ]),
        [
          ["catalog-server", "contacts-address", "refuse"],
          ["helper-server", "runs-program", "unanswered"],
        ],
      );

      const preview = serverOfferRemainderPreview({
        belt: changedBelt,
        known: knownServers,
        values: refuseValues,
      });
      assert.equal(preview.status, "proposed");
      assert.equal(preview.proposedOnly, true);
      assert.deepEqual(preview.needsSetup, []);
      assert.deepEqual(
        preview.skills.map((skill) => skill.name),
        ["catalog-notes"],
      );
      assert.deepEqual(preview.available, [
        {
          itemIndex: 1,
          server: "existing-server",
          tool: "read_existing",
        },
      ]);
      assert.deepEqual(preview.remainder.items, [
        unrelatedSkill,
        presentServer,
      ]);
      assert.deepEqual(
        preview.pending.map((entry) => [entry.status, entry.server]),
        [["unanswered", "helper-server"]],
      );
      assert.deepEqual(
        preview.excluded.map((entry) => [
          entry.server,
          entry.reason,
          entry.tools,
        ]),
        [
          ["catalog-server", "refused", ["lookup_entry", "list_entries"]],
          ["local-only-server", "no-address", ["orphan_tool"]],
        ],
      );

      assert.deepEqual({ changedBelt, knownServers }, snapshot);
    },
  );
});
