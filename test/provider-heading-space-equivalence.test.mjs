import test from "node:test";
import assert from "node:assert/strict";
import {
  beltApprovalView,
  hasFallbackLabelCollision,
  providerDisplayLabels,
  providerGroupKey,
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FALLBACK_LABEL = "Provider not known";

function collapseHtmlWhitespace(value) {
  return value
    .replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, "")
    .replace(/[ \t\n\f\r]+/g, " ");
}

const decision = (outcome, reason = `${outcome} reason`) => ({
  outcome,
  reason,
  requiresHumanApproval: outcome === "approval-required",
});

const makeItem = (id, provider, outcome = "approval-required", extra = {}) => ({
  id,
  kind: "skill",
  name: id,
  version: "v1.0.0",
  provider,
  trust: "Community",
  flags: [],
  decision: decision(outcome),
  ...extra,
});

const makeRequest = (requestId, items, belt = "Space equivalence belt") => ({
  requestId,
  belt,
  items,
});

function isElement(node) {
  return typeof node === "object" && node !== null && "tag" in node;
}

function textOf(node) {
  if (typeof node === "string") return node;
  if (!isElement(node)) return "";
  return node.children.map(textOf).join("");
}

function findElements(nodes, tag, out = []) {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (node.tag === tag) out.push(node);
    findElements(node.children, tag, out);
  }
  return out;
}

function findForms(nodes) {
  return findElements(nodes, "form").map((form) => {
    const values = {};
    for (const input of form.children) {
      if (
        isElement(input) &&
        input.tag === "input" &&
        input.attrs.type === "hidden" &&
        typeof input.attrs.name === "string" &&
        typeof input.attrs.value === "string"
      ) {
        values[input.attrs.name] ??= [];
        values[input.attrs.name].push(input.attrs.value);
      }
    }
    return { form, action: values.action?.[0] ?? null, values };
  });
}

function extractAskGroups(form) {
  const groups = [];
  let active = null;
  for (const child of form.children) {
    if (!isElement(child)) continue;
    if (child.tag === "h3") {
      active = { heading: textOf(child), sections: [] };
      groups.push(active);
    } else if (child.tag === "section" && active !== null) {
      active.sections.push(textOf(child));
    }
  }
  return groups;
}

function extractSectionRows(body, prefix) {
  const sections = [];
  let active = false;
  for (const node of body) {
    if (!isElement(node)) continue;
    if (node.tag === "h2") {
      active = textOf(node).startsWith(prefix);
      continue;
    }
    if (active && node.tag === "section") {
      sections.push(textOf(node));
    }
  }
  return sections;
}

function extractProviderLabel(sectionText) {
  const match = /^Provider: (.*?)skill: |^Provider: (.*?)tool: /.exec(
    sectionText,
  );
  assert.ok(match, `Expected provider label in section: ${sectionText}`);
  return match[1] ?? match[2];
}

function decodedHiddenItems(values) {
  return (values.item ?? []).map((encoded) => JSON.parse(encoded));
}

test("distinguishes three visually matching named providers and preserves metadata across order reversal", () => {
  const pExact = "Acme Tools";
  const pSpaces = "Acme  Tools";
  const pTab = "Acme\tTools";
  const pSuffixInUse = "Acme  Tools  2";

  const items = [
    makeItem("ask-exact", pExact, "approval-required", {
      name: "alpha-skill",
      version: "v1.1.0",
      trust: "Partner",
      flags: ["network-read"],
    }),
    makeItem("covered-spaces", pSpaces, "allowed", {
      name: "covered-skill",
      version: "v2.0.0",
      trust: "Verified",
      flags: [],
    }),
    makeItem("ask-spaces", pSpaces, "approval-required", {
      name: "beta-skill",
      version: "v1.2.0",
      trust: "Org curated",
      flags: ["writes-temp"],
    }),
    makeItem("blocked-tab", pTab, "paused", {
      kind: "tool",
      name: "paused_tool",
      version: "v3.0.0",
      trust: "Unverified",
      flags: ["flagged-scan"],
      decision: decision("paused", "Security review paused this tool."),
    }),
    makeItem("ask-tab", pTab, "approval-required", {
      name: "gamma-skill",
      version: "v1.3.0",
      trust: "Community",
      flags: ["external-api"],
    }),
    makeItem("ask-suffix", pSuffixInUse, "approval-required", {
      name: "delta-skill",
      version: "v4.0.0",
      trust: "Local",
      flags: ["env-access"],
    }),
  ];

  const forwardReq = makeRequest("req-forward", items);
  const reverseReq = makeRequest("req-reverse", [...items].reverse());

  const forwardLabels = providerDisplayLabels(forwardReq.items);
  const reverseLabels = providerDisplayLabels(reverseReq.items);

  assert.equal(hasFallbackLabelCollision(forwardReq.items), false);
  assert.deepEqual([...forwardLabels.entries()], [...reverseLabels.entries()]);

  const distinctProviders = [pExact, pSpaces, pTab, pSuffixInUse];
  const visibleCollapsed = distinctProviders.map((p) => {
    const label = forwardLabels.get(providerGroupKey(p));
    assert.ok(label, `Missing label for provider ${JSON.stringify(p)}`);
    return collapseHtmlWhitespace(label);
  });
  assert.equal(new Set(visibleCollapsed).size, distinctProviders.length);

  // Suffix "Acme Tools 2" is already occupied by pSuffixInUse after HTML collapsing.
  assert.equal(
    collapseHtmlWhitespace(forwardLabels.get(providerGroupKey(pSuffixInUse))),
    "Acme Tools 2",
  );
  assert.ok(!visibleCollapsed.slice(0, 3).includes("Acme Tools 2"));

  const forwardView = beltApprovalView(forwardReq, []);
  const reverseView = beltApprovalView(reverseReq, []);
  const forwardApprove = findForms(forwardView.body).find(
    (entry) => entry.action === "approve-belt",
  );
  const reverseApprove = findForms(reverseView.body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(forwardApprove);
  assert.ok(reverseApprove);

  const forwardGroups = extractAskGroups(forwardApprove.form);
  const reverseGroups = extractAskGroups(reverseApprove.form);
  assert.equal(forwardGroups.length, 4);
  assert.deepEqual(forwardGroups, reverseGroups);

  const collapsedHeadings = forwardGroups.map((group) =>
    collapseHtmlWhitespace(group.heading),
  );
  assert.equal(new Set(collapsedHeadings).size, 4);

  // Verify version, trust, and flags stay attached to each question row.
  const byItem = new Map(
    forwardGroups.flatMap((group) =>
      group.sections.map((section) => [group.heading, section]),
    ),
  );
  const exactLabel = forwardLabels.get(providerGroupKey(pExact));
  const spacesLabel = forwardLabels.get(providerGroupKey(pSpaces));
  const tabLabel = forwardLabels.get(providerGroupKey(pTab));
  const suffixLabel = forwardLabels.get(providerGroupKey(pSuffixInUse));

  assert.match(
    byItem.get(exactLabel),
    /skill: alpha-skill.*Version: v1\.1\.0.*Trust: Partner.*Flags: network-read/,
  );
  assert.match(
    byItem.get(spacesLabel),
    /skill: beta-skill.*Version: v1\.2\.0.*Trust: Org curated.*Flags: writes-temp/,
  );
  assert.match(
    byItem.get(tabLabel),
    /skill: gamma-skill.*Version: v1\.3\.0.*Trust: Community.*Flags: external-api/,
  );
  assert.match(
    byItem.get(suffixLabel),
    /skill: delta-skill.*Version: v4\.0\.0.*Trust: Local.*Flags: env-access/,
  );

  // Covered and blocked rows reuse the exact same disambiguated labels.
  const covered = extractSectionRows(forwardView.body, "Covered items:");
  assert.equal(covered.length, 1);
  assert.equal(extractProviderLabel(covered[0]), spacesLabel);
  assert.match(
    covered[0],
    /skill: covered-skill.*Version: v2\.0\.0.*Trust: Verified.*Flags: No flags/,
  );

  const blocked = extractSectionRows(forwardView.body, "Blocked items:");
  assert.equal(blocked.length, 1);
  assert.equal(extractProviderLabel(blocked[0]), tabLabel);
  assert.match(
    blocked[0],
    /tool: paused_tool.*Version: v3\.0\.0.*Trust: Unverified.*Flags: flagged-scan/,
  );

  // Only the intended new items appear in the approval question.
  const expectedAsk = sortForApproval(forwardReq.items).ask;
  assert.deepEqual(
    decodedHiddenItems(forwardApprove.values),
    expectedAsk.map(({ id, version }) => [id, version]),
  );
  assert.equal(
    decodedHiddenItems(forwardApprove.values).some(
      ([id]) => id === "covered-spaces" || id === "blocked-tab",
    ),
    false,
  );
  assert.deepEqual(readBeltApproval(forwardApprove.values, forwardReq), {
    ok: true,
    approved: expectedAsk.map(({ id, version }) => ({ id, version })),
  });
  assert.equal(
    readBeltApproval(
      {
        request: [forwardReq.requestId],
        item: [
          ...forwardApprove.values.item,
          JSON.stringify(["covered-spaces", "v2.0.0"]),
        ],
      },
      forwardReq,
    ).ok,
    false,
  );

  const html = renderNodes(forwardView.body);
  for (const label of [exactLabel, spacesLabel, tabLabel, suffixLabel]) {
    assert.ok(html.includes(`<h3>${label}</h3>`));
  }
});

test("disambiguates named providers resembling the unknown fallback after HTML whitespace collapsing", () => {
  const pSpaces = "Provider  not\tknown";
  const pPadded = ` ${FALLBACK_LABEL} `;
  const pGenerated = `${FALLBACK_LABEL}  (named provider)`;

  const items = [
    makeItem("ask-spaces-fallback", pSpaces, "approval-required", {
      name: "spaces-skill",
      version: "v1.0.1",
      trust: "Org curated",
      flags: ["flag-spaces"],
    }),
    makeItem("ask-padded-fallback", pPadded, "approval-required", {
      name: "padded-skill",
      version: "v1.0.2",
      trust: "Partner",
      flags: ["flag-padded"],
    }),
    makeItem("ask-generated-collision", pGenerated, "approval-required", {
      name: "generated-skill",
      version: "v1.0.3",
      trust: "Local",
      flags: ["flag-generated"],
    }),
    makeItem("covered-padded-fallback", pPadded, "allowed", {
      name: "covered-padded-skill",
      version: "v2.0.1",
      trust: "Verified",
      flags: [],
    }),
    makeItem("blocked-unknown", null, "paused", {
      kind: "tool",
      name: "blocked_unknown_tool",
      version: "v3.0.1",
      trust: "Unverified",
      flags: ["no-signature"],
      decision: decision("paused", "Paused pending review."),
    }),
    makeItem("ask-unknown", null, "approval-required", {
      name: "unknown-skill",
      version: "v0.9.0",
      trust: "Unverified",
      flags: ["unknown-publisher"],
    }),
  ];

  const forwardReq = makeRequest("req-fallback-fwd", items);
  const reverseReq = makeRequest("req-fallback-rev", [...items].reverse());

  assert.equal(hasFallbackLabelCollision(forwardReq.items), true);
  assert.equal(hasFallbackLabelCollision(reverseReq.items), true);

  const forwardLabels = providerDisplayLabels(forwardReq.items);
  const reverseLabels = providerDisplayLabels(reverseReq.items);
  assert.deepEqual([...forwardLabels.entries()], [...reverseLabels.entries()]);

  const keys = [
    providerGroupKey(pSpaces),
    providerGroupKey(pPadded),
    providerGroupKey(pGenerated),
    providerGroupKey(null),
  ];
  const collapsedLabels = keys.map((key) =>
    collapseHtmlWhitespace(forwardLabels.get(key) ?? ""),
  );
  assert.equal(new Set(collapsedLabels).size, keys.length);

  // Unknown publisher stays distinct from named providers resembling fallback.
  assert.equal(
    collapseHtmlWhitespace(forwardLabels.get(providerGroupKey(null))),
    `${FALLBACK_LABEL} (unknown publisher)`,
  );

  const forwardView = beltApprovalView(forwardReq, []);
  const reverseView = beltApprovalView(reverseReq, []);
  const forwardApprove = findForms(forwardView.body).find(
    (entry) => entry.action === "approve-belt",
  );
  const reverseApprove = findForms(reverseView.body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(forwardApprove);
  assert.ok(reverseApprove);

  const forwardGroups = extractAskGroups(forwardApprove.form);
  const reverseGroups = extractAskGroups(reverseApprove.form);
  assert.equal(forwardGroups.length, 4);
  assert.deepEqual(forwardGroups, reverseGroups);

  const headingCollapsed = forwardGroups.map((group) =>
    collapseHtmlWhitespace(group.heading),
  );
  assert.equal(new Set(headingCollapsed).size, 4);

  const covered = extractSectionRows(forwardView.body, "Covered items:");
  assert.equal(covered.length, 1);
  assert.equal(
    extractProviderLabel(covered[0]),
    forwardLabels.get(providerGroupKey(pPadded)),
  );
  assert.match(
    covered[0],
    /skill: covered-padded-skill.*Version: v2\.0\.1.*Trust: Verified.*Flags: No flags/,
  );

  const blocked = extractSectionRows(forwardView.body, "Blocked items:");
  assert.equal(blocked.length, 1);
  assert.equal(
    extractProviderLabel(blocked[0]),
    forwardLabels.get(providerGroupKey(null)),
  );
  assert.match(
    blocked[0],
    /tool: blocked_unknown_tool.*Version: v3\.0\.1.*Trust: Unverified.*Flags: no-signature/,
  );

  const expectedAsk = sortForApproval(forwardReq.items).ask;
  assert.deepEqual(
    decodedHiddenItems(forwardApprove.values),
    expectedAsk.map(({ id, version }) => [id, version]),
  );
  assert.deepEqual(readBeltApproval(forwardApprove.values, forwardReq), {
    ok: true,
    approved: expectedAsk.map(({ id, version }) => ({ id, version })),
  });
  assert.equal(
    readBeltApproval(
      {
        request: [forwardReq.requestId],
        item: [
          ...forwardApprove.values.item,
          JSON.stringify(["blocked-unknown", "v3.0.1"]),
        ],
      },
      forwardReq,
    ).ok,
    false,
  );
});
