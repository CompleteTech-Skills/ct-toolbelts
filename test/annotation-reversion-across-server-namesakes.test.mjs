import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { toolAnnotationChangesSection } from "../packages/picker/src/notice-annotation-changes.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
});

function makeTool(server, annotations) {
  return {
    server,
    name: "lookup",
    description: "Look up an item by key.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
    },
    annotations,
  };
}

async function annotationNotice(server, before, after) {
  return createUpdateNotice(softWarning, {
    kind: "tool",
    name: before.name,
    server,
    previousFingerprint: await toolFingerprint(before),
    currentFingerprint: await toolFingerprint(after),
    changedFields: ["annotations"],
  });
}

async function renderAnnotationSection(notice, before, after) {
  const section = await toolAnnotationChangesSection(notice, before, after);
  assert.ok(section !== null);
  return renderNodes([section]);
}

function assertOrdinaryWarning(html, notice) {
  assert.ok(
    html.includes(`<h3>Tool ${notice.name} on server ${notice.server}</h3>`),
  );
  assert.ok(html.includes(notice.text));
  assert.ok(
    html.includes(`Previous version: <code>${notice.previousVersion}</code>`),
  );
  assert.ok(
    html.includes(`Current version: <code>${notice.currentVersion}</code>`),
  );
  assert.equal((html.match(/<a /g) ?? []).length, 0);
}

test("interleaved A to B to A annotation history attributes the return to the right server and reverses changes", async () => {
  const alphaA = makeTool("alpha", {
    readOnlyHint: true,
    idempotentHint: false,
  });
  const alphaB = makeTool("alpha", {
    idempotentHint: true,
    openWorldHint: true,
  });
  const betaX = makeTool("beta", {
    readOnlyHint: false,
  });
  const betaY = makeTool("beta", {
    readOnlyHint: false,
    destructiveHint: true,
  });

  const decisionSnapshot = structuredClone(softWarning);
  const alphaAB = await annotationNotice("alpha", alphaA, alphaB);
  const betaXY = await annotationNotice("beta", betaX, betaY);
  const alphaBA = await annotationNotice("alpha", alphaB, alphaA);

  const notices = [alphaAB, betaXY, alphaBA];
  const pairs = [
    { notice: alphaAB, before: alphaA, after: alphaB },
    { notice: betaXY, before: betaX, after: betaY },
    { notice: alphaBA, before: alphaB, after: alphaA },
  ];

  const noticesSnapshot = structuredClone(notices);
  const history = analyzeRevertedVersionHistory(notices);
  assert.deepEqual(notices, noticesSnapshot);
  assert.deepEqual(softWarning, decisionSnapshot);

  assert.equal(history.entries.length, 3);
  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 0);

  const [first, interleaved, returned] = history.entries;
  assert.equal(first.status, "initial");
  assert.equal(first.stepInChain, 1);
  assert.equal(first.server, "alpha");
  assert.equal(first.previousOccurrence, null);

  assert.equal(interleaved.status, "initial");
  assert.equal(interleaved.stepInChain, 1);
  assert.equal(interleaved.server, "beta");
  assert.equal(interleaved.previousOccurrence, null);

  assert.equal(returned.status, "returned-to-earlier-version");
  assert.equal(returned.stepInChain, 2);
  assert.equal(returned.server, "alpha");
  assert.equal(returned.hasGapBefore, false);
  assert.ok(returned.previousOccurrence !== null);
  assert.equal(returned.previousOccurrence.index, 0);
  assert.equal(returned.previousOccurrence.role, "previousVersion");
  assert.equal(returned.previousOccurrence.version, alphaAB.previousVersion);
  assert.match(returned.historyNote, new RegExp(alphaAB.previousVersion));
  assert.match(returned.historyNote, /notice 1/i);

  const rendered = [];
  for (let i = 0; i < pairs.length; i += 1) {
    const { notice, before, after } = pairs[i];
    const entry = history.entries[i];
    assert.equal(entry.server, notice.server);
    assert.equal(entry.name, notice.name);
    assert.equal(entry.previousVersion, notice.previousVersion);
    assert.equal(entry.currentVersion, notice.currentVersion);
    assert.equal(entry.changesUrl, null);

    const html = await renderAnnotationSection(notice, before, after);
    assertOrdinaryWarning(html, notice);
    assert.match(html, /<h4>Annotation changes<\/h4>/);
    rendered.push(html);
  }

  const [alphaForwardHtml, betaHtml, alphaReverseHtml] = rendered;

  assert.match(
    alphaForwardHtml,
    /Added &quot;openWorldHint&quot; with value true/,
  );
  assert.match(
    alphaForwardHtml,
    /Removed &quot;readOnlyHint&quot; with value true/,
  );
  assert.match(
    alphaForwardHtml,
    /Changed &quot;idempotentHint&quot; from false to true/,
  );
  assert.doesNotMatch(alphaForwardHtml, /destructiveHint|server beta/);

  assert.match(betaHtml, /Added &quot;destructiveHint&quot; with value true/);
  assert.doesNotMatch(betaHtml, /openWorldHint|idempotentHint|server alpha/);

  assert.match(
    alphaReverseHtml,
    /Removed &quot;openWorldHint&quot; with value true/,
  );
  assert.match(
    alphaReverseHtml,
    /Added &quot;readOnlyHint&quot; with value true/,
  );
  assert.match(
    alphaReverseHtml,
    /Changed &quot;idempotentHint&quot; from true to false/,
  );
  assert.doesNotMatch(alphaReverseHtml, /destructiveHint|server beta/);

  const historyHtml = renderNodes([revertedVersionHistorySection(notices)]);
  assert.ok(historyHtml.includes("lookup on server alpha"));
  assert.ok(historyHtml.includes("lookup on server beta"));
  assert.ok(historyHtml.includes(`<code>${alphaAB.previousVersion}</code>`));
  assert.ok(historyHtml.includes(`<code>${alphaAB.currentVersion}</code>`));
  assert.ok(historyHtml.includes(`<code>${betaXY.previousVersion}</code>`));
  assert.ok(historyHtml.includes(`<code>${betaXY.currentVersion}</code>`));
  assert.equal((historyHtml.match(/<a /g) ?? []).length, 0);
});

test("withholding one definition keeps the ordinary warning and version labels without fabricated detail", async () => {
  const alphaA = makeTool("alpha", { readOnlyHint: true });
  const alphaB = makeTool("alpha", { readOnlyHint: false });
  const betaA = makeTool("beta", { readOnlyHint: true });
  const betaB = makeTool("beta", { readOnlyHint: false });

  const alphaAB = await annotationNotice("alpha", alphaA, alphaB);
  const betaAB = await annotationNotice("beta", betaA, betaB);
  const alphaBA = await annotationNotice("alpha", alphaB, alphaA);

  const history = analyzeRevertedVersionHistory([alphaAB, betaAB, alphaBA]);
  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 0);
  assert.equal(history.entries[2].server, "alpha");
  assert.equal(history.entries[2].previousOccurrence?.index, 0);

  for (const [before, after] of [
    [alphaB, undefined],
    [null, alphaA],
    [undefined, undefined],
    [betaB, alphaA],
  ]) {
    const html = await renderAnnotationSection(alphaBA, before, after);
    assertOrdinaryWarning(html, alphaBA);
    assert.doesNotMatch(html, /Annotation changes|<ul|<li|Added|Removed/);
  }

  const verifiedReverseHtml = await renderAnnotationSection(
    alphaBA,
    alphaB,
    alphaA,
  );
  assertOrdinaryWarning(verifiedReverseHtml, alphaBA);
  assert.match(
    verifiedReverseHtml,
    /Changed &quot;readOnlyHint&quot; from false to true/,
  );
});

test("identical tool fingerprints on two servers stay separate during A to B to A return", async () => {
  const sharedA = {
    name: "lookup",
    inputSchema: { type: "object" },
    annotations: { openWorldHint: false },
  };
  const sharedB = {
    name: "lookup",
    inputSchema: { type: "object" },
    annotations: { openWorldHint: false, readOnlyHint: true },
  };

  const alphaAB = await annotationNotice("alpha", sharedA, sharedB);
  const betaAB = await annotationNotice("beta", sharedA, sharedB);
  const alphaBA = await annotationNotice("alpha", sharedB, sharedA);

  assert.equal(alphaAB.previousVersion, betaAB.previousVersion);
  assert.equal(alphaAB.currentVersion, betaAB.currentVersion);

  const history = analyzeRevertedVersionHistory([alphaAB, betaAB, alphaBA]);
  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 0);

  assert.equal(history.entries[0].status, "initial");
  assert.equal(history.entries[0].server, "alpha");
  assert.equal(history.entries[1].status, "initial");
  assert.equal(history.entries[1].server, "beta");
  assert.equal(history.entries[2].status, "returned-to-earlier-version");
  assert.equal(history.entries[2].server, "alpha");
  assert.equal(history.entries[2].previousOccurrence?.index, 0);
  assert.equal(history.entries[2].previousOccurrence?.notice.server, "alpha");

  const forwardHtml = await renderAnnotationSection(
    alphaAB,
    { ...sharedA, server: "alpha" },
    { ...sharedB, server: "alpha" },
  );
  const reverseHtml = await renderAnnotationSection(
    alphaBA,
    { ...sharedB, server: "alpha" },
    { ...sharedA, server: "alpha" },
  );
  assertOrdinaryWarning(forwardHtml, alphaAB);
  assertOrdinaryWarning(reverseHtml, alphaBA);
  assert.match(forwardHtml, /Added &quot;readOnlyHint&quot; with value true/);
  assert.match(reverseHtml, /Removed &quot;readOnlyHint&quot; with value true/);
});
