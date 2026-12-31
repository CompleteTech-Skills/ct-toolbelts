import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  createSourceReviewReturnPosition,
  OPEN_SOURCE_REVIEW_ENTRY_ACTION,
} from "../packages/picker/src/source-review-return-position.ts";

const source = (id, name, overrides = {}) => ({
  id,
  name,
  connector: "skills-directory",
  baseUrl: `https://${id}.example`,
  enabled: true,
  saveResults: false,
  dailyLimit: 20,
  ...overrides,
});

function formsOf(view) {
  const forms = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tag === "form") {
      const fields = {};
      let buttonText = "";
      const walk = (child) => {
        if (!child || typeof child !== "object") return;
        if (child.tag === "input" && child.attrs?.type === "hidden") {
          const name = child.attrs.name;
          const value = child.attrs.value;
          fields[name] = fields[name] ? [...fields[name], value] : [value];
        }
        if (child.tag === "button") {
          buttonText = child.children
            .filter((part) => typeof part === "string")
            .join("");
        }
        for (const nested of child.children ?? []) walk(nested);
      };
      walk(node);
      forms.push({ fields, buttonText });
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  for (const node of view.body) visit(node);
  return forms;
}

function snapshot(revision, waiting, active = []) {
  return {
    state: {
      list: {
        format: 1,
        revision,
        sources: [
          source("active", "Active source", {
            baseUrl: "https://active.example/original",
            connector: "skillsmp",
          }),
          ...active,
        ],
      },
      waiting,
    },
    notices: [],
  };
}

test("return position survives a failed refresh rollback and tracks later revisions", async (t) => {
  await t.test(
    "restored snapshot keeps the selection; a later removal resumes its nearest neighbor",
    () => {
      const selected = source("selected", "Shared Catalog");
      const firstSameName = source("catalog-a", "Shared Catalog");
      const nextSameName = source("catalog-b", "Shared Catalog");
      const lastGood = snapshot(10, [
        firstSameName,
        selected,
        nextSameName,
        source("tail", "Tail Directory"),
      ]);
      let current = structuredClone(lastGood);
      const flow = createSourceReviewReturnPosition({
        readSnapshot: () => current,
      });

      const focused = flow.openEntry("selected");
      assert.equal(focused.status, "reviewing");
      assert.equal(focused.place?.sourceName, "Shared Catalog");
      assert.equal(focused.place?.changeKind, "new-source");
      assert.equal(focused.place?.revision, 10);

      // A failed refresh cannot be retained, so the supplied current snapshot is
      // the last known good source list, with the same revision and proposal.
      current = structuredClone(lastGood);
      const restored = flow.returnToInbox();
      assert.equal(restored.status, "overview");
      assert.equal(restored.returnReason, "same-entry");
      assert.equal(restored.returnTargetSourceId, "selected");
      assert.equal(restored.revision, 10);
      assert.equal(restored.proposalChanged, false);
      assert.deepEqual(flow.intentions(), []);

      // Revision 11 is a successful update that removes the selected proposal.
      // The nearest following ID wins even though all three entries share a name.
      current = snapshot(11, [
        source("catalog-a", "Shared Catalog"),
        source("catalog-b", "Shared Catalog"),
        source("tail", "Tail Directory"),
      ]);
      const returned = flow.returnToInbox();
      assert.equal(returned.returnReason, "revision-changed");
      assert.equal(returned.returnTargetSourceId, "catalog-b");
      assert.deepEqual(returned.resolvedSourceIds, ["selected"]);
      assert.equal(returned.revision, 11);
      const pendingForms = formsOf(returned.view).filter(
        (form) => form.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION,
      );
      assert.deepEqual(
        pendingForms.map((form) => form.fields.sourceId?.[0]),
        ["catalog-a", "catalog-b", "tail"],
      );
      assert.equal(
        pendingForms[1].buttonText,
        "Resume Shared Catalog (catalog-b)",
      );
      assert.deepEqual(flow.intentions(), []);
    },
  );

  await t.test(
    "a returned proposal with changed settings is re-presented under its new identity and revision",
    () => {
      const original = source("revised", "Shared Catalog", {
        baseUrl: "https://catalog.example/v1",
      });
      let current = snapshot(20, [
        source("neighbor", "Shared Catalog"),
        original,
      ]);
      const originalActive = structuredClone(current.state.list.sources);
      const flow = createSourceReviewReturnPosition({
        readSnapshot: () => current,
      });
      const focused = flow.openEntry("revised");
      const oldAccept = formsOf(focused.view).find(
        (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
      );
      assert.ok(oldAccept);
      assert.equal(oldAccept.fields.revision[0], "20");
      assert.equal(oldAccept.fields.changeKind[0], "new-source");
      assert.equal(
        oldAccept.fields.entryDigest[0],
        sourceEntryDigest(original),
      );

      // Revision 21 now has an active entry with this ID and a changed pending
      // proposal. Returning must show the address-change proposal before action.
      const changed = source("revised", "Shared Catalog", {
        baseUrl: "https://catalog.example/v2",
        saveResults: true,
        dailyLimit: 75,
      });
      current = snapshot(
        21,
        [source("neighbor", "Shared Catalog"), changed],
        [
          source("revised", "Shared Catalog", {
            baseUrl: "https://catalog.example/active",
          }),
        ],
      );
      const returned = flow.returnToInbox();
      assert.equal(returned.returnReason, "proposal-changed");
      assert.equal(returned.returnTargetSourceId, "revised");
      assert.equal(returned.revision, 21);
      assert.equal(returned.requiresReviewBeforeIntention, true);
      const html = renderNodes(returned.view.body);
      assert.match(html, /Updated proposal: Shared Catalog \(revised\)/);
      assert.match(html, /https:\/\/catalog\.example\/v2/);
      assert.match(html, /Changed address/);
      const returnedForms = formsOf(returned.view);
      const changedAccept = returnedForms.find(
        (form) =>
          form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
          form.fields.sourceId?.[0] === "revised",
      );
      assert.ok(changedAccept);
      assert.equal(changedAccept.fields.revision[0], "21");
      assert.equal(changedAccept.fields.changeKind[0], "address-changed");
      assert.notEqual(
        changedAccept.fields.entryDigest[0],
        oldAccept.fields.entryDigest[0],
      );
      assert.equal(
        returnedForms.find(
          (form) =>
            form.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION &&
            form.fields.sourceId?.[0] === "neighbor",
        )?.buttonText,
        "Review Shared Catalog (neighbor)",
      );

      // Going back is navigation only: it records no acceptance and leaves the
      // active destination untouched, including its active URL.
      const back = formsOf(returned.view).find(
        (form) => form.fields.action?.[0] === "return-source-review-inbox",
      );
      if (back) {
        const navigated = flow.submit(back.fields);
        assert.equal(navigated.status, "overview");
        assert.equal(navigated.returnTargetSourceId, "revised");
      } else {
        const navigated = flow.returnToInbox();
        assert.equal(navigated.status, "overview");
      }
      assert.deepEqual(flow.intentions(), []);
      assert.deepEqual(current.state.list.sources, [
        ...originalActive.slice(0, 1),
        source("revised", "Shared Catalog", {
          baseUrl: "https://catalog.example/active",
        }),
      ]);
      assert.equal(
        current.state.waiting[1].baseUrl,
        "https://catalog.example/v2",
      );
    },
  );

  await t.test(
    "a successful revision with no pending proposals returns to an empty inbox without accepting",
    () => {
      let current = snapshot(30, [
        source("selected", "Shared Catalog"),
        source("neighbor", "Shared Catalog"),
      ]);
      const before = structuredClone(current);
      const flow = createSourceReviewReturnPosition({
        readSnapshot: () => current,
      });
      flow.openEntry("selected");
      current = snapshot(31, []);

      const returned = flow.returnToInbox();
      assert.equal(returned.returnReason, "empty-inbox");
      assert.equal(returned.returnTargetSourceId, null);
      assert.equal(returned.revision, 31);
      assert.deepEqual(returned.resolvedSourceIds, ["selected", "neighbor"]);
      assert.match(
        renderNodes(returned.view.body),
        /No pending sources remain/,
      );
      assert.deepEqual(flow.intentions(), []);
      assert.deepEqual(current.state.list.sources, before.state.list.sources);
      assert.deepEqual(current.state.waiting, []);
    },
  );
});
