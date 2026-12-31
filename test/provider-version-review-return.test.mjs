import test from "node:test";
import assert from "node:assert/strict";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
} from "../packages/picker/src/belt-review-provider-navigation.ts";
import {
  PROVIDER_VERSION_OPEN_ACTION,
  PROVIDER_VERSION_RETURN_ACTION,
  createProviderVersionReviewReturn,
} from "../packages/picker/src/provider-version-review-return.ts";
import {
  PICKER_SCRIPT,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const item = (overrides) => ({
  id: overrides.id,
  kind: overrides.kind ?? "skill",
  name: overrides.name ?? overrides.id,
  version: overrides.version ?? "1.0.0",
  provider: "provider" in overrides ? overrides.provider : "Acme",
  trust: overrides.trust ?? "Trusted",
  flags: overrides.flags ?? [],
  decision: overrides.decision ?? decision("approval-required"),
  ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
});

function extractHiddenValues(html, name) {
  const pattern = new RegExp(
    `<input[^>]*\\bname="${name}"[^>]*\\bvalue="([^"]*)"`,
    "g",
  );
  return [...html.matchAll(pattern)].map((match) =>
    match[1].replaceAll("&quot;", '"').replaceAll("&#39;", "'"),
  );
}

test("moves from a provider group to member version details and back without losing the group", () => {
  const request = {
    requestId: "req-roundtrip",
    belt: "website-check",
    items: [
      item({
        id: "alpha-skill",
        name: "lint-html",
        version: "a".repeat(40),
        provider: "Alpha",
        trust: "Verified trust",
        flags: ["network", "needs-review"],
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/lint-html",
        },
      }),
      item({
        id: "beta-tool",
        kind: "tool",
        name: "check_links",
        version: "sha256:" + "b".repeat(64),
        provider: "Beta",
        trust: "Not verified",
        flags: ["writes-files"],
        origin: { kind: "tool", server: "beta-server" },
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(request);
  assert.equal(controller.state().readOnly, true);
  assert.equal(controller.state().mode, "providers");
  assert.equal(controller.state().focusedProviderLabel, "Alpha");

  // Move focus to Beta via provider navigation action.
  const betaFocusedView = controller.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-roundtrip"],
  });
  const betaFocusedHtml = renderPage(betaFocusedView);
  assert.equal(controller.state().focusedProviderLabel, "Beta");
  const betaTargetId = controller.state().focusedProviderTargetId;

  // Version, trust, and flag text remain visible on the provider group view.
  assert.match(betaFocusedHtml, /sha256:b{64}/);
  assert.match(betaFocusedHtml, /Not verified/);
  assert.match(betaFocusedHtml, /writes-files/);
  assert.match(betaFocusedHtml, /lint-html/);
  assert.match(betaFocusedHtml, /Verified trust/);
  assert.match(betaFocusedHtml, /network, needs-review/);

  // Open version details for the Beta tool via the rendered form values.
  const versionKeys = extractHiddenValues(betaFocusedHtml, "versionKey");
  assert.equal(versionKeys.length, 2);
  const betaEntry = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "beta-tool");
  assert.ok(betaEntry);
  assert.ok(versionKeys.includes(betaEntry.key));

  const detailView = controller.handle({
    action: [PROVIDER_VERSION_OPEN_ACTION],
    request: ["req-roundtrip"],
    versionKey: [betaEntry.key],
  });
  const detailHtml = renderPage(detailView);
  assert.equal(controller.state().mode, "version");
  assert.equal(controller.state().lastStatus, "opened");
  assert.equal(controller.state().activeVersionEntry?.targetId, "beta-tool");
  assert.equal(controller.state().returnToken?.requestId, "req-roundtrip");
  assert.equal(controller.state().returnToken?.providerTargetId, betaTargetId);
  assert.equal(controller.state().returnToken?.itemId, "beta-tool");
  assert.equal(controller.state().returnToken?.version, betaEntry.version);

  // Version, trust, flag, and origin remain visible on the detail view.
  assert.match(detailHtml, /check_links/);
  assert.match(detailHtml, /sha256:b{64}/);
  assert.match(detailHtml, /Not verified/);
  assert.match(detailHtml, /writes-files/);
  assert.match(detailHtml, /beta-server/);
  assert.match(detailHtml, /Needs approval/);

  // Return to the provider group via the rendered return form values.
  const returnKeys = extractHiddenValues(detailHtml, "returnKey");
  assert.equal(returnKeys.length, 1);
  assert.equal(returnKeys[0], controller.state().returnToken?.key);

  const returnedView = controller.handle({
    action: [PROVIDER_VERSION_RETURN_ACTION],
    request: ["req-roundtrip"],
    returnKey: [returnKeys[0]],
  });
  const returnedHtml = renderPage(returnedView);
  assert.equal(controller.state().mode, "providers");
  assert.equal(controller.state().lastStatus, "returned");
  assert.equal(controller.state().focusedProviderLabel, "Beta");
  assert.equal(controller.state().focusedProviderTargetId, betaTargetId);
  assert.equal(controller.state().returnToken, null);
  assert.match(returnedHtml, /sha256:b{64}/);
  assert.match(returnedHtml, /Not verified/);
  assert.match(returnedHtml, /writes-files/);

  // Navigation-only: no approval or refusal actions, no external links.
  assert.doesNotMatch(detailHtml, /approve-belt|refuse-belt/);
  assert.doesNotMatch(returnedHtml, /approve-belt|refuse-belt/);
  assert.doesNotMatch(renderNodes(detailView.body), /<a\b/);
  assert.doesNotMatch(renderNodes(returnedView.body), /<a\b/);
});

test("picker script restores browser focus to the provider group after return", async () => {
  const controller = createProviderVersionReviewReturn({
    requestId: "req-focus-return",
    belt: "focus-return-belt",
    items: [
      item({ id: "alpha", provider: "Alpha" }),
      item({ id: "beta", provider: "Beta" }),
    ],
  });
  controller.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-focus-return"],
  });
  const betaTargetId = controller.state().focusedProviderTargetId;
  assert.ok(betaTargetId);
  const betaEntry = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "beta");
  assert.ok(betaEntry);
  const details = controller.openVersion(betaEntry.key).view;
  const returnHtml = renderPage(details);
  assert.match(
    returnHtml,
    new RegExp(
      `<button id="${betaTargetId}" type="submit">Back to provider group`,
    ),
  );

  class Form {}
  class Data {
    constructor(form) {
      this.entries = Object.entries(form.values).flatMap(([key, values]) =>
        values.map((value) => [key, value]),
      );
    }
    [Symbol.iterator]() {
      return this.entries[Symbol.iterator]();
    }
  }
  class Element {
    constructor(id = "") {
      this.id = id;
      this.isElement = true;
    }
    focus() {
      document.activeElement = this;
    }
  }
  const heading = new Element("picker-heading");
  const elements = new Map();
  const main = {
    set innerHTML(html) {
      elements.clear();
      for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
        elements.set(id, new Element(id));
      }
    },
  };
  const announcement = { textContent: "" };
  const document = {
    activeElement: null,
    addEventListener(_type, listener) {
      this.submit = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return elements.get(id) ?? null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };
  class HTMLElement {
    static [Symbol.hasInstance](value) {
      return value?.isElement === true;
    }
  }
  const fetch = async (_url, options) => {
    const values = {};
    for (const [key, value] of options.body) (values[key] ??= []).push(value);
    return {
      ok: true,
      async json() {
        return renderUpdate(controller.handle(values));
      },
    };
  };
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "URLSearchParams",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, HTMLElement, Data, URLSearchParams, fetch);
  main.innerHTML = renderUpdate(details).main;

  const button = elements.get(betaTargetId);
  assert.ok(button);
  document.activeElement = button;
  const form = new Form();
  form.values = {
    action: [PROVIDER_VERSION_RETURN_ACTION],
    request: ["req-focus-return"],
    returnKey: [controller.state().returnToken.key],
  };
  await document.submit({
    target: form,
    submitter: button,
    preventDefault() {},
  });

  assert.equal(controller.state().focusedProviderTargetId, betaTargetId);
  assert.equal(document.activeElement.id, betaTargetId);
  assert.notEqual(document.activeElement, heading);
});

test("keeps two providers with the same display label distinct across open and return", () => {
  const request = {
    requestId: "req-collision",
    belt: "collision-belt",
    items: [
      item({
        id: "named-fallback",
        kind: "skill",
        name: "shared-skill",
        version: "1.0.0",
        provider: "Provider not known",
        trust: "Claimed",
        flags: ["named-provider-flag"],
        origin: {
          kind: "skill",
          repo: "github.com/named/skills",
          path: "shared",
        },
      }),
      item({
        id: "null-publisher",
        kind: "skill",
        name: "shared-skill",
        version: "1.0.0",
        provider: null,
        trust: "Unknown trust",
        flags: ["unknown-publisher-flag"],
        origin: {
          kind: "skill",
          repo: "github.com/unknown/skills",
          path: "shared",
        },
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(request);
  const groups = controller.state().providerGroups;
  assert.equal(groups.length, 2);
  assert.notEqual(groups[0].key, groups[1].key);
  assert.notEqual(groups[0].targetId, groups[1].targetId);
  assert.notEqual(groups[0].label, groups[1].label);

  const namedEntry = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "named-fallback",
    );
  const unknownEntry = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "null-publisher",
    );
  assert.ok(namedEntry && unknownEntry);

  // Open named fallback provider member and capture its return token.
  const openedNamed = controller.openVersion(namedEntry.key);
  assert.equal(openedNamed.status, "opened");
  const namedToken = openedNamed.returnToken;
  assert.match(renderPage(openedNamed.view), /named-provider-flag/);
  assert.match(renderPage(openedNamed.view), /Claimed/);

  const returnedNamed = controller.returnToGroup(namedToken.key);
  assert.equal(returnedNamed.status, "returned");
  assert.equal(returnedNamed.providerKey, groups[0].key);
  assert.equal(returnedNamed.providerTargetId, groups[0].targetId);

  // Open unknown publisher member; attempting to return with the named provider's token fails as stale.
  const openedUnknown = controller.openVersion(unknownEntry.key);
  assert.equal(openedUnknown.status, "opened");
  assert.match(renderPage(openedUnknown.view), /unknown-publisher-flag/);
  assert.match(renderPage(openedUnknown.view), /Unknown trust/);

  const staleAttempt = controller.returnToGroup(namedToken.key);
  assert.equal(staleAttempt.status, "stale");
  assert.equal(controller.state().mode, "version");
  assert.equal(
    controller.state().activeVersionEntry?.targetId,
    "null-publisher",
  );

  // Returning with its own token lands specifically on the unknown publisher group.
  const returnedUnknown = controller.returnToGroup(
    openedUnknown.returnToken.key,
  );
  assert.equal(returnedUnknown.status, "returned");
  assert.equal(returnedUnknown.providerKey, groups[1].key);
  assert.equal(returnedUnknown.providerTargetId, groups[1].targetId);
  assert.equal(controller.state().focusedProviderKey, groups[1].key);
  assert.equal(controller.state().focusedProviderTargetId, groups[1].targetId);
});

test("distinguishes equal tool names at different versions", () => {
  const versionOne = "sha256:" + "1".repeat(64);
  const versionTwo = "sha256:" + "2".repeat(64);
  const request = {
    requestId: "req-same-tool",
    belt: "tool-belt",
    items: [
      item({
        id: "tool-search-v1",
        kind: "tool",
        name: "search",
        version: versionOne,
        provider: "Acme",
        trust: "Verified",
        flags: ["flag-v1"],
        origin: { kind: "tool", server: "acme-server" },
      }),
      item({
        id: "tool-search-v2",
        kind: "tool",
        name: "search",
        version: versionTwo,
        provider: "Acme",
        trust: "Not verified",
        flags: ["flag-v2"],
        origin: { kind: "tool", server: "acme-server" },
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(request);
  const entryV1 = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "tool-search-v1",
    );
  const entryV2 = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "tool-search-v2",
    );
  assert.ok(entryV1 && entryV2);
  assert.notEqual(entryV1.key, entryV2.key);

  const openV1 = controller.openVersion(entryV1.key);
  assert.equal(openV1.status, "opened");
  const htmlV1 = renderPage(openV1.view);
  assert.match(htmlV1, new RegExp(versionOne));
  assert.doesNotMatch(htmlV1, new RegExp(versionTwo));
  assert.match(htmlV1, /Verified/);
  assert.match(htmlV1, /flag-v1/);
  assert.doesNotMatch(htmlV1, /flag-v2/);

  const openV2 = controller.openVersion(entryV2.key);
  assert.equal(openV2.status, "opened");
  const htmlV2 = renderPage(openV2.view);
  assert.match(htmlV2, new RegExp(versionTwo));
  assert.doesNotMatch(htmlV2, new RegExp(versionOne));
  assert.match(htmlV2, /Not verified/);
  assert.match(htmlV2, /flag-v2/);
  assert.doesNotMatch(htmlV2, /flag-v1/);

  assert.notEqual(openV1.returnToken.key, openV2.returnToken.key);
  assert.equal(
    controller.returnToGroup(openV1.returnToken.key).status,
    "stale",
  );
  const retV2 = controller.returnToGroup(openV2.returnToken.key);
  assert.equal(retV2.status, "returned");
  assert.equal(retV2.itemId, "tool-search-v2");
  assert.equal(controller.state().focusedProviderLabel, "Acme");
});

test("reordered members keep return bound to the owning provider group and item identity", () => {
  const memberA = item({
    id: "member-a",
    name: "alpha",
    version: "1.0.0",
    provider: "Provider B",
    trust: "Verified",
    flags: [],
  });
  const memberB = item({
    id: "member-b",
    name: "beta",
    version: "2.0.0",
    provider: "Provider B",
    trust: "Claimed",
    flags: ["check-source"],
  });
  const memberOther = item({
    id: "member-other",
    name: "other",
    version: "1.0.0",
    provider: "Provider A",
    trust: "Verified",
    flags: [],
  });

  const controller = createProviderVersionReviewReturn({
    requestId: "req-reorder-1",
    belt: "reorder-belt",
    items: [memberA, memberB, memberOther],
  });

  const entryB = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "member-b");
  assert.ok(entryB);

  const opened = controller.openVersion(entryB.key);
  assert.equal(opened.status, "opened");
  const returned = controller.returnToGroup(opened.returnToken.key);
  assert.equal(returned.status, "returned");
  assert.equal(returned.providerLabel, "Provider B");
  assert.equal(returned.itemId, "member-b");

  // Reorder members in a new request with the same provider ownership.
  controller.refresh({
    requestId: "req-reorder-2",
    belt: "reorder-belt",
    items: [memberB, memberOther, memberA],
  });
  assert.equal(controller.state().mode, "providers");
  assert.equal(controller.state().focusedProviderLabel, "Provider B");
  assert.equal(
    controller.returnToGroup(opened.returnToken.key).status,
    "stale",
  );

  // Open memberB in the reordered request and confirm it still returns to Provider B.
  const entryB2 = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "member-b");
  assert.ok(entryB2);
  const opened2 = controller.openVersion(entryB2.key);
  assert.equal(opened2.status, "opened");
  assert.match(renderPage(opened2.view), /check-source/);
  const returned2 = controller.returnToGroup(opened2.returnToken.key);
  assert.equal(returned2.status, "returned");
  assert.equal(returned2.providerLabel, "Provider B");
  assert.equal(controller.state().focusedProviderLabel, "Provider B");
});

test("replacement request moving one member invalidates old return state and rebinds to the new provider", () => {
  const movedItemBefore = item({
    id: "moved-tool",
    kind: "tool",
    name: "deploy_check",
    version: "sha256:" + "d".repeat(64),
    provider: "Alpha",
    trust: "Verified",
    flags: ["old-flag"],
    origin: { kind: "tool", server: "alpha-server" },
  });
  const stayingAlpha = item({
    id: "staying-alpha",
    name: "staying",
    version: "1.0.0",
    provider: "Alpha",
    trust: "Verified",
    flags: [],
  });
  const betaItem = item({
    id: "beta-item",
    name: "beta-skill",
    version: "1.0.0",
    provider: "Beta",
    trust: "Trusted",
    flags: [],
  });

  const controller = createProviderVersionReviewReturn({
    requestId: "req-before-move",
    belt: "move-belt",
    items: [movedItemBefore, stayingAlpha, betaItem],
  });

  const oldMovedEntry = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "moved-tool");
  assert.ok(oldMovedEntry);

  const openedBefore = controller.openVersion(oldMovedEntry.key);
  assert.equal(openedBefore.status, "opened");
  const oldReturnToken = openedBefore.returnToken;
  assert.equal(controller.state().focusedProviderLabel, "Alpha");

  // Replacement request moves moved-tool from Alpha to Beta with updated trust/flags.
  const movedItemAfter = item({
    ...movedItemBefore,
    provider: "Beta",
    trust: "Changed publisher",
    flags: ["new-flag"],
    origin: { kind: "tool", server: "beta-server" },
  });
  const refreshedView = controller.refresh({
    requestId: "req-after-move",
    belt: "move-belt",
    items: [movedItemAfter, stayingAlpha, betaItem],
  });
  assert.equal(controller.state().mode, "providers");
  assert.equal(controller.state().returnToken, null);
  assert.equal(controller.state().requestId, "req-after-move");
  assert.match(renderPage(refreshedView), /new-flag/);

  // Old return token and old version key are both stale and cause no side effects.
  const beforeStale = controller.state();
  assert.equal(controller.returnToGroup(oldReturnToken.key).status, "stale");
  assert.equal(controller.openVersion(oldMovedEntry.key).status, "stale");
  assert.equal(
    controller.state().focusedProviderKey,
    beforeStale.focusedProviderKey,
  );
  assert.equal(controller.state().mode, "providers");

  // Opening moved-tool under the new request binds return state to Beta.
  const newMovedEntry = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "moved-tool");
  assert.ok(newMovedEntry);
  const openedAfter = controller.openVersion(newMovedEntry.key);
  assert.equal(openedAfter.status, "opened");
  const detailAfterHtml = renderPage(openedAfter.view);
  assert.match(detailAfterHtml, /Changed publisher/);
  assert.match(detailAfterHtml, /new-flag/);
  assert.match(detailAfterHtml, /beta-server/);
  assert.doesNotMatch(detailAfterHtml, /old-flag/);

  const returnedAfter = controller.returnToGroup(openedAfter.returnToken.key);
  assert.equal(returnedAfter.status, "returned");
  assert.equal(returnedAfter.providerLabel, "Beta");
  assert.equal(controller.state().focusedProviderLabel, "Beta");
});

test("returning does not duplicate a question for an already covered item", () => {
  const request = {
    requestId: "req-covered",
    belt: "covered-belt",
    items: [
      item({
        id: "covered-skill",
        name: "already-approved-skill",
        version: "c".repeat(40),
        provider: "Acme",
        trust: "Verified",
        flags: ["prior-flag"],
        decision: decision("allowed"),
      }),
      item({
        id: "soft-skill",
        name: "soft-covered-skill",
        version: "e".repeat(40),
        provider: "Acme",
        trust: "Verified",
        flags: ["soft-flag"],
        decision: decision("soft-warning", "Covered by earlier approval."),
      }),
      item({
        id: "pending-skill",
        name: "new-skill",
        version: "f".repeat(40),
        provider: "Acme",
        trust: "Not verified",
        flags: ["needs-review"],
        decision: decision("approval-required"),
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(request);
  assert.deepEqual(controller.state().questionIds, ["pending-skill"]);
  assert.equal(controller.state().totalOutstanding, 1);

  const initialHtml = renderPage(controller.view());
  assert.doesNotMatch(initialHtml, /already-approved-skill/);
  assert.doesNotMatch(initialHtml, /soft-covered-skill/);
  assert.match(initialHtml, /new-skill/);

  // Inspect the already-covered item's version details directly and return.
  const coveredEntry = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "covered-skill",
    );
  assert.ok(coveredEntry);
  assert.equal(coveredEntry.pending, false);

  const openedCovered = controller.openVersion(coveredEntry.key);
  assert.equal(openedCovered.status, "opened");
  const coveredDetailHtml = renderPage(openedCovered.view);
  assert.match(coveredDetailHtml, /already-approved-skill/);
  assert.match(coveredDetailHtml, /Verified/);
  assert.match(coveredDetailHtml, /prior-flag/);
  assert.match(coveredDetailHtml, /Already covered — no new question/);

  const returnedFromCovered = controller.returnToGroup(
    openedCovered.returnToken.key,
  );
  assert.equal(returnedFromCovered.status, "returned");
  assert.deepEqual(returnedFromCovered.questionIds, ["pending-skill"]);
  assert.deepEqual(controller.state().questionIds, ["pending-skill"]);
  assert.equal(controller.state().totalOutstanding, 1);
  const afterHtml = renderPage(returnedFromCovered.view);
  assert.doesNotMatch(afterHtml, /already-approved-skill/);
  assert.doesNotMatch(afterHtml, /soft-covered-skill/);
  assert.match(afterHtml, /new-skill/);

  // Round-trip on the pending item also keeps questionIds unchanged.
  const pendingEntry = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "pending-skill",
    );
  assert.ok(pendingEntry);
  const openedPending = controller.openVersion(pendingEntry.key);
  assert.equal(openedPending.status, "opened");
  const returnedPending = controller.returnToGroup(
    openedPending.returnToken.key,
  );
  assert.equal(returnedPending.status, "returned");
  assert.deepEqual(returnedPending.questionIds, ["pending-skill"]);
  assert.equal(controller.state().totalOutstanding, 1);
});

test("covered-only providers return with no other provider target", () => {
  const request = {
    requestId: "req-covered-provider",
    belt: "covered-provider-belt",
    items: [
      item({
        id: "pending-acme",
        provider: "Acme",
        decision: decision("approval-required"),
      }),
      item({
        id: "covered-solo",
        provider: "Solo",
        decision: decision("allowed"),
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(request);
  const acmeTargetId = controller.state().focusedProviderTargetId;
  assert.ok(acmeTargetId);
  const soloEntry = controller
    .state()
    .versionNavigation.entries.find(
      (entry) => entry.targetId === "covered-solo",
    );
  assert.ok(soloEntry);
  assert.equal(soloEntry.pending, false);

  const opened = controller.openVersion(soloEntry.key);
  assert.equal(opened.status, "opened");
  assert.equal(opened.returnToken.providerKey, "p:Solo");
  assert.equal(opened.returnToken.providerTargetId, null);
  assert.notEqual(opened.returnToken.providerTargetId, acmeTargetId);

  const returned = controller.returnToGroup(opened.returnToken.key);
  assert.equal(returned.status, "returned");
  assert.equal(returned.providerKey, "p:Solo");
  assert.equal(returned.providerTargetId, null);
  assert.equal(controller.state().focusedProviderTargetId, acmeTargetId);
});

test("ignores stale requests, invalid actions, and external mutations without side effects", () => {
  const sourceFlags = ["original-flag"];
  const sourceRequest = {
    requestId: "req-guard",
    belt: "guard-belt",
    items: [
      item({
        id: "one",
        name: "item-one",
        version: "1.0.0",
        provider: "Alpha",
        trust: "Verified",
        flags: sourceFlags,
      }),
      item({
        id: "two",
        name: "item-two",
        version: "2.0.0",
        provider: "Beta",
        trust: "Claimed",
        flags: [],
      }),
    ],
  };

  const controller = createProviderVersionReviewReturn(sourceRequest);
  sourceFlags.push("mutated-flag");

  const initialKey = controller.state().focusedProviderKey;

  // Mismatched request ID is ignored.
  controller.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-other"],
  });
  assert.equal(controller.state().focusedProviderKey, initialKey);
  assert.equal(controller.state().lastStatus, "ignored");

  // Approval action is ignored.
  controller.handle({
    action: ["approve-belt"],
    request: ["req-guard"],
  });
  assert.equal(controller.state().focusedProviderKey, initialKey);
  assert.equal(controller.state().lastStatus, "ignored");

  // Missing returnKey or focus action while in version mode does not corrupt state.
  const entryOne = controller
    .state()
    .versionNavigation.entries.find((entry) => entry.targetId === "one");
  assert.ok(entryOne);
  controller.openVersion(entryOne.key);
  controller.handle({
    action: [PROVIDER_VERSION_RETURN_ACTION],
    request: ["req-guard"],
  });
  assert.equal(controller.state().mode, "version");
  assert.equal(controller.state().lastStatus, "stale");

  controller.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-guard"],
    group: [controller.state().providerGroups[1].targetId],
  });
  assert.equal(controller.state().mode, "version");
  assert.equal(controller.state().lastStatus, "ignored");

  // Mutating the caller's flags array did not leak into internal state.
  const detailHtml = renderPage(controller.view());
  assert.match(detailHtml, /original-flag/);
  assert.doesNotMatch(detailHtml, /mutated-flag/);

  // Duplicate item IDs are rejected.
  assert.throws(
    () =>
      createProviderVersionReviewReturn({
        requestId: "req-dup",
        belt: "dup-belt",
        items: [item({ id: "dup" }), item({ id: "dup" })],
      }),
    TypeError,
  );
});

test("handles an empty approval request cleanly with no flags or questions", () => {
  const controller = createProviderVersionReviewReturn({
    requestId: "req-empty",
    belt: "empty-belt",
    items: [],
  });
  assert.equal(controller.state().providerGroups.length, 0);
  assert.equal(controller.state().totalOutstanding, 0);
  assert.deepEqual(controller.state().questionIds, []);
  const html = renderPage(controller.view());
  assert.match(html, /No items need approval/);
  assert.equal(controller.returnToGroup().status, "stale");
});
