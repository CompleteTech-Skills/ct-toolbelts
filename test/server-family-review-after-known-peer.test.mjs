import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";
import { serverOfferVersionFamilies } from "../packages/picker/src/server-offer-version-families.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function skillItem(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function packageServer(server, spec, ...tools) {
  return {
    kind: "tool",
    server,
    package: spec,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function addressServer(server, url, ...tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function addresslessServer(server, ...tools) {
  return {
    kind: "tool",
    server,
    tools: tools.map((name) => ({ name, fingerprint })),
  };
}

function nodeText(node) {
  return typeof node === "string" ? node : node.children.map(nodeText).join("");
}

function extractTables(view) {
  return view.children
    .filter((node) => node.tag === "section")
    .flatMap((section) => {
      const table = section.children.find((node) => node.tag === "table");
      if (!table) return [];
      const body = table.children.find((node) => node.tag === "tbody");
      return [
        {
          heading: nodeText(section.children[0]),
          rows: body.children.map((row) => row.children.map(nodeText)),
        },
      ];
    });
}

function extractBlocked(view) {
  const section = view.children.find(
    (node) =>
      node.tag === "section" &&
      nodeText(node.children[0]) === "Blocked servers",
  );
  return section ? nodeText(section) : "";
}

function buildValuesForPlan(plan, intentByServer) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, offer] of plan.offers.entries()) {
    const decision = intentByServer.get(offer.server);
    if (decision === "add" || decision === "refuse") {
      values[serverOfferFieldName(index)] = [decision];
    }
  }
  return values;
}

function sampleBelt() {
  return {
    format_version: 1,
    name: "family-review-belt",
    version: "1.0.0",
    description: "Mixed package family, remote address, and addressless server",
    tasks: ["review missing servers"],
    items: [
      skillItem("site-check"),
      packageServer("baseline", "npm:@example-org/baseline@1.0.0", "base_read"),
      packageServer(
        "family-v1",
        "npm:@example-org/maps@1.0.0",
        "draw_map",
        "read_layer",
      ),
      addressServer(
        "remote-status",
        "https://status.example.org/mcp",
        "check_status",
      ),
      packageServer(
        "family-v2",
        "npm:@example-org/maps@2.0.0",
        "route_path",
        "export_map",
      ),
      addresslessServer("missing-origin", "orphan_tool"),
      packageServer(
        "family-v3",
        "npm:@example-org/maps@3.0.0-rc.1+build.4",
        "preview_tile",
      ),
    ],
  };
}

function toolItemsOf(belt) {
  return belt.items.filter((item) => item.kind === "tool");
}

test("family comparison and remainder preview match fresh plans after a peer becomes known", () => {
  const belt = sampleBelt();
  const originalBelt = structuredClone(belt);
  const tools = toolItemsOf(belt);

  const intent = new Map([
    ["family-v1", "unanswered"],
    ["remote-status", "unanswered"],
    ["family-v2", "refuse"],
    ["family-v3", "add"],
  ]);

  // First inventory: only baseline is known.
  const knownBefore = [
    { server: "baseline", package: "npm:@example-org/baseline@1.0.0" },
  ];
  const planBefore = planServerOffers(tools, knownBefore);
  assert.deepEqual(planBefore.present, ["baseline"]);
  assert.deepEqual(
    planBefore.offers.map((offer) => offer.server),
    ["family-v1", "remote-status", "family-v2", "family-v3"],
  );
  assert.deepEqual(planBefore.blocked, [
    { server: "missing-origin", reason: "no-address" },
  ]);

  const planBeforeSnapshot = structuredClone(planBefore);
  const familiesBefore = serverOfferVersionFamilies(planBefore);
  assert.deepEqual(planBefore, planBeforeSnapshot);
  assert.deepEqual(extractTables(familiesBefore), [
    {
      heading: "npm:@example-org/maps",
      rows: [
        [
          "1. family-v1",
          "1.0.0",
          "npx --yes @example-org/maps@1.0.0",
          "draw_map, read_layer",
        ],
        [
          "3. family-v2",
          "2.0.0",
          "npx --yes @example-org/maps@2.0.0",
          "route_path, export_map",
        ],
        [
          "4. family-v3",
          "3.0.0-rc.1+build.4",
          "npx --yes @example-org/maps@3.0.0-rc.1+build.4",
          "preview_tile",
        ],
      ],
    },
    {
      heading: "HTTPS addresses",
      rows: [
        ["2. remote-status", "https://status.example.org/mcp", "check_status"],
      ],
    },
  ]);
  const blockedBefore = extractBlocked(familiesBefore);
  assert.match(blockedBefore, /missing-origin.*No address or package/i);
  assert.doesNotMatch(blockedBefore, /orphan_tool|npx|https:/);

  const valuesBefore = buildValuesForPlan(planBefore, intent);
  assert.deepEqual(valuesBefore, {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(2)]: ["refuse"],
    [serverOfferFieldName(3)]: ["add"],
  });
  const previewBefore = serverOfferRemainderPreview({
    belt,
    known: knownBefore,
    values: valuesBefore,
  });
  assert.equal(previewBefore.status, "proposed");
  assert.equal(previewBefore.proposedOnly, true);
  assert.deepEqual(
    previewBefore.choices.map((c) => ({
      index: c.index,
      server: c.server,
      decision: c.decision,
    })),
    [
      { index: 0, server: "family-v1", decision: "unanswered" },
      { index: 1, server: "remote-status", decision: "unanswered" },
      { index: 2, server: "family-v2", decision: "refuse" },
      { index: 3, server: "family-v3", decision: "add" },
    ],
  );
  assert.deepEqual(previewBefore.available, [
    { itemIndex: 1, server: "baseline", tool: "base_read" },
  ]);
  assert.deepEqual(
    previewBefore.pending.map((p) => ({
      server: p.server,
      status: p.status,
      tools: p.tools,
    })),
    [
      {
        server: "family-v1",
        status: "unanswered",
        tools: ["draw_map", "read_layer"],
      },
      {
        server: "remote-status",
        status: "unanswered",
        tools: ["check_status"],
      },
    ],
  );
  assert.deepEqual(
    previewBefore.excluded.map((e) => ({
      server: e.server,
      reason: e.reason,
      tools: e.tools,
    })),
    [
      {
        server: "family-v2",
        reason: "refused",
        tools: ["route_path", "export_map"],
      },
      {
        server: "missing-origin",
        reason: "no-address",
        tools: ["orphan_tool"],
      },
    ],
  );
  assert.deepEqual(
    previewBefore.needsSetup.map((s) => ({
      server: s.server,
      status: s.status,
      installed: s.installed,
      version: s.offer.kind === "runs-program" ? s.offer.version : null,
      tools: s.tools,
    })),
    [
      {
        server: "family-v3",
        status: "needs-setup",
        installed: false,
        version: "3.0.0-rc.1+build.4",
        tools: ["preview_tile"],
      },
    ],
  );

  // Second inventory: family-v1 becomes known, renumbering remaining offers.
  const knownAfter = [
    ...knownBefore,
    { server: "family-v1", package: "npm:@example-org/maps@1.0.0" },
  ];
  const planAfter = planServerOffers(tools, knownAfter);
  assert.deepEqual(planAfter.present, ["baseline", "family-v1"]);
  assert.deepEqual(
    planAfter.offers.map((offer) => offer.server),
    ["remote-status", "family-v2", "family-v3"],
  );
  assert.deepEqual(planAfter.blocked, [
    { server: "missing-origin", reason: "no-address" },
  ]);

  const planAfterSnapshot = structuredClone(planAfter);
  const familiesAfter = serverOfferVersionFamilies(planAfter);
  assert.deepEqual(planAfter, planAfterSnapshot);
  assert.deepEqual(extractTables(familiesAfter), [
    {
      heading: "npm:@example-org/maps",
      rows: [
        [
          "2. family-v2",
          "2.0.0",
          "npx --yes @example-org/maps@2.0.0",
          "route_path, export_map",
        ],
        [
          "3. family-v3",
          "3.0.0-rc.1+build.4",
          "npx --yes @example-org/maps@3.0.0-rc.1+build.4",
          "preview_tile",
        ],
      ],
    },
    {
      heading: "HTTPS addresses",
      rows: [
        ["1. remote-status", "https://status.example.org/mcp", "check_status"],
      ],
    },
  ]);
  const familiesAfterHtml = renderNodes([familiesAfter]);
  assert.doesNotMatch(familiesAfterHtml, /family-v1|1\.0\.0|draw_map/);
  assert.doesNotMatch(
    familiesAfterHtml,
    /recommended|preferred|latest|<form|<input|<button|<select/i,
  );
  assert.match(familiesAfterHtml, /runs no commands and contacts no servers/i);
  const blockedAfter = extractBlocked(familiesAfter);
  assert.match(blockedAfter, /missing-origin.*No address or package/i);
  assert.doesNotMatch(blockedAfter, /orphan_tool|npx|https:/);

  // Rebuild proposed answers using the refreshed plan's offer numbers.
  const valuesAfter = buildValuesForPlan(planAfter, intent);
  assert.deepEqual(valuesAfter, {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(1)]: ["refuse"],
    [serverOfferFieldName(2)]: ["add"],
  });
  const previewAfter = serverOfferRemainderPreview({
    belt,
    known: knownAfter,
    values: valuesAfter,
  });
  assert.equal(previewAfter.status, "proposed");
  assert.equal(previewAfter.proposedOnly, true);
  assert.equal(previewAfter.emptyRemainder, false);

  // Verify every rebuilt choice still matches the exact plan offer and source identity.
  assert.deepEqual(
    previewAfter.choices,
    planAfter.offers.map((offer, index) => ({
      index,
      server: offer.server,
      kind: offer.kind,
      source: serverOfferSourceIdentity(offer),
      decision: intent.get(offer.server),
    })),
  );

  // Known tools (baseline and newly known family-v1) and skills remain represented.
  assert.deepEqual(
    previewAfter.skills.map((skill) => skill.name),
    ["site-check"],
  );
  assert.deepEqual(previewAfter.available, [
    { itemIndex: 1, server: "baseline", tool: "base_read" },
    { itemIndex: 2, server: "family-v1", tool: "draw_map" },
    { itemIndex: 2, server: "family-v1", tool: "read_layer" },
  ]);
  assert.deepEqual(
    previewAfter.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:site-check", "server:baseline", "server:family-v1"],
  );

  // Unanswered address offer remains distinct from refused and blocked servers.
  assert.deepEqual(
    previewAfter.pending.map((p) => ({
      itemIndex: p.itemIndex,
      server: p.server,
      status: p.status,
      tools: p.tools,
    })),
    [
      {
        itemIndex: 3,
        server: "remote-status",
        status: "unanswered",
        tools: ["check_status"],
      },
    ],
  );
  assert.deepEqual(
    previewAfter.excluded.map((e) => ({
      itemIndex: e.itemIndex,
      server: e.server,
      reason: e.reason,
      tools: e.tools,
    })),
    [
      {
        itemIndex: 4,
        server: "family-v2",
        reason: "refused",
        tools: ["route_path", "export_map"],
      },
      {
        itemIndex: 5,
        server: "missing-origin",
        reason: "no-address",
        tools: ["orphan_tool"],
      },
    ],
  );
  assert.deepEqual(
    previewAfter.needsSetup.map((s) => ({
      itemIndex: s.itemIndex,
      server: s.server,
      status: s.status,
      installed: s.installed,
      version: s.offer.kind === "runs-program" ? s.offer.version : null,
      tools: s.tools,
    })),
    [
      {
        itemIndex: 6,
        server: "family-v3",
        status: "needs-setup",
        installed: false,
        version: "3.0.0-rc.1+build.4",
        tools: ["preview_tile"],
      },
    ],
  );

  const pageHtml = renderPage(previewAfter.view);
  assert.match(
    pageHtml,
    /Preview only\. No server is installed, started, contacted, or saved\./,
  );
  assert.match(pageHtml, /Waiting for an answer/);
  assert.match(pageHtml, /check_status/);
  assert.match(pageHtml, /route_path/);
  assert.match(pageHtml, /export_map/);
  assert.match(pageHtml, /orphan_tool/);
  assert.match(pageHtml, /preview_tile/);
  assert.match(pageHtml, /draw_map/);
  assert.match(pageHtml, /read_layer/);

  // Every step stays read-only with no mutation of inputs.
  assert.deepEqual(belt, originalBelt);
});

test("rebuilding answers from offer intent avoids applying shifted indices to the wrong server", () => {
  const belt = sampleBelt();
  const originalBelt = structuredClone(belt);
  const tools = toolItemsOf(belt);

  const knownAfter = [
    { server: "baseline", package: "npm:@example-org/baseline@1.0.0" },
    { server: "family-v1", package: "npm:@example-org/maps@1.0.0" },
  ];
  const planAfter = planServerOffers(tools, knownAfter);

  // Stale form values from the initial 4-offer plan would put "refuse" on
  // offer-2 (now family-v3) instead of family-v2, and silently drop offer-3.
  const staleValues = {
    action: [SERVER_OFFER_REVIEW_ACTION],
    [serverOfferFieldName(2)]: ["refuse"],
    [serverOfferFieldName(3)]: ["add"],
  };
  const stalePreview = serverOfferRemainderPreview({
    belt,
    known: knownAfter,
    values: staleValues,
  });
  assert.equal(stalePreview.status, "proposed");
  assert.deepEqual(
    stalePreview.excluded.map((e) => e.server),
    ["missing-origin", "family-v3"],
  );
  assert.deepEqual(
    stalePreview.pending.map((p) => p.server),
    ["remote-status", "family-v2"],
  );

  // Rebuilding against the current plan restores the intended targets.
  const intent = new Map([
    ["remote-status", "unanswered"],
    ["family-v2", "refuse"],
    ["family-v3", "add"],
  ]);
  const rebuiltPreview = serverOfferRemainderPreview({
    belt,
    known: knownAfter,
    values: buildValuesForPlan(planAfter, intent),
  });
  assert.equal(rebuiltPreview.status, "proposed");
  assert.deepEqual(
    rebuiltPreview.excluded.map((e) => ({
      server: e.server,
      reason: e.reason,
      tools: e.tools,
    })),
    [
      {
        server: "family-v2",
        reason: "refused",
        tools: ["route_path", "export_map"],
      },
      {
        server: "missing-origin",
        reason: "no-address",
        tools: ["orphan_tool"],
      },
    ],
  );
  assert.deepEqual(
    rebuiltPreview.pending.map((p) => ({
      server: p.server,
      tools: p.tools,
    })),
    [{ server: "remote-status", tools: ["check_status"] }],
  );
  assert.deepEqual(
    rebuiltPreview.needsSetup.map((s) => ({
      server: s.server,
      version: s.offer.kind === "runs-program" ? s.offer.version : null,
      tools: s.tools,
    })),
    [
      {
        server: "family-v3",
        version: "3.0.0-rc.1+build.4",
        tools: ["preview_tile"],
      },
    ],
  );
  assert.deepEqual(belt, originalBelt);
});
