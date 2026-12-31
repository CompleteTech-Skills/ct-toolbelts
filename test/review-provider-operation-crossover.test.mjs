import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ALPHA_PROVIDER = "Alpha Guild";
const BETA_PROVIDER = "Beta Foundry";
const SHARED_ALPHA_REPO = "github.com/example-org/alpha-tools";
const EXTRA_ALPHA_REPO = "github.com/example-org/alpha-extra";
const BETA_REPO = "github.com/example-org/beta-tools";
const BETA_SERVER = "suite-server";

const commit = (ch) => ch.repeat(40);
const fingerprint = (ch) => `sha256:${ch.repeat(64)}`;

const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

function formControlPairs(items) {
  return items.map((item) => [item.id, item.version]);
}

function buildBelt(reversed = false) {
  const alphaItems = [
    {
      kind: "skill",
      name: "check",
      repo: SHARED_ALPHA_REPO,
      path: "skills/one/check",
      commit: commit("1"),
    },
    {
      kind: "skill",
      name: "check",
      repo: SHARED_ALPHA_REPO,
      path: "skills/two/check",
      commit: commit("1"),
    },
    {
      kind: "skill",
      name: "check",
      repo: EXTRA_ALPHA_REPO,
      path: "skills/check",
      commit: commit("3"),
    },
    {
      kind: "skill",
      name: "audit",
      repo: EXTRA_ALPHA_REPO,
      path: "skills/audit",
      commit: commit("4"),
    },
  ];
  const betaTools = [
    { name: "fetch", fingerprint: fingerprint("a") },
    { name: "lint", fingerprint: fingerprint("b") },
    { name: "format", fingerprint: fingerprint("c") },
    { name: "deploy", fingerprint: fingerprint("d") },
  ];
  const betaItems = [
    {
      kind: "skill",
      name: "check",
      repo: BETA_REPO,
      path: "skills/check",
      commit: commit("5"),
    },
    {
      kind: "tool",
      server: BETA_SERVER,
      package: "npm:@example-org/suite-server@1.2.3",
      tools: reversed ? [...betaTools].reverse() : betaTools,
    },
  ];

  return deepFreeze({
    format_version: 1,
    name: "operation-crossover-belt",
    version: "1.0.0",
    items: reversed
      ? [...betaItems, ...alphaItems]
      : [...alphaItems, ...betaItems],
  });
}

const MEMBERS = Object.freeze([
  {
    key: "alphaCheckOne",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "check",
    identity: skillId(SHARED_ALPHA_REPO, "skills/one/check"),
    version: commit("1"),
    trust: "Verified publisher",
    flags: ["network"],
  },
  {
    key: "alphaCheckTwo",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "check",
    identity: skillId(SHARED_ALPHA_REPO, "skills/two/check"),
    version: commit("1"),
    trust: "Community verified",
    flags: ["filesystem"],
  },
  {
    key: "alphaCheckExtra",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "check",
    identity: skillId(EXTRA_ALPHA_REPO, "skills/check"),
    version: commit("3"),
    trust: "Listed without check",
    flags: [],
  },
  {
    key: "alphaAudit",
    provider: ALPHA_PROVIDER,
    kind: "skill",
    name: "audit",
    identity: skillId(EXTRA_ALPHA_REPO, "skills/audit"),
    version: commit("4"),
    trust: "Verified publisher",
    flags: ["exec"],
  },
  {
    key: "betaCheck",
    provider: BETA_PROVIDER,
    kind: "skill",
    name: "check",
    identity: skillId(BETA_REPO, "skills/check"),
    version: commit("5"),
    trust: "Pinned release",
    flags: [],
  },
  {
    key: "betaFetch",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "fetch",
    identity: toolId(BETA_SERVER, "fetch"),
    version: fingerprint("a"),
    trust: "Signed tool",
    flags: ["network"],
  },
  {
    key: "betaLint",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "lint",
    identity: toolId(BETA_SERVER, "lint"),
    version: fingerprint("b"),
    trust: "Signed tool",
    flags: [],
  },
  {
    key: "betaFormat",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "format",
    identity: toolId(BETA_SERVER, "format"),
    version: fingerprint("c"),
    trust: "Community tool",
    flags: ["writes"],
  },
  {
    key: "betaDeploy",
    provider: BETA_PROVIDER,
    kind: "tool",
    name: "deploy",
    identity: toolId(BETA_SERVER, "deploy"),
    version: fingerprint("d"),
    trust: "Signed tool",
    flags: ["privileged"],
  },
]);

function evaluateMemberDecision(member, operation, mode) {
  const itemId = beltReviewIdentityKey(member.identity);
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

// Review 1 -> Review 2 moves download questions in the opposite direction from
// load questions both per provider and across the whole belt while keeping
// every provider's total item count constant:
//   Alpha Guild (4): download 2 -> 1 (-1), load 1 -> 2 (+1)
//   Beta Foundry (5): download 1 -> 3 (+2), load 3 -> 1 (-2)
//   Whole belt (9): download 3 -> 4 (+1), load 4 -> 3 (-1)
const SCENARIOS = deepFreeze({
  review1: {
    download: {
      alphaCheckOne: "ask",
      alphaCheckTwo: "ask",
      alphaCheckExtra: "soft-warning",
      alphaAudit: "paused",
      betaCheck: "allowed",
      betaFetch: "ask",
      betaLint: "allowed",
      betaFormat: "soft-warning",
      betaDeploy: "paused",
    },
    load: {
      alphaCheckOne: "allowed",
      alphaCheckTwo: "soft-warning",
      alphaCheckExtra: "ask",
      alphaAudit: "paused",
      betaCheck: "ask",
      betaFetch: "allowed",
      betaLint: "ask",
      betaFormat: "ask",
      betaDeploy: "paused",
    },
  },
  review2: {
    download: {
      alphaCheckOne: "allowed",
      alphaCheckTwo: "soft-warning",
      alphaCheckExtra: "ask",
      alphaAudit: "paused",
      betaCheck: "ask",
      betaFetch: "soft-warning",
      betaLint: "ask",
      betaFormat: "ask",
      betaDeploy: "paused",
    },
    load: {
      alphaCheckOne: "ask",
      alphaCheckTwo: "ask",
      alphaCheckExtra: "allowed",
      alphaAudit: "paused",
      betaCheck: "soft-warning",
      betaFetch: "ask",
      betaLint: "allowed",
      betaFormat: "allowed",
      betaDeploy: "paused",
    },
  },
});

function buildFacts(reviewName, operation, reversed = false) {
  const modes = SCENARIOS[reviewName][operation];
  const ordered = reversed ? [...MEMBERS].reverse() : MEMBERS;
  return deepFreeze(
    ordered.map((member) => ({
      identity: member.identity,
      version: member.version,
      trust: member.trust,
      flags: member.flags,
      provider: member.provider,
      decision: evaluateMemberDecision(member, operation, modes[member.key]),
    })),
  );
}

function buildSnapshot(reviewName, operation, reversed = false) {
  const requestId = `${reviewName}-${operation}${reversed ? "-rev" : ""}`;
  const belt = buildBelt(reversed);
  const facts = buildFacts(reviewName, operation, reversed);
  const request = deepFreeze(beltReviewRequest(belt, requestId, facts));
  const progress = deepFreeze(beltReviewProgress(belt, requestId, facts));
  const view = beltReviewProgressView(request, []);
  const html = renderNodes(view.body);
  const sorted = sortForApproval(request.items);
  return { request, progress, view, html, sorted, belt, facts };
}

function providerOf(progress, provider) {
  const found = progress.providers.find((entry) => entry.provider === provider);
  assert.ok(found, `missing provider summary: ${provider}`);
  return found;
}

function expectedKeys(reviewName, operation, outcomeSet) {
  const modes = SCENARIOS[reviewName][operation];
  return MEMBERS.filter((member) => outcomeSet.has(modes[member.key])).map(
    (member) => beltReviewIdentityKey(member.identity),
  );
}

test("download and load questions move in opposite directions while provider totals stay constant", () => {
  const r1Download = buildSnapshot("review1", "download");
  const r2Download = buildSnapshot("review2", "download");
  const r1Load = buildSnapshot("review1", "load");
  const r2Load = buildSnapshot("review2", "load");

  // Whole-belt totals remain constant while download (+1) and load (-1) diverge.
  assert.equal(r1Download.progress.total, 9);
  assert.equal(r2Download.progress.total, 9);
  assert.equal(r1Load.progress.total, 9);
  assert.equal(r2Load.progress.total, 9);

  assert.equal(r1Download.progress.needsDecision, 3);
  assert.equal(r2Download.progress.needsDecision, 4);
  assert.equal(r1Load.progress.needsDecision, 4);
  assert.equal(r2Load.progress.needsDecision, 3);

  assert.equal(
    r2Download.progress.needsDecision - r1Download.progress.needsDecision,
    1,
  );
  assert.equal(
    r2Load.progress.needsDecision - r1Load.progress.needsDecision,
    -1,
  );

  // Provider totals stay constant while download and load move in opposite directions.
  const alphaR1D = providerOf(r1Download.progress, ALPHA_PROVIDER);
  const alphaR2D = providerOf(r2Download.progress, ALPHA_PROVIDER);
  const alphaR1L = providerOf(r1Load.progress, ALPHA_PROVIDER);
  const alphaR2L = providerOf(r2Load.progress, ALPHA_PROVIDER);

  assert.deepEqual(
    [alphaR1D.total, alphaR2D.total, alphaR1L.total, alphaR2L.total],
    [4, 4, 4, 4],
  );
  assert.equal(alphaR2D.needsDecision - alphaR1D.needsDecision, -1);
  assert.equal(alphaR2L.needsDecision - alphaR1L.needsDecision, 1);

  const betaR1D = providerOf(r1Download.progress, BETA_PROVIDER);
  const betaR2D = providerOf(r2Download.progress, BETA_PROVIDER);
  const betaR1L = providerOf(r1Load.progress, BETA_PROVIDER);
  const betaR2L = providerOf(r2Load.progress, BETA_PROVIDER);

  assert.deepEqual(
    [betaR1D.total, betaR2D.total, betaR1L.total, betaR2L.total],
    [5, 5, 5, 5],
  );
  assert.equal(betaR2D.needsDecision - betaR1D.needsDecision, 2);
  assert.equal(betaR2L.needsDecision - betaR1L.needsDecision, -2);

  // Every paused member keeps its exact count and reason across all snapshots.
  for (const snapshot of [r1Download, r2Download, r1Load, r2Load]) {
    assert.equal(snapshot.progress.paused, 2);
    assert.equal(snapshot.progress.unverified, 0);
    assert.equal(snapshot.progress.blocked, 2);
    assert.equal(snapshot.progress.hasApprovalQuestions, true);
    assert.deepEqual(
      snapshot.progress,
      summarizeBeltReviewRequest(snapshot.request),
    );
  }
});

test("beltReviewRequest, progress summaries, and rendered question controls agree by exact member identity", () => {
  const askSet = new Set(["ask"]);
  const coveredSet = new Set(["allowed", "soft-warning"]);
  const pausedSet = new Set(["paused"]);

  for (const reviewName of ["review1", "review2"]) {
    for (const operation of ["download", "load"]) {
      const { request, progress, html, sorted } = buildSnapshot(
        reviewName,
        operation,
      );
      const label = `${reviewName}/${operation}`;

      const expectedAskIds = expectedKeys(reviewName, operation, askSet).sort();
      const expectedCoveredIds = expectedKeys(
        reviewName,
        operation,
        coveredSet,
      ).sort();
      const expectedPausedIds = expectedKeys(
        reviewName,
        operation,
        pausedSet,
      ).sort();

      // Request sorting matches expected exact member identities.
      assert.deepEqual(
        sorted.ask.map((item) => item.id).sort(),
        expectedAskIds,
        `${label}: ask IDs mismatch`,
      );
      assert.deepEqual(
        sorted.covered.map((item) => item.id).sort(),
        expectedCoveredIds,
        `${label}: covered IDs mismatch`,
      );
      assert.deepEqual(
        sorted.blocked.map((item) => item.id).sort(),
        expectedPausedIds,
        `${label}: paused IDs mismatch`,
      );

      // Rendered hidden question controls match exact asked [id, version] pairs.
      const controls = hiddenItems(html);
      assert.deepEqual(
        controls,
        formControlPairs(sorted.ask),
        `${label}: rendered form controls mismatch`,
      );

      // Covered and paused entries never appear in question controls.
      const askedIds = new Set(controls.map(([id]) => id));
      for (const id of [...expectedCoveredIds, ...expectedPausedIds]) {
        assert.equal(
          askedIds.has(id),
          false,
          `${label}: non-asked member leaked into question controls: ${id}`,
        );
      }

      // Provider headings appear in canonical sorted order.
      assert.deepEqual(
        askHeadings(html),
        [ALPHA_PROVIDER, BETA_PROVIDER],
        `${label}: provider headings mismatch`,
      );

      // Progress section lists exact totals and paused member details with reasons.
      assert.match(html, /Progress by provider \(2\)/);
      const alphaProgress = providerOf(progress, ALPHA_PROVIDER);
      const betaProgress = providerOf(progress, BETA_PROVIDER);
      assert.ok(
        html.includes(alphaProgress.summary),
        `${label}: Alpha summary`,
      );
      assert.ok(html.includes(betaProgress.summary), `${label}: Beta summary`);

      const askSection = sectionHtmlFor(
        html,
        `Items needing approval: ${sorted.ask.length}`,
      );
      const coveredSection = sectionHtmlFor(
        html,
        `Covered items: ${sorted.covered.length}`,
      );
      const blockedSection = sectionHtmlFor(
        html,
        `Blocked items: ${sorted.blocked.length}`,
      );

      // Versions and trust remain visible for asked, covered, and blocked items.
      for (const item of sorted.ask) {
        assert.ok(
          askSection.includes(item.version),
          `${label}: missing version in ask section for ${item.id}`,
        );
        assert.ok(
          askSection.includes(item.trust),
          `${label}: missing trust in ask section for ${item.id}`,
        );
      }
      for (const item of sorted.covered) {
        assert.ok(
          coveredSection.includes(item.version),
          `${label}: missing version in covered section for ${item.id}`,
        );
        assert.ok(
          coveredSection.includes(item.trust),
          `${label}: missing trust in covered section for ${item.id}`,
        );
        if (item.decision.outcome === "soft-warning") {
          assert.ok(
            coveredSection.includes(item.decision.reason),
            `${label}: missing soft-warning reason for ${item.id}`,
          );
        }
      }
      for (const item of sorted.blocked) {
        assert.equal(item.decision.outcome, "paused");
        assert.ok(
          blockedSection.includes(item.version),
          `${label}: missing version in blocked section for ${item.id}`,
        );
        assert.ok(
          blockedSection.includes(item.trust),
          `${label}: missing trust in blocked section for ${item.id}`,
        );
        assert.match(
          blockedSection,
          new RegExp(escapeRegex(item.decision.reason)),
          `${label}: missing paused reason in blocked section for ${item.id}`,
        );
        assert.ok(
          html.includes(
            `${item.kind}: ${item.name} (${item.version}) — ${item.decision.reason}`,
          ),
          `${label}: missing paused reason in progress section for ${item.id}`,
        );
      }

      // Same-name siblings with identical commit show distinct repository/folder origin.
      const askedAlphaSameCommit = sorted.ask.filter(
        (item) =>
          item.provider === ALPHA_PROVIDER &&
          item.name === "check" &&
          item.version === commit("1"),
      );
      for (const item of askedAlphaSameCommit) {
        assert.ok(
          askSection.includes(`Folder: ${item.origin.path}`),
          `${label}: missing folder origin for ambiguous sibling ${item.id}`,
        );
        assert.ok(
          askSection.includes(`Repository: ${item.origin.repo}`),
          `${label}: missing repository origin for ambiguous sibling ${item.id}`,
        );
      }

      // Verify request contains every member exactly once with preserved identity.
      assert.equal(request.items.length, MEMBERS.length);
    }
  }
});

test("reordering providers and tools preserves progress, question controls, and exact member identity", () => {
  for (const reviewName of ["review1", "review2"]) {
    for (const operation of ["download", "load"]) {
      const forward = buildSnapshot(reviewName, operation, false);
      const reversed = buildSnapshot(reviewName, operation, true);
      const label = `${reviewName}/${operation}`;

      // Progress summaries must be invariant to provider and tool ordering.
      assert.deepEqual(
        reversed.progress,
        {
          ...forward.progress,
          requestId: reversed.progress.requestId,
        },
        `${label}: progress changed after reordering providers`,
      );

      // Rendered headings and hidden question controls must be identical.
      assert.deepEqual(
        askHeadings(reversed.html),
        askHeadings(forward.html),
        `${label}: provider headings changed after reordering`,
      );
      assert.deepEqual(
        hiddenItems(reversed.html),
        hiddenItems(forward.html),
        `${label}: hidden question controls changed after reordering`,
      );
      assert.deepEqual(
        reversed.sorted.ask.map((item) => [item.id, item.version]),
        forward.sorted.ask.map((item) => [item.id, item.version]),
        `${label}: sorted ask items changed after reordering`,
      );
      assert.deepEqual(
        reversed.sorted.covered.map((item) => item.id).sort(),
        forward.sorted.covered.map((item) => item.id).sort(),
        `${label}: covered IDs changed after reordering`,
      );
      assert.deepEqual(
        reversed.sorted.blocked.map((item) => item.id).sort(),
        forward.sorted.blocked.map((item) => item.id).sort(),
        `${label}: blocked IDs changed after reordering`,
      );
    }
  }
});

test("presentation stays read-only and refuses mismatched operation or review payloads", () => {
  const r1Download = buildSnapshot("review1", "download");
  const r2Download = buildSnapshot("review2", "download");
  const r1Load = buildSnapshot("review1", "load");

  // Exact controls from the current snapshot are accepted without mutating request.
  const validItems = hiddenItems(r1Download.html).map((pair) =>
    JSON.stringify(pair),
  );
  const okResult = readBeltApproval(
    { request: [r1Download.request.requestId], item: validItems },
    r1Download.request,
  );
  assert.equal(okResult.ok, true);
  assert.deepEqual(
    okResult.approved,
    r1Download.sorted.ask.map(({ id, version }) => ({ id, version })),
  );

  // Posting Review 1 download controls against Review 2 download or Review 1 load is refused.
  const staleReview = readBeltApproval(
    { request: [r2Download.request.requestId], item: validItems },
    r2Download.request,
  );
  assert.equal(staleReview.ok, false);

  const wrongOperation = readBeltApproval(
    { request: [r1Load.request.requestId], item: validItems },
    r1Load.request,
  );
  assert.equal(wrongOperation.ok, false);

  // Refused requests leave frozen inputs and requests untouched.
  assert.equal(Object.isFrozen(r1Download.belt), true);
  assert.equal(Object.isFrozen(r1Download.facts), true);
  assert.equal(Object.isFrozen(r1Download.request), true);
  assert.equal(Object.isFrozen(r1Download.progress), true);
});
