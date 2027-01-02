import test from "node:test";
import assert from "node:assert/strict";
import { reviewNoticeVersionChains } from "../packages/picker/src/notice-version-chain-review.ts";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPO = "github.com/acme/shared-skills";
const FOLDER_ALPHA = "skills/alpha";
const FOLDER_BETA = "skills/beta";
const NAME_ALPHA = "alpha-check";
const NAME_BETA = "beta-check";
const CACHE_ROOT = "/synthetic/offline-cache";

const revA = "a".repeat(40);
const revB = "b".repeat(40);
const revC = "c".repeat(40);
const revD = "d".repeat(40);

const compareUrl = (from, to) => `https://${REPO}/compare/${from}...${to}`;

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

const requireApproval = Object.freeze({
  outcome: "require-approval",
  reason: "A new approval is required before using this revision.",
  requiresHumanApproval: true,
});

function skillStep(
  folder,
  name,
  previous,
  current,
  operation = "load",
  decision = softWarning,
) {
  const identity = Object.freeze({ kind: "skill", repo: REPO, path: folder });
  const itemId = `${REPO}/${folder}`;
  const row = Object.freeze({
    id: JSON.stringify(["skill", REPO, folder]),
    kind: "skill",
    name,
    version: current,
    decision,
  });
  const evidence = Object.freeze({
    identity,
    facts: Object.freeze({
      operation,
      scope: "belt",
      scopeId: "belt:shared-range",
      setting: "one-time-plus-updates",
      itemId,
      currentVersion: current,
      isNewItem: false,
      scan: "passed",
      evidence: Object.freeze({
        valid: true,
        scope: "belt",
        scopeId: "belt:shared-range",
        setting: "one-time-plus-updates",
        operations: Object.freeze([operation]),
        itemId,
        approvedVersion: previous,
      }),
    }),
    item: Object.freeze({
      kind: "skill",
      itemId,
      name,
      repository: REPO,
      currentCommit: current,
    }),
  });
  return { row, evidence };
}

function makeRevisionsComparer(behaviorByFolderAndRange) {
  const requests = [];
  const compareRevisions = async ({ from, to, cacheRoot }) => {
    requests.push({ from, to, cacheRoot });
    const key = `${from.folder}:${from.commit}->${to.commit}`;
    const outcome = behaviorByFolderAndRange[key];
    const identities = { from, to };
    if (outcome?.missing) {
      return {
        complete: false,
        identities,
        missing: outcome.missing === "to" ? [to] : [from],
      };
    }
    return {
      complete: true,
      identities,
      added: outcome?.added ?? [],
      removed: outcome?.removed ?? [],
      byteChanged: outcome?.byteChanged ?? [],
      executableOnly: [],
      executableChanged: [],
    };
  };
  return { requests, compareRevisions };
}

function getNoticeById(result, id) {
  const item = result.comparisons.notices.find((entry) => entry.id === id);
  assert.ok(item, `expected notice for ${id}`);
  return item;
}

function getFolderEvidenceById(result, id) {
  const entry = result.folderEvidence.find((item) => item.id === id);
  assert.ok(entry, `expected folder evidence for ${id}`);
  return entry.evidence;
}

test("shared comparison link does not bridge a skipped revision or merge folder evidence", async () => {
  const sharedUrl = compareUrl(revC, revD);
  const returnUrl = compareUrl(revD, revB);

  const alphaJoin = skillStep(FOLDER_ALPHA, NAME_ALPHA, revC, revD, "load");
  const betaJoin = skillStep(FOLDER_BETA, NAME_BETA, revC, revD, "load");
  const alphaReturn = skillStep(FOLDER_ALPHA, NAME_ALPHA, revD, revB, "load");
  const betaReturn = skillStep(FOLDER_BETA, NAME_BETA, revD, revB, "load");

  const joinComparer = makeRevisionsComparer({
    [`${FOLDER_ALPHA}:${revC}->${revD}`]: { added: ["alpha-note.md"] },
    [`${FOLDER_BETA}:${revC}->${revD}`]: {},
  });

  const joinResult = await buildNoticeSharedLinkFolderStatus({
    rows: [alphaJoin.row, betaJoin.row],
    binding: Object.freeze({
      operation: "load",
      evidence: Object.freeze([alphaJoin.evidence, betaJoin.evidence]),
    }),
    cacheRoot: CACHE_ROOT,
    compareRevisions: joinComparer.compareRevisions,
  });

  // One shared comparison link for revC...revD covering both folders.
  assert.equal(joinResult.comparisons.targets.length, 1);
  assert.equal(joinResult.comparisons.targets[0].changesUrl, sharedUrl);
  assert.deepEqual(
    joinResult.comparisons.targets[0].members.map((member) => [
      member.name,
      member.folder,
      member.previousVersion,
      member.currentVersion,
    ]),
    [
      [NAME_ALPHA, FOLDER_ALPHA, revC, revD],
      [NAME_BETA, FOLDER_BETA, revC, revD],
    ],
  );

  // Per-folder evidence stays isolated despite sharing the comparison URL.
  const alphaJoinEvidence = getFolderEvidenceById(joinResult, alphaJoin.row.id);
  const betaJoinEvidence = getFolderEvidenceById(joinResult, betaJoin.row.id);
  assert.equal(alphaJoinEvidence.status, "changed");
  assert.deepEqual(alphaJoinEvidence.added, ["alpha-note.md"]);
  assert.equal(betaJoinEvidence.status, "unchanged");
  assert.deepEqual(betaJoinEvidence.added, []);
  assert.equal(joinComparer.requests.length, 2);
  assert.ok(joinComparer.requests.every((req) => req.cacheRoot === CACHE_ROOT));

  // Verify the rendered view keeps one link and distinct folder statuses.
  const joinHtml = renderNodes(joinResult.view.body);
  assert.equal([...joinHtml.matchAll(/<a\b/g)].length, 1);
  assert.match(joinHtml, new RegExp(NAME_ALPHA));
  assert.match(joinHtml, new RegExp(NAME_BETA));
  assert.match(joinHtml, /Folder evidence: changed\./);
  assert.match(joinHtml, /Folder evidence: unchanged\./);

  // Build return-to-prior-version notices (revD -> revB).
  const returnComparer = makeRevisionsComparer({
    [`${FOLDER_ALPHA}:${revD}->${revB}`]: { removed: ["alpha-note.md"] },
    [`${FOLDER_BETA}:${revD}->${revB}`]: { missing: "to" },
  });

  const returnResult = await buildNoticeSharedLinkFolderStatus({
    rows: [alphaReturn.row, betaReturn.row],
    binding: Object.freeze({
      operation: "load",
      evidence: Object.freeze([alphaReturn.evidence, betaReturn.evidence]),
    }),
    cacheRoot: CACHE_ROOT,
    compareRevisions: returnComparer.compareRevisions,
  });

  assert.equal(returnResult.comparisons.targets.length, 1);
  assert.equal(returnResult.comparisons.targets[0].changesUrl, returnUrl);
  assert.equal(returnResult.comparisons.targets[0].previousVersion, revD);
  assert.equal(returnResult.comparisons.targets[0].currentVersion, revB);

  const alphaReturnEvidence = getFolderEvidenceById(
    returnResult,
    alphaReturn.row.id,
  );
  const betaReturnEvidence = getFolderEvidenceById(
    returnResult,
    betaReturn.row.id,
  );
  assert.equal(alphaReturnEvidence.status, "changed");
  assert.deepEqual(alphaReturnEvidence.removed, ["alpha-note.md"]);
  assert.equal(betaReturnEvidence.status, "unavailable");
  assert.equal(betaReturnEvidence.unavailableReason, "missing-pins");

  // Feed the full observations (including the earlier steps) into version chain review.
  const alphaStart = skillStep(FOLDER_ALPHA, NAME_ALPHA, revA, revB, "load");
  const alphaMid = skillStep(FOLDER_ALPHA, NAME_ALPHA, revB, revC, "load");
  const betaStart = skillStep(FOLDER_BETA, NAME_BETA, revA, revB, "load");

  const noticeFor = async (step) =>
    (
      await buildNoticeSharedLinkFolderStatus({
        rows: [step.row],
        binding: { operation: "load", evidence: [step.evidence] },
        cacheRoot: CACHE_ROOT,
        compareRevisions: makeRevisionsComparer({}).compareRevisions,
      })
    ).comparisons.notices[0].notice;

  const alphaStartNotice = await noticeFor(alphaStart);
  const alphaMidNotice = await noticeFor(alphaMid);
  const betaStartNotice = await noticeFor(betaStart);

  const alphaJoinNotice = getNoticeById(joinResult, alphaJoin.row.id).notice;
  const betaJoinNotice = getNoticeById(joinResult, betaJoin.row.id).notice;
  const alphaReturnNotice = getNoticeById(
    returnResult,
    alphaReturn.row.id,
  ).notice;
  const betaReturnNotice = getNoticeById(
    returnResult,
    betaReturn.row.id,
  ).notice;

  assert.equal(alphaJoinNotice.changesUrl, sharedUrl);
  assert.equal(betaJoinNotice.changesUrl, sharedUrl);
  assert.equal(alphaReturnNotice.changesUrl, returnUrl);
  assert.equal(betaReturnNotice.changesUrl, returnUrl);

  const chains = reviewNoticeVersionChains([
    { operation: "load", folder: FOLDER_ALPHA, notice: alphaStartNotice },
    { operation: "load", folder: FOLDER_BETA, notice: betaStartNotice },
    { operation: "load", folder: FOLDER_ALPHA, notice: alphaMidNotice },
    { operation: "load", folder: FOLDER_ALPHA, notice: alphaJoinNotice },
    { operation: "load", folder: FOLDER_BETA, notice: betaJoinNotice },
    { operation: "load", folder: FOLDER_ALPHA, notice: alphaReturnNotice },
    { operation: "load", folder: FOLDER_BETA, notice: betaReturnNotice },
  ]);

  assert.equal(chains.length, 2);
  const alphaChain = chains.find((c) => c.folder === FOLDER_ALPHA);
  const betaChain = chains.find((c) => c.folder === FOLDER_BETA);
  assert.ok(alphaChain);
  assert.ok(betaChain);

  // Alpha has a continuous chain: A->B, B->C, C->D, D->B.
  assert.deepEqual(
    alphaChain.entries.map((entry) => [
      entry.notice.name,
      entry.notice.previousVersion,
      entry.notice.currentVersion,
      entry.notice.changesUrl,
      entry.breakBefore,
    ]),
    [
      [NAME_ALPHA, revA, revB, compareUrl(revA, revB), null],
      [NAME_ALPHA, revB, revC, compareUrl(revB, revC), null],
      [NAME_ALPHA, revC, revD, sharedUrl, null],
      [NAME_ALPHA, revD, revB, returnUrl, null],
    ],
  );

  // Beta skips B->C, rejoins at shared C->D with a recorded break, then returns D->B cleanly.
  assert.deepEqual(
    betaChain.entries.map((entry) => [
      entry.notice.name,
      entry.notice.previousVersion,
      entry.notice.currentVersion,
      entry.notice.changesUrl,
      entry.breakBefore,
    ]),
    [
      [NAME_BETA, revA, revB, compareUrl(revA, revB), null],
      [
        NAME_BETA,
        revC,
        revD,
        sharedUrl,
        { expectedVersion: revB, observedPreviousVersion: revC },
      ],
      [NAME_BETA, revD, revB, returnUrl, null],
    ],
  );

  // Approval decisions remain untouched on every warning.
  for (const item of [
    ...joinResult.comparisons.notices,
    ...returnResult.comparisons.notices,
  ]) {
    assert.deepEqual(item.decision, softWarning);
  }
});

test("keeps download and load histories separate even when sharing comparison links", async () => {
  const sharedUrl = compareUrl(revC, revD);
  const returnUrl = compareUrl(revD, revB);

  const betaDownloadAB = skillStep(
    FOLDER_BETA,
    NAME_BETA,
    revA,
    revB,
    "download",
  );
  const betaDownloadBC = skillStep(
    FOLDER_BETA,
    NAME_BETA,
    revB,
    revC,
    "download",
  );
  const betaDownloadCD = skillStep(
    FOLDER_BETA,
    NAME_BETA,
    revC,
    revD,
    "download",
  );
  const betaDownloadDB = skillStep(
    FOLDER_BETA,
    NAME_BETA,
    revD,
    revB,
    "download",
  );

  const betaLoadAB = skillStep(FOLDER_BETA, NAME_BETA, revA, revB, "load");
  const betaLoadCD = skillStep(FOLDER_BETA, NAME_BETA, revC, revD, "load");
  const betaLoadDB = skillStep(FOLDER_BETA, NAME_BETA, revD, revB, "load");

  const noticeFor = async (step, operation, comparer) => {
    const result = await buildNoticeSharedLinkFolderStatus({
      rows: [step.row],
      binding: { operation, evidence: [step.evidence] },
      cacheRoot: CACHE_ROOT,
      compareRevisions: comparer.compareRevisions,
    });
    return {
      result,
      notice: getNoticeById(result, step.row.id).notice,
    };
  };

  const downloadComparer = makeRevisionsComparer({
    [`${FOLDER_BETA}:${revC}->${revD}`]: { added: ["downloaded-guide.md"] },
  });
  const loadComparer = makeRevisionsComparer({
    [`${FOLDER_BETA}:${revC}->${revD}`]: {},
  });

  const dlAB = await noticeFor(betaDownloadAB, "download", downloadComparer);
  const dlBC = await noticeFor(betaDownloadBC, "download", downloadComparer);
  const dlCD = await noticeFor(betaDownloadCD, "download", downloadComparer);
  const dlDB = await noticeFor(betaDownloadDB, "download", downloadComparer);

  const ldAB = await noticeFor(betaLoadAB, "load", loadComparer);
  const ldCD = await noticeFor(betaLoadCD, "load", loadComparer);
  const ldDB = await noticeFor(betaLoadDB, "load", loadComparer);

  // Download and load produce independent evidence snapshots without leaking.
  assert.equal(
    getFolderEvidenceById(dlCD.result, betaDownloadCD.row.id).status,
    "changed",
  );
  assert.equal(
    getFolderEvidenceById(ldCD.result, betaLoadCD.row.id).status,
    "unchanged",
  );

  const chains = reviewNoticeVersionChains([
    { operation: "download", folder: FOLDER_BETA, notice: dlAB.notice },
    { operation: "load", folder: FOLDER_BETA, notice: ldAB.notice },
    { operation: "download", folder: FOLDER_BETA, notice: dlBC.notice },
    { operation: "download", folder: FOLDER_BETA, notice: dlCD.notice },
    { operation: "load", folder: FOLDER_BETA, notice: ldCD.notice },
    { operation: "download", folder: FOLDER_BETA, notice: dlDB.notice },
    { operation: "load", folder: FOLDER_BETA, notice: ldDB.notice },
  ]);

  assert.equal(chains.length, 2);
  const downloadChain = chains.find((c) => c.operation === "download");
  const loadChain = chains.find((c) => c.operation === "load");
  assert.ok(downloadChain);
  assert.ok(loadChain);

  // Download chain is continuous: A->B, B->C, C->D, D->B.
  assert.deepEqual(
    downloadChain.entries.map((e) => [
      e.notice.previousVersion,
      e.notice.currentVersion,
      e.notice.changesUrl,
      e.breakBefore,
    ]),
    [
      [revA, revB, compareUrl(revA, revB), null],
      [revB, revC, compareUrl(revB, revC), null],
      [revC, revD, sharedUrl, null],
      [revD, revB, returnUrl, null],
    ],
  );

  // Load chain still reports the skipped B->C revision even though download saw it.
  assert.deepEqual(
    loadChain.entries.map((e) => [
      e.notice.previousVersion,
      e.notice.currentVersion,
      e.notice.changesUrl,
      e.breakBefore,
    ]),
    [
      [revA, revB, compareUrl(revA, revB), null],
      [
        revC,
        revD,
        sharedUrl,
        { expectedVersion: revB, observedPreviousVersion: revC },
      ],
      [revD, revB, returnUrl, null],
    ],
  );
});

test("keeps directional comparison links distinct and leaves approval decisions unchanged", async () => {
  const alphaForward = skillStep(FOLDER_ALPHA, NAME_ALPHA, revB, revD, "load");
  const betaReverse = skillStep(FOLDER_BETA, NAME_BETA, revD, revB, "load");
  const betaBlocked = skillStep(
    "skills/blocked",
    "blocked-check",
    revC,
    revD,
    "load",
    requireApproval,
  );

  const comparer = makeRevisionsComparer({
    [`${FOLDER_ALPHA}:${revB}->${revD}`]: { byteChanged: ["SKILL.md"] },
    [`${FOLDER_BETA}:${revD}->${revB}`]: { byteChanged: ["SKILL.md"] },
  });

  const result = await buildNoticeSharedLinkFolderStatus({
    rows: [alphaForward.row, betaReverse.row, betaBlocked.row],
    binding: Object.freeze({
      operation: "load",
      evidence: Object.freeze([
        alphaForward.evidence,
        betaReverse.evidence,
        betaBlocked.evidence,
      ]),
    }),
    cacheRoot: CACHE_ROOT,
    compareRevisions: comparer.compareRevisions,
  });

  // Forward (revB->revD) and reverse (revD->revB) stay distinct; require-approval is excluded.
  assert.deepEqual(
    result.comparisons.targets.map((target) => [
      target.previousVersion,
      target.currentVersion,
      target.changesUrl,
    ]),
    [
      [revB, revD, compareUrl(revB, revD)],
      [revD, revB, compareUrl(revD, revB)],
    ],
  );
  assert.equal(result.comparisons.notices.length, 2);
  assert.equal(result.folderEvidence.length, 2);
  assert.deepEqual(betaBlocked.row.decision, requireApproval);
  assert.deepEqual(alphaForward.row.decision, softWarning);
  assert.deepEqual(betaReverse.row.decision, softWarning);

  // Confirm folder evidence requests preserved exact direction for each folder.
  assert.deepEqual(
    comparer.requests.map((req) => [
      req.from.folder,
      req.from.commit,
      req.to.commit,
    ]),
    [
      [FOLDER_ALPHA, revB, revD],
      [FOLDER_BETA, revD, revB],
    ],
  );
});
