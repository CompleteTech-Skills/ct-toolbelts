import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";

function makeSnapshot() {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Link checker",
            listingUrl: "https://skills.sh/example/link-checker",
            description: "Checks broken links on a site.",
            repo: "github.com/example-org/site-skills",
            path: "skills/link-checker",
            scores: [],
          },
          {
            source: "skills.sh",
            name: "Style checker",
            listingUrl: "https://skills.sh/example/style-checker",
            description: "Checks page styles.",
            repo: "github.com/example-org/site-skills",
            path: "skills/style-checker",
            scores: [],
          },
        ],
      },
    ],
    skipped: [
      {
        source: "skillsmp",
        reason: "limit-reached",
        message: "Rate limit reached.",
      },
    ],
  });
  const candidate = {
    source: "saved",
    entry: {
      id: "belt-site-check",
      name: "Site check belt",
      description: "Checks links and styles.",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "website links" }],
        origin: "stated",
      },
      provider: { value: "Example Team", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
  const snapshot = buildSearchSelection({
    text: "check website links",
    combined,
    belts: {
      matches: rankBelts(["check website links"], [candidate]),
      next: "offer-belt",
      message: "Found 1 fitting belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
  assert.equal(
    snapshot.rows.find((row) => row.kind === "belt")?.id,
    "belt-site-check",
  );
  assert.deepEqual(snapshot.skipped, [
    {
      source: "skillsmp",
      reason: "limit-reached",
      message: "Rate limit reached.",
    },
  ]);
  return snapshot;
}

function previewResult(items) {
  return {
    score: calculateLoadScore({
      items: items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: true,
      })),
      totalContext: 10000,
    }),
    estimate: false,
    personPresent: true,
  };
}

test("a failed score preview can be retried for a skill or the fitting belt", async (t) => {
  const snapshot = makeSnapshot();
  const link = snapshot.rows.find((row) => row.name === "Link checker");
  const style = snapshot.rows.find((row) => row.name === "Style checker");
  assert.ok(link);
  assert.ok(style);

  await t.test(
    "single skill retry restores the picked identity and exact preview items",
    async () => {
      const values = { action: ["pick-items"], item: [link.id] };
      let returnState = updateSearchPreviewReturn(
        startSearchPreviewReturn(snapshot),
        snapshot,
        values,
      );
      let calls = 0;
      const resolveItems = (target) => {
        assert.equal(target.kind, "items");
        assert.deepEqual(target.ids, [link.id]);
        return {
          ok: true,
          value: {
            name: "Selected link checker",
            items: [
              {
                id: link.id,
                kind: "skill",
                name: link.name,
                provider: link.provider,
                trust: link.trust,
                tokens: 250,
              },
            ],
          },
        };
      };
      const previewScore = ({ items }) => {
        calls += 1;
        if (calls === 1) throw new Error("temporary preview failure");
        return previewResult(items);
      };

      const failed = await selectSearchResult({
        requestId: "retry-skill",
        values,
        snapshot,
        resolveItems,
        previewScore,
      });
      assert.deepEqual(failed, {
        ok: false,
        message: "Could not calculate load score preview.",
      });
      assert.equal("view" in failed, false);
      assert.equal("beltInput" in failed, false);

      const restored = returnToSearchResults(snapshot, returnState);
      assert.deepEqual(restored.selectedIds, [link.id]);
      assert.deepEqual(restored.skipped, snapshot.skipped);
      assert.match(
        renderNodes(snapshot.view.body),
        /skillsmp: Rate limit reached/,
      );
      returnState = updateSearchPreviewReturn(returnState, snapshot, values);
      assert.deepEqual(
        returnToSearchResults(snapshot, returnState).selectedIds,
        [link.id],
      );

      const retried = await selectSearchResult({
        requestId: "retry-skill",
        values,
        snapshot,
        resolveItems,
        previewScore,
      });
      assert.equal(retried.ok, true);
      assert.equal(calls, 2);
      assert.deepEqual(
        retried.target.kind === "items" ? retried.target.ids : [],
        [link.id],
      );
      assert.deepEqual(
        retried.beltInput.items.map((item) => item.id),
        [link.id],
      );
      assert.match(renderNodes(retried.view.body), /aria-label="Load score"/);
    },
  );

  await t.test(
    "whole belt retry previews only that belt's resolved items",
    async () => {
      const values = { action: ["view-belt"], belt: ["belt-site-check"] };
      let calls = 0;
      const resolvedIds = ["belt-link-skill", "belt-style-tool"];
      const resolveItems = (target) => {
        assert.equal(target.kind, "belt");
        assert.equal(target.id, "belt-site-check");
        return {
          ok: true,
          value: {
            name: "Site check belt",
            items: [
              {
                id: resolvedIds[0],
                kind: "skill",
                name: "Belt link checker",
                provider: "Example Team",
                trust: "Trust not known",
                tokens: 300,
              },
              {
                id: resolvedIds[1],
                kind: "tool",
                name: "Belt style tool",
                provider: "Example Team",
                trust: "Trust not known",
                tokens: 500,
              },
            ],
          },
        };
      };
      const previewScore = ({ items }) => {
        calls += 1;
        if (calls === 1) throw new Error("temporary preview failure");
        assert.deepEqual(
          items.map((item) => item.id),
          resolvedIds,
        );
        return previewResult(items);
      };

      const failed = await selectSearchResult({
        requestId: "retry-belt",
        values,
        snapshot,
        resolveItems,
        previewScore,
      });
      assert.deepEqual(failed, {
        ok: false,
        message: "Could not calculate load score preview.",
      });
      assert.equal("view" in failed, false);
      assert.equal("beltInput" in failed, false);
      assert.deepEqual(snapshot.skipped[0], {
        source: "skillsmp",
        reason: "limit-reached",
        message: "Rate limit reached.",
      });
      assert.match(
        renderNodes(snapshot.view.body),
        /skillsmp: Rate limit reached/,
      );

      const retried = await selectSearchResult({
        requestId: "retry-belt",
        values,
        snapshot,
        resolveItems,
        previewScore,
      });
      assert.equal(retried.ok, true);
      assert.equal(calls, 2);
      assert.equal(retried.target.kind, "belt");
      assert.equal(retried.target.id, "belt-site-check");
      assert.deepEqual(
        retried.beltInput.items.map((item) => item.id),
        resolvedIds,
      );
      assert.match(renderNodes(retried.view.body), /Good:/);
    },
  );
});
