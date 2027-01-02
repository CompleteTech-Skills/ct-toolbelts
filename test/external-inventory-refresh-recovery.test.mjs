import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BROWSE_OTHER_ITEMS_ACTION,
  createOtherItemsBrowseController,
} from "../packages/picker/src/other-report-browse-actions.ts";

const warning = {
  score: "31",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};

const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const makeSnapshot = (loaded = [], staying = [], currentWarning = warning) => ({
  loaded,
  staying,
  warning: { ...currentWarning },
});

function html(view) {
  return renderNodes(view.body);
}

function assertNoUnloadOrScoreMutation(rendered, currentSnapshot, expected) {
  assert.doesNotMatch(rendered, /value="unload"/i);
  assert.doesNotMatch(rendered, /<button[^>]*>Unload/i);
  assert.match(rendered, /do not change the load score/i);
  assert.match(rendered, /cannot unload them/i);
  assert.deepEqual(currentSnapshot.warning, expected);
}

test("rejected report update leaves retained report, snapshot, filters, counts, and support state intact", () => {
  const initialReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed-loaded", tokens: 500 },
      { kind: "tool", name: "managed-retained", tokens: 400 },
      { kind: "tool", name: "ext-alpha", tokens: 120 },
      { kind: "tool", name: "ext-beta", tokens: 0 },
      { kind: "tool", name: "ext-unknown", tokens: null },
      { kind: "skill", name: "ext-skill", tokens: 80 },
    ],
  };
  const initialSnapshot = makeSnapshot(
    [row("l-1", "skill", "managed-loaded", 50)],
    [row("s-1", "tool", "managed-retained", 25)],
  );
  const warningBefore = structuredClone(initialSnapshot.warning);

  const controller = createOtherItemsBrowseController({
    report: initialReport,
    snapshot: initialSnapshot,
    navigation: { kind: "tool", size: "any", expanded: true },
  });

  const before = controller.current();
  assert.equal(before.accepted, true);
  assert.equal(before.totalCount, 4);
  assert.equal(before.visibleCount, 3);
  assert.equal(before.view.announcement, "Showing 3 of 4 external items.");
  const beforeHtml = html(before.view);
  assert.match(
    beforeHtml,
    /Partial report, 4 items: about 200 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    beforeHtml,
    /Filtered subtotal: about 120 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(beforeHtml, /tool ext-alpha: about 120 tokens \(estimate\)/);
  assert.match(beforeHtml, /tool ext-beta: about 0 tokens \(estimate\)/);
  assert.match(beforeHtml, /tool ext-unknown: Size not known/);
  assert.doesNotMatch(beforeHtml, /managed-loaded/);
  assert.doesNotMatch(beforeHtml, /managed-retained/);
  assert.doesNotMatch(beforeHtml, /ext-skill/);

  // Attempt to update both the attributed loaded/retained names and an invalid report at once.
  const rejectedReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed-loaded-v2", tokens: 100 },
      { kind: "tool", name: "managed-retained-v2", tokens: 200 },
      { kind: "tool", name: "bad-tool", tokens: -5 },
    ],
  };
  const rejectedSnapshot = makeSnapshot(
    [row("l-2", "skill", "managed-loaded-v2", 60)],
    [row("s-2", "tool", "managed-retained-v2", 30)],
  );

  assert.throws(
    () =>
      controller.update({
        report: rejectedReport,
        snapshot: rejectedSnapshot,
      }),
    {
      name: "RangeError",
      message: "Item token size must be a finite non-negative number or null",
    },
  );

  // Subsequent reads and browse actions must still see the last good report and snapshot.
  const afterFailure = controller.current();
  assert.equal(afterFailure.accepted, true);
  assert.deepEqual(afterFailure.navigation, {
    kind: "tool",
    size: "any",
    expanded: true,
  });
  assert.equal(afterFailure.totalCount, 4);
  assert.equal(afterFailure.visibleCount, 3);
  assert.equal(
    afterFailure.view.announcement,
    "Showing 3 of 4 external items.",
  );
  const afterFailureHtml = html(afterFailure.view);
  assert.match(
    afterFailureHtml,
    /tool ext-alpha: about 120 tokens \(estimate\)/,
  );
  assert.match(afterFailureHtml, /tool ext-beta: about 0 tokens \(estimate\)/);
  assert.match(afterFailureHtml, /tool ext-unknown: Size not known/);
  assert.doesNotMatch(afterFailureHtml, /bad-tool/);
  assert.doesNotMatch(afterFailureHtml, /managed-loaded/);
  assert.doesNotMatch(afterFailureHtml, /managed-retained/);

  const browsedAfterFailure = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["skill"],
    size: ["known"],
  });
  assert.equal(browsedAfterFailure.accepted, true);
  assert.equal(browsedAfterFailure.totalCount, 4);
  assert.equal(browsedAfterFailure.visibleCount, 1);
  assert.equal(
    browsedAfterFailure.view.announcement,
    "Showing 1 of 4 external items.",
  );
  assert.match(
    html(browsedAfterFailure.view),
    /skill ext-skill: about 80 tokens \(estimate\)/,
  );
  assert.doesNotMatch(html(browsedAfterFailure.view), /bad-tool/);

  assertNoUnloadOrScoreMutation(
    afterFailureHtml,
    initialSnapshot,
    warningBefore,
  );
});

test("retry with valid zero, unknown, and positive sizes is detached from later input mutations and supports separate updates", () => {
  const initialReport = {
    supported: true,
    items: [
      { kind: "skill", name: "old-loaded", tokens: 300 },
      { kind: "tool", name: "old-retained", tokens: 200 },
      { kind: "tool", name: "ext-initial", tokens: 90 },
    ],
  };
  const initialSnapshot = makeSnapshot(
    [row("l-1", "skill", "old-loaded", 40)],
    [row("s-1", "tool", "old-retained", 20)],
  );
  const controller = createOtherItemsBrowseController({
    report: initialReport,
    snapshot: initialSnapshot,
    navigation: { kind: "any", size: "any", expanded: true },
  });

  // Mutating original init inputs must not affect the controller.
  initialReport.items.push({
    kind: "tool",
    name: "corrupted-init",
    tokens: -1,
  });
  initialSnapshot.loaded.push(row("l-mut", "tool", "ext-initial", 1));
  const afterInitMutation = controller.current();
  assert.equal(afterInitMutation.totalCount, 1);
  assert.match(
    html(afterInitMutation.view),
    /tool ext-initial: about 90 tokens \(estimate\)/,
  );

  // Reject a combined update first.
  assert.throws(
    () =>
      controller.update({
        report: {
          supported: true,
          items: [{ kind: "tool", name: "bad-retry", tokens: Number.NaN }],
        },
        snapshot: makeSnapshot(
          [row("l-bad", "skill", "bad-loaded", 10)],
          [row("s-bad", "tool", "bad-retained", 10)],
        ),
      }),
    RangeError,
  );

  // Retry with valid zero, unknown, and positive sizes plus new attributed names.
  const retryReport = {
    supported: true,
    items: [
      { kind: "skill", name: "retry-loaded", tokens: 500 },
      { kind: "tool", name: "retry-retained", tokens: 400 },
      { kind: "tool", name: "ext-zero", tokens: 0 },
      { kind: "tool", name: "ext-unknown", tokens: null },
      { kind: "skill", name: "ext-positive", tokens: 150 },
    ],
  };
  const retrySnapshot = makeSnapshot(
    [row("l-2", "skill", "retry-loaded", 45)],
    [row("s-2", "tool", "retry-retained", 25)],
  );
  const warningBefore = structuredClone(retrySnapshot.warning);

  const recovered = controller.update({
    report: retryReport,
    snapshot: retrySnapshot,
  });
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.totalCount, 3);
  assert.equal(recovered.visibleCount, 3);
  assert.equal(recovered.view.announcement, "Showing 3 of 3 external items.");
  const recoveredHtml = html(recovered.view);
  assert.match(
    recoveredHtml,
    /Partial report, 3 items: about 150 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    recoveredHtml,
    /Filtered subtotal: about 150 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(recoveredHtml, /tool ext-zero: about 0 tokens \(estimate\)/);
  assert.match(recoveredHtml, /tool ext-unknown: Size not known/);
  assert.match(
    recoveredHtml,
    /skill ext-positive: about 150 tokens \(estimate\)/,
  );
  assert.doesNotMatch(recoveredHtml, /retry-loaded/);
  assert.doesNotMatch(recoveredHtml, /retry-retained/);
  assertNoUnloadOrScoreMutation(recoveredHtml, retrySnapshot, warningBefore);

  // Mutate the original arrays and item objects after commit.
  retryReport.items[2].tokens = -999;
  retryReport.items[4].name = "mutated-name";
  retryReport.items.push({ kind: "tool", name: "injected-item", tokens: 999 });
  retrySnapshot.loaded.length = 0;
  retrySnapshot.staying[0].name = "mutated-retained";
  retrySnapshot.warning.score = "99";

  const stillDetached = controller.current();
  assert.equal(stillDetached.totalCount, 3);
  assert.equal(stillDetached.visibleCount, 3);
  const detachedHtml = html(stillDetached.view);
  assert.match(detachedHtml, /tool ext-zero: about 0 tokens \(estimate\)/);
  assert.match(detachedHtml, /tool ext-unknown: Size not known/);
  assert.match(
    detachedHtml,
    /skill ext-positive: about 150 tokens \(estimate\)/,
  );
  assert.doesNotMatch(detachedHtml, /mutated-name/);
  assert.doesNotMatch(detachedHtml, /injected-item/);
  assert.doesNotMatch(detachedHtml, /retry-loaded/);
  assert.doesNotMatch(detachedHtml, /retry-retained/);

  // Send separate updates: first report only, then snapshot only.
  const reportOnly = {
    supported: true,
    items: [
      { kind: "skill", name: "retry-loaded", tokens: 300 },
      { kind: "tool", name: "retry-retained", tokens: 200 },
      { kind: "tool", name: "solo-zero", tokens: 0 },
      { kind: "tool", name: "solo-positive", tokens: 250 },
    ],
  };
  const afterReportOnly = controller.update({ report: reportOnly });
  assert.equal(afterReportOnly.accepted, true);
  assert.equal(afterReportOnly.totalCount, 2);
  assert.equal(afterReportOnly.visibleCount, 2);
  assert.equal(
    afterReportOnly.view.announcement,
    "Showing 2 of 2 external items.",
  );
  const reportOnlyHtml = html(afterReportOnly.view);
  assert.match(
    reportOnlyHtml,
    /Partial report, 2 items: about 250 tokens \(estimate\)/,
  );
  assert.match(
    reportOnlyHtml,
    /Filtered subtotal: about 250 tokens \(estimate\)/,
  );
  assert.match(reportOnlyHtml, /tool solo-zero: about 0 tokens \(estimate\)/);
  assert.match(
    reportOnlyHtml,
    /tool solo-positive: about 250 tokens \(estimate\)/,
  );
  assert.doesNotMatch(reportOnlyHtml, /retry-loaded/);
  assert.doesNotMatch(reportOnlyHtml, /retry-retained/);

  const snapshotOnly = makeSnapshot(
    [row("l-3", "tool", "solo-zero", 10)],
    [row("s-3", "skill", "retry-loaded", 20)],
  );
  const afterSnapshotOnly = controller.update({ snapshot: snapshotOnly });
  assert.equal(afterSnapshotOnly.accepted, true);
  assert.equal(afterSnapshotOnly.totalCount, 2);
  assert.equal(afterSnapshotOnly.visibleCount, 2);
  assert.equal(
    afterSnapshotOnly.view.announcement,
    "Showing 2 of 2 external items.",
  );
  const snapshotOnlyHtml = html(afterSnapshotOnly.view);
  assert.match(
    snapshotOnlyHtml,
    /Partial report, 2 items: about 450 tokens \(estimate\)/,
  );
  assert.match(
    snapshotOnlyHtml,
    /Filtered subtotal: about 450 tokens \(estimate\)/,
  );
  assert.match(
    snapshotOnlyHtml,
    /tool retry-retained: about 200 tokens \(estimate\)/,
  );
  assert.match(
    snapshotOnlyHtml,
    /tool solo-positive: about 250 tokens \(estimate\)/,
  );
  assert.doesNotMatch(snapshotOnlyHtml, /solo-zero/);
  assert.doesNotMatch(snapshotOnlyHtml, /retry-loaded/);
});

test("preserves support state, filters, and announcements through loss, rejected retry, and restoration of reporting", () => {
  const controller = createOtherItemsBrowseController({
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "managed-a", tokens: 300 },
        { kind: "tool", name: "tool-pos", tokens: 100 },
        { kind: "tool", name: "tool-zero", tokens: 0 },
        { kind: "tool", name: "tool-unk", tokens: null },
        { kind: "skill", name: "skill-pos", tokens: 75 },
      ],
    },
    snapshot: makeSnapshot([row("l-1", "skill", "managed-a", 30)], []),
    navigation: { kind: "tool", size: "known", expanded: true },
  });

  const initial = controller.current();
  assert.equal(initial.totalCount, 4);
  assert.equal(initial.visibleCount, 2);
  assert.equal(initial.view.announcement, "Showing 2 of 4 external items.");
  assert.match(
    html(initial.view),
    /Filtered subtotal: about 100 tokens \(estimate\)/,
  );

  // Loss of reporting.
  const lost = controller.update({
    report: { supported: false, reason: "agent disconnected" },
  });
  assert.equal(lost.accepted, true);
  assert.equal(lost.totalCount, null);
  assert.equal(lost.visibleCount, null);
  assert.equal(
    lost.view.announcement,
    "Other item reporting is no longer supported.",
  );
  assert.match(html(lost.view), /agent disconnected/);
  assert.doesNotMatch(html(lost.view), /tool-pos/);

  // Rejected report while unsupported must keep unsupported state and prior snapshot.
  assert.throws(
    () =>
      controller.update({
        report: {
          supported: true,
          items: [{ kind: "tool", name: "bad-restore", tokens: Infinity }],
        },
        snapshot: makeSnapshot([row("l-2", "tool", "tool-pos", 30)], []),
      }),
    RangeError,
  );

  const stillUnsupported = controller.current();
  assert.equal(stillUnsupported.totalCount, null);
  assert.equal(stillUnsupported.visibleCount, null);
  assert.equal(
    stillUnsupported.view.announcement,
    "Other item reporting is not supported.",
  );
  assert.match(html(stillUnsupported.view), /agent disconnected/);

  const deniedBrowse = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["skill"],
    size: ["any"],
  });
  assert.equal(deniedBrowse.accepted, false);
  assert.equal(deniedBrowse.reason, "reporting-unsupported");
  assert.equal(
    deniedBrowse.view.announcement,
    "Other item reporting is not supported.",
  );
  assert.deepEqual(deniedBrowse.navigation, {
    kind: "tool",
    size: "known",
    expanded: true,
  });

  // Restore reporting with a valid report; prior snapshot and filters remain active.
  const restored = controller.update({
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "managed-a", tokens: 300 },
        { kind: "tool", name: "restored-pos", tokens: 400 },
        { kind: "tool", name: "restored-zero", tokens: 0 },
        { kind: "tool", name: "restored-unk", tokens: null },
        { kind: "skill", name: "restored-skill", tokens: 50 },
      ],
    },
  });
  assert.equal(restored.accepted, true);
  assert.deepEqual(restored.navigation, {
    kind: "tool",
    size: "known",
    expanded: true,
  });
  assert.equal(restored.totalCount, 4);
  assert.equal(restored.visibleCount, 2);
  assert.equal(restored.view.announcement, "Showing 2 of 4 external items.");
  const restoredHtml = html(restored.view);
  assert.match(
    restoredHtml,
    /Partial report, 4 items: about 450 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    restoredHtml,
    /Filtered subtotal: about 400 tokens \(estimate\)/,
  );
  assert.match(
    restoredHtml,
    /tool restored-pos: about 400 tokens \(estimate\)/,
  );
  assert.match(restoredHtml, /tool restored-zero: about 0 tokens \(estimate\)/);
  assert.doesNotMatch(restoredHtml, /managed-a/);
  assert.doesNotMatch(restoredHtml, /restored-unk/);
  assert.doesNotMatch(restoredHtml, /restored-skill/);
  assert.doesNotMatch(restoredHtml, /value="unload"/i);
  assert.doesNotMatch(restoredHtml, /<button[^>]*>Unload/i);
});
