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

const decision = (outcome, reason = `${outcome} reason`) => ({
  outcome,
  reason,
  requiresHumanApproval: false,
});

const item = (id, provider, outcome = "approval-required", extra = {}) => ({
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

const request = (requestId, items, belt = "Synthetic review belt") => ({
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

function extractCoveredSections(body) {
  const sections = [];
  let inCovered = false;
  for (const node of body) {
    if (!isElement(node)) continue;
    if (node.tag === "h2") {
      inCovered = textOf(node).startsWith("Covered items:");
      continue;
    }
    if (inCovered && node.tag === "section") {
      sections.push(textOf(node));
    }
  }
  return sections;
}

function decodedItemIds(values) {
  return (values.item ?? []).map((encoded) => JSON.parse(encoded));
}

function initialItems() {
  return [
    item("resolved-1", FALLBACK_LABEL, "allowed", {
      kind: "skill",
      name: "already-approved-skill",
      version: "v1.0.0",
      trust: "Local",
      flags: [],
      decision: decision("allowed", "Approved earlier"),
    }),
    item("tool-b", FALLBACK_LABEL, "approval-required", {
      kind: "tool",
      name: "search_docs",
      version: "v1.2.0",
      trust: "Org curated",
      flags: ["network-read"],
      origin: { kind: "tool", server: "mcp-beta.example" },
    }),
    item("tool-a", FALLBACK_LABEL, "approval-required", {
      kind: "tool",
      name: "search_docs",
      version: "v1.2.0",
      trust: "Community",
      flags: ["external-api"],
      origin: { kind: "tool", server: "mcp-alpha.example" },
    }),
    item("skill-named-1", FALLBACK_LABEL, "approval-required", {
      kind: "skill",
      name: "lint-helper",
      version: "v2.0.0",
      trust: "Org curated",
      flags: ["writes-temp"],
    }),
    item("tool-unknown-1", null, "approval-required", {
      kind: "tool",
      name: "lookup-entry",
      version: "v3.1.0",
      trust: "Unverified",
      flags: ["file-read", "env-access"],
      origin: { kind: "tool", server: "mcp-unknown.example" },
    }),
    item("skill-unknown-1", null, "approval-required", {
      kind: "skill",
      name: "notes-helper",
      version: "v0.9.0",
      trust: "Community",
      flags: [],
    }),
  ];
}

test("disambiguates colliding provider and unknown fallback labels with duplicate tool names", () => {
  const current = request("req-initial", initialItems());
  assert.equal(hasFallbackLabelCollision(current.items), true);

  const labels = providerDisplayLabels(current.items);
  assert.equal(
    labels.get(providerGroupKey(FALLBACK_LABEL)),
    "Provider not known (named provider)",
  );
  assert.equal(
    labels.get(providerGroupKey(null)),
    "Provider not known (unknown publisher)",
  );

  const view = beltApprovalView(current, [
    { tag: "select", attrs: { name: "duration" }, children: [] },
  ]);
  assert.equal(view.announcement, "5 items need approval.");

  const forms = findForms(view.body);
  assert.equal(forms.length, 2);
  const approveForm = forms.find((entry) => entry.action === "approve-belt");
  const refuseForm = forms.find((entry) => entry.action === "refuse-belt");
  assert.ok(approveForm);
  assert.ok(refuseForm);

  const groups = extractAskGroups(approveForm.form);
  assert.deepEqual(
    groups.map((group) => group.heading),
    [
      "Provider not known (named provider)",
      "Provider not known (unknown publisher)",
    ],
  );

  // Named colliding provider group: lint-helper, then both search_docs tools disambiguated by server
  assert.equal(groups[0].sections.length, 3);
  assert.match(
    groups[0].sections[0],
    /skill: lint-helper.*Version: v2\.0\.0.*Trust: Org curated.*Flags: writes-temp/,
  );
  assert.match(
    groups[0].sections[1],
    /tool: search_docs.*Server: mcp-alpha\.example.*Version: v1\.2\.0.*Trust: Community.*Flags: external-api/,
  );
  assert.match(
    groups[0].sections[2],
    /tool: search_docs.*Server: mcp-beta\.example.*Version: v1\.2\.0.*Trust: Org curated.*Flags: network-read/,
  );

  // Unknown publisher group: lookup-entry and notes-helper
  assert.equal(groups[1].sections.length, 2);
  assert.match(
    groups[1].sections[0],
    /tool: lookup-entry.*Version: v3\.1\.0.*Trust: Unverified.*Flags: file-read, env-access/,
  );
  assert.match(
    groups[1].sections[1],
    /skill: notes-helper.*Version: v0\.9\.0.*Trust: Community.*Flags: No flags/,
  );

  // Already resolved row has no active question
  const coveredSections = extractCoveredSections(view.body);
  assert.equal(coveredSections.length, 1);
  assert.match(
    coveredSections[0],
    /Provider: Provider not known \(named provider\).*already-approved-skill.*Version: v1\.0\.0.*Trust: Local.*Flags: No flags/,
  );
  assert.deepEqual(decodedItemIds(approveForm.values), [
    ["skill-named-1", "v2.0.0"],
    ["tool-a", "v1.2.0"],
    ["tool-b", "v1.2.0"],
    ["tool-unknown-1", "v3.1.0"],
    ["skill-unknown-1", "v0.9.0"],
  ]);

  // Round trip exact rendered form fields through readBeltApproval
  assert.deepEqual(readBeltApproval(approveForm.values, current), {
    ok: true,
    approved: [
      { id: "skill-named-1", version: "v2.0.0" },
      { id: "tool-a", version: "v1.2.0" },
      { id: "tool-b", version: "v1.2.0" },
      { id: "tool-unknown-1", version: "v3.1.0" },
      { id: "skill-unknown-1", version: "v0.9.0" },
    ],
  });

  // Rendered HTML includes both distinct headings and excludes resolved item from hidden inputs
  const html = renderNodes(view.body);
  assert.match(html, /<h3>Provider not known \(named provider\)<\/h3>/);
  assert.match(html, /<h3>Provider not known \(unknown publisher\)<\/h3>/);
  assert.match(html, /<h2>Covered items: 1<\/h2>/);
  assert.match(html, /<h2>Items needing approval: 5<\/h2>/);
  assert.doesNotMatch(html, /name="item" value="\[&quot;resolved-1/);
});

test("regroups after one item gets a provider and another no longer needs review", () => {
  const before = request("req-1", initialItems());
  const beforeForm = findForms(beltApprovalView(before, []).body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(beforeForm);

  const afterItems = before.items.map((entry) => {
    if (entry.id === "tool-unknown-1") {
      return { ...entry, provider: "Acme Tools" };
    }
    if (entry.id === "skill-named-1") {
      return {
        ...entry,
        decision: decision("allowed", "Approved earlier"),
      };
    }
    return entry;
  });
  const after = request("req-1", afterItems);
  const afterView = beltApprovalView(after, []);
  assert.equal(afterView.announcement, "4 items need approval.");

  const afterForms = findForms(afterView.body);
  const approveForm = afterForms.find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(approveForm);

  const groups = extractAskGroups(approveForm.form);
  assert.deepEqual(
    groups.map((group) => group.heading),
    [
      "Acme Tools",
      "Provider not known (named provider)",
      "Provider not known (unknown publisher)",
    ],
  );

  // tool-unknown-1 moved into Acme Tools with metadata intact
  assert.equal(groups[0].sections.length, 1);
  assert.match(
    groups[0].sections[0],
    /tool: lookup-entry.*Version: v3\.1\.0.*Trust: Unverified.*Flags: file-read, env-access/,
  );

  // Both identically named tools stay under the named colliding provider with distinct servers
  assert.equal(groups[1].sections.length, 2);
  assert.match(
    groups[1].sections[0],
    /tool: search_docs.*Server: mcp-alpha\.example.*Version: v1\.2\.0.*Trust: Community.*Flags: external-api/,
  );
  assert.match(
    groups[1].sections[1],
    /tool: search_docs.*Server: mcp-beta\.example.*Version: v1\.2\.0.*Trust: Org curated.*Flags: network-read/,
  );

  // notes-helper remains under unknown publisher
  assert.equal(groups[2].sections.length, 1);
  assert.match(
    groups[2].sections[0],
    /skill: notes-helper.*Version: v0\.9\.0.*Trust: Community.*Flags: No flags/,
  );

  // skill-named-1 moved to covered items alongside resolved-1 and has no active question
  const covered = extractCoveredSections(afterView.body);
  assert.equal(covered.length, 2);
  assert.match(covered[0], /already-approved-skill.*Version: v1\.0\.0/);
  assert.match(
    covered[1],
    /Provider: Provider not known \(named provider\).*lint-helper.*Version: v2\.0\.0.*Trust: Org curated.*Flags: writes-temp/,
  );

  // Form hidden values round trip cleanly for the remaining 4 ask items
  assert.deepEqual(decodedItemIds(approveForm.values), [
    ["tool-unknown-1", "v3.1.0"],
    ["tool-a", "v1.2.0"],
    ["tool-b", "v1.2.0"],
    ["skill-unknown-1", "v0.9.0"],
  ]);
  assert.deepEqual(readBeltApproval(approveForm.values, after), {
    ok: true,
    approved: [
      { id: "tool-unknown-1", version: "v3.1.0" },
      { id: "tool-a", version: "v1.2.0" },
      { id: "tool-b", version: "v1.2.0" },
      { id: "skill-unknown-1", version: "v0.9.0" },
    ],
  });

  // Stale form values from before regrouping are refused even with the same requestId
  assert.deepEqual(readBeltApproval(beforeForm.values, after), {
    ok: false,
    message: "The list changed and must be read again.",
  });
});

test("separates identically named tools when one receives provider information and clears fallback collision when none remain", () => {
  const split = request("req-split", [
    item("tool-a", "Alpha Server Corp", "approval-required", {
      kind: "tool",
      name: "search_docs",
      version: "v1.2.0",
      trust: "Community",
      flags: ["external-api"],
      origin: { kind: "tool", server: "mcp-alpha.example" },
    }),
    item("tool-b", "Beta Server Corp", "approval-required", {
      kind: "tool",
      name: "search_docs",
      version: "v1.2.0",
      trust: "Org curated",
      flags: ["network-read"],
      origin: { kind: "tool", server: "mcp-beta.example" },
    }),
    item("skill-unknown-1", null, "approval-required", {
      kind: "skill",
      name: "notes-helper",
      version: "v0.9.0",
      trust: "Community",
      flags: [],
    }),
  ]);

  assert.equal(hasFallbackLabelCollision(split.items), false);
  const view = beltApprovalView(split, []);
  const approveForm = findForms(view.body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(approveForm);

  const groups = extractAskGroups(approveForm.form);
  assert.deepEqual(
    groups.map((group) => group.heading),
    ["Alpha Server Corp", "Beta Server Corp", "Provider not known"],
  );
  assert.equal(groups[0].sections.length, 1);
  assert.match(groups[0].sections[0], /tool: search_docs.*v1\.2\.0/);
  assert.equal(groups[1].sections.length, 1);
  assert.match(groups[1].sections[0], /tool: search_docs.*v1\.2\.0/);
  assert.equal(groups[2].sections.length, 1);
  assert.match(groups[2].sections[0], /skill: notes-helper.*v0\.9\.0/);

  assert.deepEqual(readBeltApproval(approveForm.values, split), {
    ok: true,
    approved: sortForApproval(split.items).ask.map(({ id, version }) => ({
      id,
      version,
    })),
  });
});

test("omits approval form when every item is already resolved and rejects stale submissions", () => {
  const stale = request("req-done", initialItems());
  const staleForm = findForms(beltApprovalView(stale, []).body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(staleForm);

  const resolved = request(
    "req-done",
    stale.items.map((entry) => ({
      ...entry,
      decision: decision("allowed", "Approved earlier"),
    })),
  );
  const view = beltApprovalView(resolved, []);
  assert.equal(view.announcement, null);

  const forms = findForms(view.body);
  assert.equal(
    forms.some((entry) => entry.action === "approve-belt"),
    false,
  );
  assert.equal(
    forms.some((entry) => entry.action === "refuse-belt"),
    true,
  );
  assert.equal(extractCoveredSections(view.body).length, resolved.items.length);
  assert.deepEqual(readBeltApproval(staleForm.values, resolved), {
    ok: false,
    message: "The list changed and must be read again.",
  });
});

test("avoids colliding with generated disambiguation labels", () => {
  const current = request("req-suffix", [
    item("named-plain", FALLBACK_LABEL, "approval-required"),
    item(
      "named-colliding",
      "Provider not known (named provider)",
      "approval-required",
    ),
    item("unknown-item", null, "approval-required"),
  ]);
  const view = beltApprovalView(current, []);
  const approveForm = findForms(view.body).find(
    (entry) => entry.action === "approve-belt",
  );
  assert.ok(approveForm);

  const headings = extractAskGroups(approveForm.form).map(
    (group) => group.heading,
  );
  assert.equal(new Set(headings).size, 3);
  assert.deepEqual(headings, [
    "Provider not known (named provider) 2",
    "Provider not known (named provider)",
    "Provider not known (unknown publisher)",
  ]);
  assert.deepEqual(readBeltApproval(approveForm.values, current), {
    ok: true,
    approved: [
      { id: "named-plain", version: "v1.0.0" },
      { id: "named-colliding", version: "v1.0.0" },
      { id: "unknown-item", version: "v1.0.0" },
    ],
  });
});
