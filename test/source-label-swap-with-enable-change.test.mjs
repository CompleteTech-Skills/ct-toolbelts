import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptSource,
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewEnabledChangesView } from "../packages/picker/src/source-review-enabled-changes.ts";
import { sourceReviewRenameContinuityView } from "../packages/picker/src/source-review-rename-continuity.ts";

function render(view) {
  return renderNodes(view.body);
}

test("a label swap keeps rename and enabled changes attached to source IDs through fallback", async () => {
  const builtIn = {
    list: structuredClone(BUILT_IN_SOURCES),
    waiting: [],
    lobehubAvailability: { lobehub: true },
  };
  const [first, second, ...otherSources] = builtIn.list.sources;
  assert.ok(first);
  assert.ok(second);
  const firstName = first.name;
  const secondName = second.name;
  const replacement = {
    format: 1,
    revision: builtIn.list.revision + 1,
    sources: [
      { ...first, name: secondName, enabled: false },
      { ...second, name: firstName, enabled: second.enabled },
      ...otherSources,
      {
        id: "new-source-reusing-label",
        name: firstName,
        connector: "skills-directory",
        baseUrl: "https://new-source.example",
        enabled: true,
        saveResults: false,
      },
    ],
  };

  const applied = applySourceUpdate(builtIn, replacement);
  assert.deepEqual(
    applied.notices
      .filter(({ kind }) => kind === "new-source")
      .map(({ id }) => id),
    ["new-source-reusing-label"],
  );
  assert.equal(
    applied.state.list.sources.find(
      ({ id }) => id === "new-source-reusing-label",
    ),
    undefined,
  );
  const accepted = acceptSource(applied.state, "new-source-reusing-label");
  assert.equal(accepted.list.revision, replacement.revision);

  const continuity = render(
    sourceReviewRenameContinuityView({
      states: [builtIn, applied.state, accepted],
    }),
  );
  assert.match(continuity, new RegExp(`Source ID ${first.id}`));
  assert.match(
    continuity,
    new RegExp(`Names observed by this ID: ${firstName} → ${secondName}`),
  );
  assert.match(continuity, new RegExp(`Source ID ${second.id}`));
  assert.match(
    continuity,
    new RegExp(`Names observed by this ID: ${secondName} → ${firstName}`),
  );
  assert.match(continuity, /Source ID new-source-reusing-label/);
  assert.match(
    continuity,
    new RegExp(`Names observed by this ID: ${firstName}\\.`),
  );
  assert.match(
    continuity,
    /This is a different source; the IDs are not treated as equivalent/,
  );

  const changed = sourceReviewEnabledChangesView({
    before: builtIn,
    after: accepted,
  });
  const changedHtml = render(changed);
  assert.match(
    changedHtml,
    new RegExp(
      `${secondName}</strong> \\(<code>${first.id}</code>\\): became disabled`,
    ),
  );
  assert.match(changedHtml, /Previously: enabled; now: disabled/);
  assert.doesNotMatch(changedHtml, /Became enabled/);
  assert.doesNotMatch(changedHtml, /new-source-reusing-label/);

  let saved = JSON.stringify(accepted);
  const fallback = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
    },
    fetchText: async () => "{ damaged replacement",
  });
  assert.deepEqual(fallback.state, accepted);
  assert.ok(fallback.notices.some(({ kind }) => kind === "update-failed"));
  const afterFallback = render(
    sourceReviewEnabledChangesView({ before: accepted, after: fallback.state }),
  );
  assert.match(afterFallback, /No enabled status or availability changes/);
  assert.doesNotMatch(afterFallback, /Became disabled|Became enabled/);
});
