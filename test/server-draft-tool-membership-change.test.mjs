import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferDraftDifferences } from "../packages/picker/src/server-offer-draft-differences.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const offeredPackage = "npm:@example-org/reports@2.4.0";
const unchangedPackage = "npm:@example-org/steady@1.0.0";

function toolServer(server, packageName, names) {
  return {
    kind: "tool",
    server,
    package: packageName,
    tools: names.map((name) => ({ name, fingerprint })),
  };
}

function choices(plan, decision) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    values[serverOfferFieldName(index)] = [decision(offer)];
  });
  const result = readServerOfferChoices(values, plan);
  assert.equal(result.status, "proposed");
  return result.choices;
}

function beltWithOffer(toolNames) {
  return {
    format_version: 1,
    name: "offer-membership-review",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
        found_on: ["catalog"],
      },
      toolServer("steady", unchangedPackage, ["steady_tool"]),
      toolServer("reports", offeredPackage, toolNames),
    ],
  };
}

test("changed tool membership invalidates tentative answers and previews fresh revised offers", async (t) => {
  const revisions = [
    {
      label: "adds a named tool",
      names: ["create_report", "list_reports", "archive_report"],
    },
    { label: "removes a tool", names: ["create_report"] },
    {
      label: "replaces a tool name",
      names: ["create_report", "export_report"],
    },
  ];
  const originalNames = ["create_report", "list_reports"];

  for (const revision of revisions) {
    await t.test(revision.label, () => {
      const originalPlan = planServerOffers(
        [toolServer("reports", offeredPackage, originalNames)],
        [],
      );
      const revisedBelt = beltWithOffer(revision.names);
      const revisedToolItems = revisedBelt.items.filter(
        (item) => item.kind === "tool" && item.server === "reports",
      );
      const revisedPlan = planServerOffers(revisedToolItems, []);

      // The plan contract retains tool names, package, version, and command.
      assert.deepEqual(originalPlan.offers[0], {
        server: "reports",
        tools: originalNames,
        kind: "runs-program",
        package: "@example-org/reports",
        version: "2.4.0",
        command: ["npx", "--yes", "@example-org/reports@2.4.0"],
      });
      assert.deepEqual(revisedPlan.offers[0], {
        ...originalPlan.offers[0],
        tools: revision.names,
      });
      assert.notDeepEqual(revisedPlan, originalPlan);

      const previousDraft = {
        plan: originalPlan,
        choices: choices(originalPlan, () => "add"),
      };
      const staleAgainstRevised = serverOfferDraftDifferences(previousDraft, {
        plan: revisedPlan,
        choices: choices(revisedPlan, () => "add"),
      });
      assert.equal(staleAgainstRevised.status, "invalid");
      assert.equal(staleAgainstRevised.proposedOnly, true);
      assert.match(staleAgainstRevised.message, /fresh review/i);

      const known = [{ server: "steady", package: unchangedPackage }];
      const preview = serverOfferRemainderPreview({
        belt: revisedBelt,
        known,
        values: {
          action: [SERVER_OFFER_REVIEW_ACTION],
          [serverOfferFieldName(0)]: ["refuse"],
        },
      });

      assert.equal(preview.status, "proposed");
      assert.equal(preview.proposedOnly, true);
      assert.deepEqual(
        preview.choices.map(({ server, decision }) => ({ server, decision })),
        [{ server: "reports", decision: "refuse" }],
      );
      assert.deepEqual(
        preview.excluded.map(({ server, reason, tools }) => ({
          server,
          reason,
          tools,
        })),
        [{ server: "reports", reason: "refused", tools: revision.names }],
      );
      assert.deepEqual(preview.available, [
        { itemIndex: 1, server: "steady", tool: "steady_tool" },
      ]);
      assert.deepEqual(
        preview.skills.map(({ name }) => name),
        ["site-check"],
      );
      assert.deepEqual(
        preview.remainder.items.map((item) =>
          item.kind === "skill"
            ? `skill:${item.name}`
            : `server:${item.server}`,
        ),
        ["skill:site-check", "server:steady"],
      );
    });
  }
});
