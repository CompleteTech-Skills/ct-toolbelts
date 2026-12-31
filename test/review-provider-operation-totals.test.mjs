import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { compareBeltReviewOperationDifferences } from "../packages/picker/src/belt-review-operation-differences.ts";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ALPHA_PROVIDER = "Alpha Guild";
const BETA_PROVIDER = "Beta Foundry";
const ALPHA_REPO = "github.com/example-org/alpha-skills";
const BETA_SERVER = "beta-server";

const commit = (ch) => ch.repeat(40);
const fingerprint = (ch) => `sha256:${ch.repeat(64)}`;
const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function unescapeHtml(text) {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function approvalForm(html) {
  const forms = [...html.matchAll(/<form [^>]*>(.*?)<\/form>/gs)]
    .map(([, body]) => body)
    .filter((body) => body.includes('name="action" value="approve-belt"'));
  assert.equal(forms.length, 1);
  const values = { request: [], item: [] };
  for (const [, name, encoded] of forms[0].matchAll(
    /<input type="hidden" name="(request|item)" value="([^"]*)">/g,
  )) {
    values[name].push(unescapeHtml(encoded));
  }
  return deepFreeze(values);
}

function hiddenItems(html) {
  return approvalForm(html).item.map((value) => JSON.parse(value));
}

function askHeadings(html) {
  return [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(([, text]) =>
    unescapeHtml(text),
  );
}

function sectionHtmlFor(html, heading) {
  const marker = `<h2>${heading}</h2>`;
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `missing section heading: ${heading}`);
  const next = html.indexOf("<h2>", start + marker.length);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

function providerOf(progress, provider) {
  const group = progress.providers.find((entry) => entry.provider === provider);
  assert.ok(group, `missing provider group: ${provider}`);
  return group;
}

const MEMBERS = deepFreeze([
  {
    key: "alphaDownloadOnly",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "fetch-notes",
    identity: skillId(ALPHA_REPO, "skills/fetch-notes"),
    version: commit("1"),
    trust: "Verified publisher",
    flags: ["network"],
    modes: { download: "ask", load: "allowed" },
  },
  {
    key: "alphaLoadOnly",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "run-checks",
    identity: skillId(ALPHA_REPO, "skills/run-checks"),
    version: commit("2"),
    trust: "Community verified",
    flags: ["exec"],
    modes: { download: "allowed", load: "ask" },
  },
  {
    key: "alphaBoth",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "sync-index",
    identity: skillId(ALPHA_REPO, "skills/sync-index"),
    version: commit("3"),
    trust: "Listed without check",
    flags: ["network", "filesystem"],
    modes: { download: "ask", load: "ask" },
  },
  {
    key: "alphaCovered",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "format-docs",
    identity: skillId(ALPHA_REPO, "skills/format-docs"),
    version: commit("4"),
    trust: "Verified publisher",
    flags: [],
    modes: { download: "allowed", load: "allowed" },
  },
  {
    key: "alphaPaused",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "legacy-sync",
    identity: skillId(ALPHA_REPO, "skills/legacy-sync"),
    version: commit("5"),
    trust: "Unverified author",
    flags: ["deprecated"],
    modes: { download: "paused", load: "paused" },
  },
  {
    key: "betaToolAsk",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "inspect_tree",
    identity: toolId(BETA_SERVER, "inspect_tree"),
    version: fingerprint("a"),
    trust: "Signed tool",
    flags: ["readonly"],
    modes: { download: "ask", load: "allowed" },
  },
  {
    key: "betaToolCovered",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "report_summary",
    identity: toolId(BETA_SERVER, "report_summary"),
    version: fingerprint("b"),
    trust: "Pinned tool",
    flags: [],
    modes: { download: "allowed", load: "soft-warning" },
  },
]);

function buildBelt(reversed = false, members = MEMBERS) {
  const skills = members
    .filter((m) => m.kind === "skill")
    .map((m) => ({
      kind: "skill",
      name: m.name,
      repo: m.identity.repo,
      path: m.identity.path,
      commit: m.version,
    }));
  const tools = members
    .filter((m) => m.kind === "tool")
    .map((m) => ({
      name: m.name,
      fingerprint: m.version,
    }));
  const toolEntry = {
    kind: "tool",
    server: BETA_SERVER,
    package: "npm:@example-org/beta-server@1.0.0",
    tools: reversed ? [...tools].reverse() : tools,
  };
  return deepFreeze({
    format_version: 1,
    name: "provider-operation-totals-belt",
    version: "1.0.0",
    items: reversed ? [toolEntry, ...skills.reverse()] : [...skills, toolEntry],
  });
}

function decideForMember(member, operation) {
  const itemId = beltReviewIdentityKey(member.identity);
  const mode = member.modes[operation];
  if (mode === "paused") {
    return decideApproval(
      deepFreeze({
        operation,
        scope: "provider",
        scopeId: member.provider,
        setting: "one-time",
        itemId,
        currentVersion: member.version,
        isNewItem: false,
        scan: "failed",
      }),
    );
  }
  if (mode === "allowed") {
    return decideApproval(
      deepFreeze({
        operation,
        scope: "provider",
        scopeId: member.provider,
        setting: "one-time",
        itemId,
        currentVersion: member.version,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "provider",
          scopeId: member.provider,
          setting: "one-time",
          operations: [operation],
          itemId,
          approvedVersion: member.version,
        },
      }),
    );
  }
  if (mode === "soft-warning") {
    return decideApproval(
      deepFreeze({
        operation,
        scope: "provider",
        scopeId: member.provider,
        setting: "one-time-plus-updates",
        itemId,
        currentVersion: member.version,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "provider",
          scopeId: member.provider,
          setting: "one-time-plus-updates",
          operations: [operation],
          itemId,
          approvedVersion: `${member.version}-prev`,
        },
      }),
    );
  }
  assert.equal(mode, "ask");
  return decideApproval(
    deepFreeze({
      operation,
      scope: "provider",
      scopeId: member.provider,
      setting: "one-time",
      itemId,
      currentVersion: member.version,
      isNewItem: true,
      scan: operation === "download" ? "missing" : "passed",
    }),
  );
}

function buildFacts(operation, reversed = false, members = MEMBERS) {
  const ordered = reversed ? [...members].reverse() : members;
  return deepFreeze(
    ordered.map((member) => ({
      identity: member.identity,
      version: member.version,
      trust: member.trust,
      flags: member.flags,
      provider: member.provider,
      decision: decideForMember(member, operation),
    })),
  );
}

function buildSnapshot(operation, reversed = false) {
  const requestId = `totals-${operation}${reversed ? "-rev" : ""}`;
  const belt = buildBelt(reversed);
  const facts = buildFacts(operation, reversed);
  const request = deepFreeze(beltReviewRequest(belt, requestId, facts));
  const progress = deepFreeze(beltReviewProgress(belt, requestId, facts));
  const view = beltReviewProgressView(request, []);
  const html = renderNodes(view.body);
  const sorted = sortForApproval(request.items);
  return { belt, facts, request, progress, view, html, sorted };
}

function memberId(key) {
  const member = MEMBERS.find((entry) => entry.key === key);
  assert.ok(member, `unknown member key: ${key}`);
  return beltReviewIdentityKey(member.identity);
}

function expectedGroups(operation, members = MEMBERS) {
  const withModes = (...modes) =>
    members.filter((member) => modes.includes(member.modes[operation]));
  return {
    ask: withModes("ask"),
    covered: withModes("allowed", "soft-warning"),
    blocked: withModes("paused"),
  };
}

function expectedIds(members) {
  return members.map((member) => beltReviewIdentityKey(member.identity)).sort();
}

function checkTotals(progress, { ask, covered, blocked }) {
  assert.equal(progress.needsDecision, ask.length);
  assert.equal(progress.covered, covered.length);
  assert.equal(progress.paused, blocked.length);
  assert.equal(progress.unverified, 0);
  assert.equal(progress.blocked, blocked.length);
  assert.equal(progress.total, ask.length + covered.length + blocked.length);
}

function checkProviderTotals(operation, { request, progress, sorted }) {
  const providers = [...new Set(MEMBERS.map((member) => member.provider))];
  assert.deepEqual(progress, summarizeBeltReviewRequest(request));
  assert.deepEqual(
    progress.providers.map((group) => group.provider),
    providers,
  );
  assert.equal(progress.hasApprovalQuestions, true);
  checkTotals(progress, expectedGroups(operation));

  const ids = request.items.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), expectedIds(MEMBERS));

  for (const provider of providers) {
    const members = MEMBERS.filter((member) => member.provider === provider);
    const rows = request.items.filter((item) => item.provider === provider);
    const expected = expectedGroups(operation, members);
    const group = providerOf(progress, provider);
    checkTotals(group, expected);
    assert.deepEqual(
      group.pausedItems.map((item) => item.id).sort(),
      expectedIds(expected.blocked),
    );

    for (const [category, entries] of Object.entries(expected)) {
      const actual = sorted[category].filter(
        (item) => item.provider === provider,
      );
      assert.deepEqual(
        actual.map((item) => item.id).sort(),
        expectedIds(entries),
        `${operation} ${provider} ${category}`,
      );
    }

    // Allowed and soft-warning rows both count as covered.
    for (const member of members) {
      const id = beltReviewIdentityKey(member.identity);
      const row = rows.find((item) => item.id === id);
      assert.ok(row, `${operation} ${provider} missing ${id}`);
      const mode = member.modes[operation];
      assert.equal(
        row.decision.outcome,
        mode === "ask" ? "approval-required" : mode,
      );
      assert.equal(row.version, member.version);
    }
  }
}

test("provider group totals reconcile with distinct underlying operation decisions", () => {
  for (const operation of ["download", "load"]) {
    checkProviderTotals(operation, buildSnapshot(operation));
  }
});

test("download-only, load-only, and both items are separated without asking twice for the same item", () => {
  const belt = buildBelt();
  const downloadFacts = buildFacts("download");
  const loadFacts = buildFacts("load");

  const diff = compareBeltReviewOperationDifferences(
    belt,
    "totals-diff",
    downloadFacts,
    loadFacts,
  );
  assert.equal(diff.readOnly, true);
  assert.deepEqual(
    diff.downloadOnly.map((item) => item.id).sort(),
    [memberId("alphaDownloadOnly"), memberId("betaToolAsk")].sort(),
  );
  assert.deepEqual(
    diff.loadOnly.map((item) => item.id),
    [memberId("alphaLoadOnly")],
  );
  // Both includes alphaBoth (approval-required in both) and alphaPaused (paused in both).
  assert.deepEqual(
    diff.both.map((pair) => pair.id).sort(),
    [memberId("alphaBoth"), memberId("alphaPaused")].sort(),
  );

  const download = buildSnapshot("download");
  const load = buildSnapshot("load");

  for (const [label, snapshot] of [
    ["download", download],
    ["load", load],
  ]) {
    const controls = hiddenItems(snapshot.html);
    assert.equal(
      controls.length,
      snapshot.sorted.ask.length,
      `${label}: hidden control count must equal ask count`,
    );
    const controlIds = controls.map(([id]) => id);
    assert.equal(
      new Set(controlIds).size,
      controlIds.length,
      `${label}: same item must not be asked twice`,
    );
    assert.deepEqual(
      controls,
      snapshot.sorted.ask.map((item) => [item.id, item.version]),
      `${label}: hidden controls must match asked [id, version] pairs`,
    );
    // Covered and paused items are never asked.
    const controlIdSet = new Set(controlIds);
    assert.equal(controlIdSet.has(memberId("alphaCovered")), false);
    assert.equal(controlIdSet.has(memberId("alphaPaused")), false);
  }

  // Operation-specific questions stay on their own operation screen only.
  const downloadAskIds = new Set(hiddenItems(download.html).map(([id]) => id));
  const loadAskIds = new Set(hiddenItems(load.html).map(([id]) => id));
  assert.equal(downloadAskIds.has(memberId("alphaDownloadOnly")), true);
  assert.equal(loadAskIds.has(memberId("alphaDownloadOnly")), false);
  assert.equal(downloadAskIds.has(memberId("alphaLoadOnly")), false);
  assert.equal(loadAskIds.has(memberId("alphaLoadOnly")), true);
  assert.equal(downloadAskIds.has(memberId("alphaBoth")), true);
  assert.equal(loadAskIds.has(memberId("alphaBoth")), true);
});

function checkRenderedRows(html, operation, heading, members) {
  const section = sectionHtmlFor(html, `${heading}: ${members.length}`);
  const rows = [];
  let provider;
  for (const [, label, body] of section.matchAll(
    /<h3>([^<]+)<\/h3>|<section>(.*?)<\/section>/gs,
  )) {
    if (label !== undefined) {
      provider = unescapeHtml(label);
    } else {
      const fields = [...body.matchAll(/<p>(.*?)<\/p>/gs)].map(([, field]) =>
        unescapeHtml(field),
      );
      rows.push({ provider, fields });
    }
  }

  assert.equal(rows.length, members.length, `${operation} ${heading}`);
  for (const member of members) {
    const name = `${member.kind}: <strong>${member.name}</strong>`;
    const matches = rows.filter((row) => row.fields.includes(name));
    const context = `${operation} ${heading} ${member.name}`;
    assert.equal(matches.length, 1, context);
    const [row] = matches;
    const expected = [
      name,
      `Version: ${member.version}`,
      `Trust: ${member.trust}`,
      `Flags: ${member.flags.length ? member.flags.join(", ") : "No flags"}`,
    ];
    const mode = member.modes[operation];
    if (mode === "ask") {
      assert.equal(row.provider, member.provider, context);
    } else {
      expected.push(`Provider: ${member.provider}`);
    }

    if (mode === "soft-warning" || mode === "paused") {
      const { reason } = decideForMember(member, operation);
      if (mode === "soft-warning") {
        expected.push(`${member.name}: ${reason}`);
      } else {
        expected.push(`${member.kind}: ${member.name} — ${reason}`);
      }
    }
    assert.deepEqual(row.fields.sort(), expected.sort(), context);
  }
}

function checkRenderedReview(operation, { html, progress }) {
  const { ask, covered, blocked } = expectedGroups(operation);
  assert.deepEqual(askHeadings(html), [
    ...new Set(ask.map((member) => member.provider)),
  ]);
  const summary = sectionHtmlFor(
    html,
    `Progress by provider (${progress.providers.length})`,
  );
  for (const group of progress.providers) {
    const paused = blocked.filter(
      (member) => member.provider === group.provider,
    );
    const reasons = paused.map((member) => {
      const { reason } = decideForMember(member, operation);
      return `<li>${member.kind}: ${member.name} (${member.version}) — ${reason}</li>`;
    });
    const details = reasons.length ? `<ul>${reasons.join("")}</ul>` : "";
    assert.ok(
      summary.includes(
        `<li><strong>${group.provider}</strong><p>${group.summary}</p><p>Total rows: ${group.total}</p>${details}</li>`,
      ),
      `${operation} missing summary for ${group.provider}`,
    );
  }

  checkRenderedRows(html, operation, "Items needing approval", ask);
  checkRenderedRows(html, operation, "Covered items", covered);
  checkRenderedRows(html, operation, "Blocked items", blocked);
}

test("rendered rows retain versions, flags, trust labels, and provider headings across operations", () => {
  for (const operation of ["download", "load"]) {
    checkRenderedReview(operation, buildSnapshot(operation));
  }
});

test("reordering providers and items preserves totals, headings, and asked rows", () => {
  for (const operation of ["download", "load"]) {
    const forward = buildSnapshot(operation, false);
    const reversed = buildSnapshot(operation, true);
    checkProviderTotals(operation, reversed);
    checkRenderedReview(operation, reversed);

    assert.deepEqual(reversed.progress, {
      ...forward.progress,
      requestId: reversed.progress.requestId,
    });
    assert.deepEqual(askHeadings(reversed.html), askHeadings(forward.html));
    assert.deepEqual(hiddenItems(reversed.html), hiddenItems(forward.html));
  }
});

test("identical approval questions cannot be submitted to the other operation", () => {
  // Omit operation-specific questions so only sync-index needs approval.
  const shared = MEMBERS.filter(
    ({ modes }) => (modes.download === "ask") === (modes.load === "ask"),
  );
  const belt = buildBelt(false, shared);
  function review(operation) {
    const facts = buildFacts(operation, false, shared);
    const request = deepFreeze(
      beltReviewRequest(belt, `shared-${operation}`, facts),
    );
    const form = approvalForm(
      renderNodes(beltReviewProgressView(request, []).body),
    );
    assert.deepEqual(form.request, [request.requestId]);
    return { request, form };
  }

  const download = review("download");
  const load = review("load");
  const both = MEMBERS.find((member) => member.key === "alphaBoth");
  const id = beltReviewIdentityKey(both.identity);
  assert.notEqual(download.request.requestId, load.request.requestId);
  assert.deepEqual(download.form.item, [JSON.stringify([id, both.version])]);
  assert.deepEqual(load.form.item, download.form.item);

  for (const [source, other] of [
    [download, load],
    [load, download],
  ]) {
    assert.deepEqual(readBeltApproval(source.form, source.request), {
      ok: true,
      approved: [{ id, version: both.version }],
    });
    assert.equal(readBeltApproval(source.form, other.request).ok, false);
  }
});

test("approval submission stays fail-closed across operations and incomplete facts", () => {
  const download = buildSnapshot("download");
  const load = buildSnapshot("load");
  const downloadForm = approvalForm(download.html);
  const loadForm = approvalForm(load.html);

  for (const [snapshot, form, otherForm] of [
    [download, downloadForm, loadForm],
    [load, loadForm, downloadForm],
  ]) {
    const { request, sorted } = snapshot;
    assert.deepEqual(readBeltApproval(form, request), {
      ok: true,
      approved: sorted.ask.map(({ id, version }) => ({ id, version })),
    });

    // Keep the correct request ID while varying the submitted items.
    const [first, ...rest] = form.item;
    const [id, version] = JSON.parse(first);
    for (const item of [
      otherForm.item,
      [first, ...form.item],
      [JSON.stringify([id, commit("9")]), ...rest],
      [JSON.stringify([memberId("alphaCovered"), version]), ...rest],
    ]) {
      assert.equal(readBeltApproval({ ...form, item }, request).ok, false);
    }
  }

  // Incomplete facts fail closed to unverified across the whole request.
  const incompleteRequest = beltReviewRequest(
    buildBelt(),
    "totals-incomplete",
    buildFacts("download").slice(1),
  );
  const incompleteProgress = summarizeBeltReviewRequest(incompleteRequest);
  assert.equal(incompleteProgress.unverified, 7);
  assert.equal(incompleteProgress.needsDecision, 0);
  assert.equal(incompleteProgress.hasApprovalQuestions, false);

  // Frozen inputs remain untouched.
  assert.equal(Object.isFrozen(download.belt), true);
  assert.equal(Object.isFrozen(download.facts), true);
  assert.equal(Object.isFrozen(download.request), true);
  assert.equal(Object.isFrozen(download.progress), true);
});
