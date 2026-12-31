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

function hiddenItems(html) {
  return [
    ...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g),
  ].map(([, encoded]) => JSON.parse(unescapeHtml(encoded)));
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

function buildBelt(reversed = false) {
  const skills = MEMBERS.filter((m) => m.kind === "skill").map((m) => ({
    kind: "skill",
    name: m.name,
    repo: m.identity.repo,
    path: m.identity.path,
    commit: m.version,
  }));
  const tools = MEMBERS.filter((m) => m.kind === "tool").map((m) => ({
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

function buildFacts(operation, reversed = false) {
  const ordered = reversed ? [...MEMBERS].reverse() : MEMBERS;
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

test("provider group totals reconcile with distinct underlying operation decisions", () => {
  const download = buildSnapshot("download");
  const load = buildSnapshot("load");

  // Progress derived from facts matches progress derived from prepared requests.
  assert.deepEqual(
    download.progress,
    summarizeBeltReviewRequest(download.request),
  );
  assert.deepEqual(load.progress, summarizeBeltReviewRequest(load.request));

  // Download totals: Alpha (2 ask, 2 covered, 1 paused), Beta (1 ask, 1 covered, 0 paused).
  assert.equal(download.progress.total, 7);
  assert.equal(download.progress.needsDecision, 3);
  assert.equal(download.progress.covered, 3);
  assert.equal(download.progress.paused, 1);
  assert.equal(download.progress.unverified, 0);
  assert.equal(download.progress.blocked, 1);
  assert.equal(download.progress.hasApprovalQuestions, true);

  const downloadAlpha = providerOf(download.progress, ALPHA_PROVIDER);
  assert.equal(downloadAlpha.total, 5);
  assert.equal(downloadAlpha.needsDecision, 2);
  assert.equal(downloadAlpha.covered, 2);
  assert.equal(downloadAlpha.paused, 1);
  assert.equal(downloadAlpha.unverified, 0);
  assert.equal(
    downloadAlpha.total,
    downloadAlpha.needsDecision +
      downloadAlpha.covered +
      downloadAlpha.paused +
      downloadAlpha.unverified,
  );
  assert.deepEqual(
    downloadAlpha.pausedItems.map((item) => item.id),
    [memberId("alphaPaused")],
  );

  const downloadBeta = providerOf(download.progress, BETA_PROVIDER);
  assert.equal(downloadBeta.total, 2);
  assert.equal(downloadBeta.needsDecision, 1);
  assert.equal(downloadBeta.covered, 1);
  assert.equal(downloadBeta.paused, 0);
  assert.equal(downloadBeta.unverified, 0);

  // Load totals: Alpha (2 ask, 2 covered, 1 paused), Beta (0 ask, 2 covered, 0 paused).
  assert.equal(load.progress.total, 7);
  assert.equal(load.progress.needsDecision, 2);
  assert.equal(load.progress.covered, 4);
  assert.equal(load.progress.paused, 1);
  assert.equal(load.progress.unverified, 0);
  assert.equal(load.progress.blocked, 1);
  assert.equal(load.progress.hasApprovalQuestions, true);

  const loadAlpha = providerOf(load.progress, ALPHA_PROVIDER);
  assert.equal(loadAlpha.total, 5);
  assert.equal(loadAlpha.needsDecision, 2);
  assert.equal(loadAlpha.covered, 2);
  assert.equal(loadAlpha.paused, 1);
  assert.equal(loadAlpha.unverified, 0);
  assert.equal(
    loadAlpha.total,
    loadAlpha.needsDecision +
      loadAlpha.covered +
      loadAlpha.paused +
      loadAlpha.unverified,
  );

  const loadBeta = providerOf(load.progress, BETA_PROVIDER);
  assert.equal(loadBeta.total, 2);
  assert.equal(loadBeta.needsDecision, 0);
  assert.equal(loadBeta.covered, 2);
  assert.equal(loadBeta.paused, 0);
  assert.equal(loadBeta.unverified, 0);

  // Trace each operation's ask, covered, and paused sets to exact distinct item IDs.
  assert.deepEqual(
    download.sorted.ask.map((item) => item.id).sort(),
    [
      memberId("alphaDownloadOnly"),
      memberId("alphaBoth"),
      memberId("betaToolAsk"),
    ].sort(),
  );
  assert.deepEqual(
    download.sorted.covered.map((item) => item.id).sort(),
    [
      memberId("alphaLoadOnly"),
      memberId("alphaCovered"),
      memberId("betaToolCovered"),
    ].sort(),
  );
  assert.deepEqual(
    download.sorted.blocked.map((item) => item.id),
    [memberId("alphaPaused")],
  );

  assert.deepEqual(
    load.sorted.ask.map((item) => item.id).sort(),
    [memberId("alphaLoadOnly"), memberId("alphaBoth")].sort(),
  );
  assert.deepEqual(
    load.sorted.covered.map((item) => item.id).sort(),
    [
      memberId("alphaDownloadOnly"),
      memberId("alphaCovered"),
      memberId("betaToolAsk"),
      memberId("betaToolCovered"),
    ].sort(),
  );
  assert.deepEqual(
    load.sorted.blocked.map((item) => item.id),
    [memberId("alphaPaused")],
  );

  // Every provider group's total reconciles with the sum of its distinct items.
  for (const snapshot of [download, load]) {
    const seen = new Set();
    for (const item of snapshot.request.items) {
      assert.equal(seen.has(item.id), false, `duplicate item id: ${item.id}`);
      seen.add(item.id);
    }
    const providerSum = snapshot.progress.providers.reduce(
      (sum, group) => sum + group.total,
      0,
    );
    assert.equal(providerSum, snapshot.progress.total);
    assert.equal(providerSum, seen.size);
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

test("rendered rows retain versions, flags, trust labels, and provider headings across operations", () => {
  for (const [label, snapshot, expectedHeadings] of [
    ["download", buildSnapshot("download"), [ALPHA_PROVIDER, BETA_PROVIDER]],
    ["load", buildSnapshot("load"), [ALPHA_PROVIDER]],
  ]) {
    assert.deepEqual(
      askHeadings(snapshot.html),
      expectedHeadings,
      `${label}: provider headings mismatch`,
    );
    assert.match(snapshot.html, /Progress by provider \(2\)/);

    for (const group of snapshot.progress.providers) {
      assert.ok(
        snapshot.html.includes(group.summary),
        `${label}: missing summary for ${group.provider}`,
      );
    }

    const askSection = sectionHtmlFor(
      snapshot.html,
      `Items needing approval: ${snapshot.sorted.ask.length}`,
    );
    const coveredSection = sectionHtmlFor(
      snapshot.html,
      `Covered items: ${snapshot.sorted.covered.length}`,
    );
    const blockedSection = sectionHtmlFor(
      snapshot.html,
      `Blocked items: ${snapshot.sorted.blocked.length}`,
    );

    const checkRow = (section, item) => {
      assert.ok(
        section.includes(`Version: ${item.version}`),
        `${label}: missing version for ${item.id}`,
      );
      assert.ok(
        section.includes(`Trust: ${item.trust}`),
        `${label}: missing trust for ${item.id}`,
      );
      const expectedFlags =
        item.flags.length === 0 ? "No flags" : item.flags.join(", ");
      assert.ok(
        section.includes(`Flags: ${expectedFlags}`),
        `${label}: missing flags (${expectedFlags}) for ${item.id}`,
      );
    };

    for (const item of snapshot.sorted.ask) checkRow(askSection, item);
    for (const item of snapshot.sorted.covered) {
      checkRow(coveredSection, item);
      if (item.decision.outcome === "soft-warning") {
        assert.ok(
          coveredSection.includes(item.decision.reason),
          `${label}: missing soft-warning reason for ${item.id}`,
        );
      }
    }
    for (const item of snapshot.sorted.blocked) {
      checkRow(blockedSection, item);
      assert.ok(
        blockedSection.includes(item.decision.reason),
        `${label}: missing paused reason in blocked section for ${item.id}`,
      );
      assert.ok(
        snapshot.html.includes(
          `${item.kind}: ${item.name} (${item.version}) — ${item.decision.reason}`,
        ),
        `${label}: missing paused reason in progress section for ${item.id}`,
      );
    }
  }
});

test("reordering providers and items preserves totals, headings, and asked rows", () => {
  for (const operation of ["download", "load"]) {
    const forward = buildSnapshot(operation, false);
    const reversed = buildSnapshot(operation, true);

    assert.deepEqual(reversed.progress, {
      ...forward.progress,
      requestId: reversed.progress.requestId,
    });
    assert.deepEqual(askHeadings(reversed.html), askHeadings(forward.html));
    assert.deepEqual(hiddenItems(reversed.html), hiddenItems(forward.html));
    assert.deepEqual(
      reversed.sorted.covered.map((item) => item.id).sort(),
      forward.sorted.covered.map((item) => item.id).sort(),
    );
    assert.deepEqual(
      reversed.sorted.blocked.map((item) => item.id).sort(),
      forward.sorted.blocked.map((item) => item.id).sort(),
    );
  }
});

test("approval submission stays fail-closed across operations and incomplete facts", () => {
  const download = buildSnapshot("download");
  const load = buildSnapshot("load");

  const downloadPayload = hiddenItems(download.html).map((pair) =>
    JSON.stringify(pair),
  );
  const loadPayload = hiddenItems(load.html).map((pair) =>
    JSON.stringify(pair),
  );

  const accepted = readBeltApproval(
    { request: [download.request.requestId], item: downloadPayload },
    download.request,
  );
  assert.equal(accepted.ok, true);
  assert.deepEqual(
    accepted.approved,
    download.sorted.ask.map(({ id, version }) => ({ id, version })),
  );

  // Cross-operation submission is refused.
  assert.equal(
    readBeltApproval(
      { request: [load.request.requestId], item: downloadPayload },
      load.request,
    ).ok,
    false,
  );
  assert.equal(
    readBeltApproval(
      { request: [download.request.requestId], item: loadPayload },
      download.request,
    ).ok,
    false,
  );

  // Duplicate item payload is refused.
  assert.equal(
    readBeltApproval(
      {
        request: [download.request.requestId],
        item: [downloadPayload[0], ...downloadPayload],
      },
      download.request,
    ).ok,
    false,
  );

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
