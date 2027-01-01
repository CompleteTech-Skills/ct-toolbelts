import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { previewUnloadNextLevel } from "../packages/picker/src/unload-next-level-preview.ts";
import {
  reviewUnloadReclaimedSpace,
  withUnloadReclaimedSpaceReview,
} from "../packages/picker/src/unload-reclaimed-space-review.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const target = {
  kind: "tool",
  serverId: "web",
  name: "search",
  tokens: 600,
  loaded: true,
  resident: false,
};
const tied = { ...target, serverId: "docs" };
const small = {
  kind: "skill",
  name: "apply",
  tokens: 200,
  loaded: true,
  resident: false,
};
const retained = {
  ...small,
  name: "notes",
  tokens: 135,
  loaded: false,
  inContext: true,
};
const targetId = usageItemId(target);
const remainingIds = [usageItemId(tied), usageItemId(small)];
const ids = (items) => items.map((item) => item.id);

function reportedState(items) {
  const session = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(session, { basis: "reported", items });
}

function rows(view, heading) {
  const section = view.body.find(
    (node) =>
      node.tag === "section" &&
      node.children.some(
        (child) => child.tag === "h2" && child.children[0] === heading,
      ),
  );
  return section.children.find((child) => child.tag === "ul").children;
}

function checkView(view, { loaded, staying, warning }) {
  const { main } = renderUpdate(view);
  assert.ok(
    main.includes(
      `<strong>${warning.symbol} ${warning.label}</strong> ${warning.score}</p>`,
    ),
  );
  assert.equal(main.match(/<button\b/g)?.length, loaded.length);
  const text = (row) =>
    `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`;
  assert.deepEqual(
    rows(view, "Unloaded, but still counting").map((row) => row.children),
    staying.map((item) => [text(item)]),
  );

  const items = rows(view, "Loaded items");
  assert.equal(items.length, loaded.length);
  return items.map(({ children }, index) => {
    const item = loaded[index];
    assert.equal(
      children.find((node) => node.tag === "span").children[0],
      text(item),
    );
    const form = children.find((node) => node.tag === "form");
    const button = form.children.find((node) => node.tag === "button");
    assert.equal(button.attrs.id, unloadControlId(item.id));
    assert.equal(button.attrs.type, "submit");
    assert.equal(button.attrs.disabled, undefined);
    assert.deepEqual(button.children, [`Unload ${item.name}`]);
    const values = {};
    for (const { tag, attrs } of form.children) {
      if (tag === "input") (values[attrs.name] ??= []).push(attrs.value);
    }
    assert.deepEqual(values, { action: ["unload"], item: [item.id] });
    return values;
  });
}

for (const stays of [false, true]) {
  const outcome = stays ? "stays in context" : "leaves context";
  test(`the preview and unload review agree when web/search ${outcome}`, async () => {
    let state = reportedState([small, target, retained, tied]);
    const before = buildLoadedSnapshot(state);
    const original = structuredClone(before);
    assert.deepEqual(ids(before.loaded), [
      usageItemId(tied),
      targetId,
      usageItemId(small),
    ]);
    assert.deepEqual(ids(before.staying), [usageItemId(retained)]);
    // At 10,000 tokens the score is half the item count plus tokens / 40.
    // Removing 600 tokens takes 40.375 to 24.875, just below Warning.
    assert.equal(before.warning.score, "40.4");
    assert.equal(before.warning.level, "warning");

    // Project from a separate complete report. Only the selected tool has a prediction.
    const projected = buildLoadedSnapshot(
      reportedState([
        tied,
        small,
        retained,
        ...(stays ? [{ ...target, loaded: false, inContext: true }] : []),
      ]),
    );
    const preview = previewUnloadNextLevel(before, {
      [targetId]: {
        status: "known",
        warning: projected.warning,
        staysInContext: ids(projected.staying).includes(targetId),
      },
    });
    assert.deepEqual(before, original);
    assert.deepEqual(preview.currentWarning, before.warning);
    assert.deepEqual(
      preview.items.map((item) => item.row),
      original.loaded,
    );
    assert.deepEqual(preview.unknownItemIds, remainingIds);
    assert.deepEqual(preview.loweringItemIds, stays ? [] : [targetId]);
    assert.deepEqual(preview.stayingItemIds, stays ? [targetId] : []);
    const prediction = preview.items[1];
    assert.equal(prediction.effect, stays ? "same-level" : "lowers-level");
    assert.equal(prediction.couldLowerLevel, !stays);
    assert.equal(prediction.staysInContext, stays);
    assert.deepEqual(prediction.projectedWarning, projected.warning);
    assert.equal(prediction.projectedWarning.score, stays ? "40.4" : "24.9");
    assert.equal(prediction.projectedWarning.level, stays ? "warning" : "good");
    checkView(preview.view, original);
    const targetRow = rows(preview.view, "Loaded items")[1];
    const summary = targetRow.children.find((node) => node.tag === "p")
      .children[0];
    assert.equal(summary, prediction.summary);
    assert.match(
      summary,
      stays
        ? /40\.4 \(Warning\).*Expected to stay in context/
        : /24\.9 \(Good\).*could lower warning/,
    );

    // Submit the second tied form from the ordinary picker. Capture its two reads.
    const [, action] = checkView(loadedItemsView(before), original);
    const calls = [];
    const reads = [];
    const view = await handleUnload(action, {
      async read() {
        calls.push("read");
        const snapshot = {
          ...buildLoadedSnapshot(state),
          contextItems: state.context.items,
        };
        reads.push(snapshot);
        return snapshot;
      },
      async unload(id) {
        calls.push(id);
        state = applyUsageContext(state, {
          basis: "reported",
          items: [{ ...target, loaded: false, inContext: stays }],
        });
        return { ok: true };
      },
    });
    assert.deepEqual(calls, ["read", targetId, "read"]);
    const [observed, refreshed] = reads;
    assert.deepEqual(observed.warning, preview.currentWarning);
    assert.deepEqual(refreshed.warning, prediction.projectedWarning);
    assert.deepEqual(refreshed.loaded, projected.loaded);
    assert.deepEqual(refreshed.staying, projected.staying);
    assert.deepEqual(ids(refreshed.loaded), remainingIds);
    assert.deepEqual(
      ids(refreshed.staying),
      stays ? [targetId, usageItemId(retained)] : [usageItemId(retained)],
    );
    checkView(view, refreshed);
    assert.ok(view.announcement.includes(stays ? "40.4 Warning" : "24.9 Good"));
    assert.ok(
      view.announcement.includes(
        stays ? "Still counting: web/search, notes." : "Still counting: notes.",
      ),
    );

    const review = reviewUnloadReclaimedSpace({
      before: observed,
      refreshed,
      requestedId: action.item[0],
      unloadAccepted: true,
    });
    assert.ok(review);
    assert.deepEqual(review.requested, prediction.row);
    assert.equal(
      review.requestedStatus,
      stays ? "still in context" : "disappeared",
    );
    assert.equal(review.beforeTokens, 1535);
    assert.equal(review.refreshedTokens, stays ? 1535 : 935);
    assert.equal(review.netReclaimedTokens, stays ? 0 : 600);
    assert.equal(review.requestedChange, stays ? 0 : -600);
    assert.equal(review.netChange, review.requestedChange);
    assert.equal(review.otherChange, 0);
    assert.equal(review.beforeScore, preview.currentWarning.score);
    assert.equal(review.refreshedScore, prediction.projectedWarning.score);
    assert.deepEqual(review.staying, refreshed.staying);
    assert.deepEqual(review.disappeared, stays ? [] : [prediction.row]);
    const reviewed = withUnloadReclaimedSpaceReview(view, review);
    checkView(reviewed, refreshed);
    assert.ok(
      reviewed.announcement.includes(
        stays ? "reclaimed no space" : "reclaimed about 600 tokens",
      ),
    );
  });
}
