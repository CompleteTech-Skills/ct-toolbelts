import test from "node:test";
import assert from "node:assert/strict";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  createBeltReviewProviderNavigation,
} from "../packages/picker/src/belt-review-provider-navigation.ts";
import { compareBeltReviewProviders } from "../packages/picker/src/belt-review-provider-reassignment.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const decision = (outcome) => ({
  outcome,
  reason: `Fictional ${outcome} decision for presentation review.`,
  requiresHumanApproval: outcome !== "allowed",
});

const item = (overrides) => ({
  id: overrides.id,
  kind: "skill",
  name: overrides.name ?? overrides.id,
  version: overrides.version,
  provider: overrides.provider ?? null,
  trust: overrides.trust ?? "Unverified",
  flags: overrides.flags ?? [],
  decision: overrides.decision ?? decision("approval-required"),
});

const request = (items) => ({
  requestId: "fictional-provider-review",
  belt: "fictional-belt",
  items,
});

const action = (name, requestId, group) => ({
  action: [name],
  request: [requestId],
  ...(group === undefined ? {} : { group: [group] }),
});

test("provider focus survives same-name unknown-to-known reassignment and unknown-group removal", () => {
  const initial = request([
    item({ id: "alpha-existing", provider: "Alpha", version: "alpha-v1" }),
    item({
      id: "same-name-one",
      name: "shared-tool",
      version: "fictional-v1",
      flags: ["review-one"],
    }),
    item({
      id: "same-name-two",
      name: "shared-tool",
      version: "fictional-v2",
      flags: ["review-two", "changed-origin"],
    }),
    item({
      id: "already-allowed",
      name: "approved-earlier",
      provider: "Alpha",
      version: "covered-v1",
      decision: decision("allowed"),
    }),
  ]);

  const navigation = createBeltReviewProviderNavigation(initial);
  const initialGroups = navigation.state().groups;
  const alpha = initialGroups.find((group) => group.provider === "Alpha");
  const unknown = initialGroups.find((group) => group.provider === null);
  assert.ok(alpha);
  assert.ok(unknown);
  assert.equal(unknown.count, 2);
  navigation.handle(
    action(
      BELT_REVIEW_PROVIDER_FOCUS_ACTION,
      initial.requestId,
      unknown.targetId,
    ),
  );
  assert.equal(navigation.state().focusedKey, unknown.key);

  const afterFirstMove = request(
    initial.items.map((entry) =>
      entry.id === "same-name-one" ? { ...entry, provider: "Alpha" } : entry,
    ),
  );
  const firstComparison = compareBeltReviewProviders(initial, afterFirstMove);
  assert.equal(firstComparison.status, "compared");
  assert.equal(firstComparison.readOnly, true);
  assert.deepEqual(
    firstComparison.unknownToKnown.map((entry) => entry.id),
    ["same-name-one"],
  );
  assert.equal(firstComparison.unknownToKnown[0].name, "shared-tool");
  assert.equal(
    firstComparison.unknownToKnown[0].previousVersion,
    "fictional-v1",
  );
  assert.deepEqual(firstComparison.unknownToKnown[0].previousFlags, [
    "review-one",
  ]);
  assert.equal(firstComparison.unknownToKnown[0].version, "fictional-v1");
  assert.deepEqual(firstComparison.unknownToKnown[0].flags, ["review-one"]);

  const firstHtml = renderPage(navigation.refresh(afterFirstMove));
  const reassignedGroups = navigation.state().groups;
  const alphaAfterMove = reassignedGroups.find(
    (group) => group.provider === "Alpha",
  );
  const unknownAfterMove = reassignedGroups.find(
    (group) => group.provider === null,
  );
  assert.ok(alphaAfterMove);
  assert.ok(unknownAfterMove);
  assert.equal(alphaAfterMove.count, 2);
  assert.equal(unknownAfterMove.count, 1);
  assert.equal(navigation.state().focusedKey, unknownAfterMove.key);
  assert.match(firstHtml, /Alpha \(2\)/);
  assert.match(firstHtml, /Provider not known \(1\)/);
  assert.match(firstHtml, /Version: fictional-v1/);
  assert.match(firstHtml, /Flags: review-one/);
  assert.match(firstHtml, /Version: fictional-v2/);
  assert.match(firstHtml, /Flags: review-two, changed-origin/);
  assert.doesNotMatch(firstHtml, /approved-earlier/);
  assert.match(firstHtml, /Previous provider group/);
  assert.doesNotMatch(firstHtml, /Next provider group/);

  navigation.handle(
    action(BELT_REVIEW_PROVIDER_PREVIOUS_ACTION, afterFirstMove.requestId),
  );
  assert.equal(navigation.state().focusedKey, alphaAfterMove.key);
  navigation.handle(
    action(BELT_REVIEW_PROVIDER_NEXT_ACTION, afterFirstMove.requestId),
  );
  assert.equal(navigation.state().focusedKey, unknownAfterMove.key);

  const afterLastUnknownResolved = request(
    afterFirstMove.items.map((entry) =>
      entry.id === "same-name-two" ? { ...entry, provider: "Beta" } : entry,
    ),
  );
  const finalComparison = compareBeltReviewProviders(
    afterFirstMove,
    afterLastUnknownResolved,
  );
  assert.equal(finalComparison.status, "compared");
  assert.deepEqual(
    finalComparison.unknownToKnown.map((entry) => entry.id),
    ["same-name-two"],
  );
  assert.equal(
    finalComparison.unknownToKnown[0].previousVersion,
    "fictional-v2",
  );
  assert.deepEqual(finalComparison.unknownToKnown[0].previousFlags, [
    "review-two",
    "changed-origin",
  ]);
  assert.equal(finalComparison.unknownToKnown[0].version, "fictional-v2");
  assert.deepEqual(finalComparison.unknownToKnown[0].flags, [
    "review-two",
    "changed-origin",
  ]);

  const finalHtml = renderPage(navigation.refresh(afterLastUnknownResolved));
  const finalState = navigation.state();
  assert.deepEqual(
    finalState.groups.map((group) => [group.provider, group.count]),
    [
      ["Alpha", 2],
      ["Beta", 1],
    ],
  );
  const currentFocusedGroup = finalState.groups.find(
    (group) => group.key === finalState.focusedKey,
  );
  assert.ok(currentFocusedGroup);
  assert.equal(currentFocusedGroup.provider, "Alpha");
  assert.equal(finalState.focusedTargetId, currentFocusedGroup.targetId);
  assert.match(finalHtml, /Alpha \(2\)/);
  assert.match(finalHtml, /Beta \(1\)/);
  assert.doesNotMatch(finalHtml, /Provider not known/);
  assert.match(finalHtml, /Next provider group/);
  assert.doesNotMatch(finalHtml, /Previous provider group/);
  assert.match(finalHtml, /Version: fictional-v1/);
  assert.match(finalHtml, /Flags: review-one/);
  assert.match(finalHtml, /Version: fictional-v2/);
  assert.match(finalHtml, /Flags: review-two, changed-origin/);
  assert.doesNotMatch(finalHtml, /approved-earlier/);
  navigation.handle(
    action(
      BELT_REVIEW_PROVIDER_NEXT_ACTION,
      afterLastUnknownResolved.requestId,
    ),
  );
  assert.equal(
    navigation.state().groups[navigation.state().focusedIndex].provider,
    "Beta",
  );
  navigation.handle(
    action(
      BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
      afterLastUnknownResolved.requestId,
    ),
  );
  assert.equal(
    navigation.state().groups[navigation.state().focusedIndex].provider,
    "Alpha",
  );
});
