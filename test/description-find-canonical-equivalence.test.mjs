import assert from "node:assert/strict";
import test from "node:test";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  DESCRIPTION_FIND_ACTION,
  DESCRIPTION_FIND_NEXT_ACTION,
  DESCRIPTION_FIND_PREV_ACTION,
  DESCRIPTION_FIND_RETURN_ACTION,
  createDescriptionFindState,
  findInResultDescriptions,
  readDescriptionFindAction,
  searchResultDescriptionFindView,
} from "../packages/picker/src/search-result-description-find.ts";

function row(id, description) {
  return {
    id,
    kind: "skill",
    name: "Menu <guide>",
    provider: "example",
    sources: ["skillsmp"],
    trust: "Trust not known",
    scores: [],
    description,
  };
}

test("Find, Next, Previous and Return track the same occurrence across an offline reorder", () => {
  const composed = "Café & <tea>";
  const decomposed = "Cafe\u0301 & <tea>";
  const query = "cafe\u0301 & <tea>";
  // Equivalent spellings in IDs still identify different rows.
  const picked = "guide-e\u0301";
  const other = "guide-é";
  const results = {
    state: "results",
    text: "menus",
    rows: [
      row(picked, `${decomposed} + ${composed}`),
      row(other, `${composed} + ${decomposed}`),
    ],
    selectedIds: [picked],
    skipped: [],
  };

  function submit(search, state, action, fields = {}) {
    const outcome = readDescriptionFindAction(
      { action: [action], query: [query], ...fields },
      state,
      search,
      { contextGraphemes: 1 },
    );
    assert.equal(outcome.state.query, query);
    assert.deepEqual(outcome.state.selectedIds, [picked]);
    const { main } = renderUpdate(outcome.view);
    assert.deepEqual(
      Array.from(main.matchAll(/data-selected-id="([^"]+)"/gu), (m) => m[1]),
      [picked],
    );
    return outcome;
  }

  const found = submit(
    results,
    createDescriptionFindState(results),
    DESCRIPTION_FIND_ACTION,
  );
  assert.equal(found.status, "updated");
  assert.equal(found.state.activeMatchIndex, 0);
  assert.deepEqual(
    found.state.matches.map(({ resultId, occurrenceIndex, match }) => [
      resultId,
      occurrenceIndex,
      match,
    ]),
    [
      [picked, 0, decomposed],
      [picked, 1, composed],
      [other, 0, composed],
      [other, 1, decomposed],
    ],
  );

  const second = submit(results, found.state, DESCRIPTION_FIND_NEXT_ACTION);
  assert.equal(second.status, "updated");
  assert.equal(second.state.activeMatchIndex, 1);
  const third = submit(results, second.state, DESCRIPTION_FIND_NEXT_ACTION);
  assert.equal(third.status, "updated");
  assert.equal(third.state.activeMatchIndex, 2);
  assert.match(
    renderUpdate(third.view).main,
    /data-return-result-id="guide-é"/u,
  );
  const back = submit(results, third.state, DESCRIPTION_FIND_PREV_ACTION);
  assert.equal(back.status, "updated");
  assert.equal(back.state.activeMatchIndex, 1);

  const offline = {
    ...results,
    state: "offline",
    rows: [results.rows[1], row(picked, `${composed} + ${decomposed}`)],
    skipped: [{ source: "skillsmp", reason: "offline" }],
  };
  const returned = submit(offline, back.state, DESCRIPTION_FIND_RETURN_ACTION, {
    resultId: [picked],
  });
  assert.equal(returned.status, "returned");
  assert.equal(returned.targetResultId, picked);
  assert.equal(returned.targetResultIndex, 1);
  assert.equal(returned.state.activeMatchIndex, 3);
  assert.equal(returned.state.droppedMatch, false);
  assert.equal(returned.state.notice, null);
  const active = returned.state.matches[3];
  assert.equal(active.resultId, picked);
  assert.equal(active.occurrenceIndex, 1);
  assert.equal(active.startOffset, `${composed} + `.length);
  assert.equal(active.endOffset, offline.rows[1].description.length);
  assert.equal(active.match, decomposed);
  const { main } = renderUpdate(returned.view);
  assert.match(
    main,
    /Match 4 of 4 \(result 2 of 2, match 2 of 2 in this description\)/u,
  );
  assert.match(main, /skillsmp: Offline/u);
  assert.match(main, /name="text" value="menus"/u);
  assert.match(
    main,
    /<p data-description-snippet="true">… <strong>Cafe\u0301 &amp; &lt;tea&gt;<\/strong><\/p>/u,
  );
  assert.match(main, /Menu &lt;guide&gt;/u);
  assert.doesNotMatch(main, /<tea>|<guide>/u);

  const changed = {
    ...offline,
    rows: [offline.rows[0], row(picked, `${composed} + Cafè & <tea>`)],
  };
  const lost = submit(changed, returned.state, DESCRIPTION_FIND_RETURN_ACTION, {
    resultId: [picked],
  });
  assert.equal(lost.status, "dropped");
  assert.equal(lost.state.droppedMatch, true);
  assert.equal(lost.state.matches.length, 3);
  assert.equal(lost.state.activeMatchIndex, 0);
  assert.match(renderUpdate(lost.view).main, /previous match is no longer/u);
});

test("a composed query highlights the original spelling and keeps adjacent graphemes intact", () => {
  const emoji = "👩‍💻\u0301";
  const prefix = `a\u0308bc${emoji}`;
  const phrase = "Re\u0301sume\u0301";
  const description = `${prefix}${phrase}e\u0301nd`;
  const results = {
    state: "results",
    text: "writing",
    rows: [row("writer", description)],
    skipped: [],
  };
  const state = findInResultDescriptions(results, "RÉSUMÉ", {
    contextGraphemes: 1,
  });
  assert.equal(state.matches.length, 1);
  const [hit] = state.matches;
  assert.equal(hit.startOffset, prefix.length);
  assert.equal(hit.endOffset, prefix.length + phrase.length);
  assert.equal(hit.before, `…${emoji}`);
  assert.equal(hit.match, phrase);
  assert.equal(hit.after, "e\u0301…");
  const { main } = renderUpdate(
    searchResultDescriptionFindView(results, state),
  );
  assert.ok(main.includes(`…${emoji}<strong>${phrase}</strong>e\u0301…`));

  for (const query of [
    "resume",
    "rèsumé",
    "👩‍💻",
    "💻\u0301",
    "\u0301résumé",
    "résumée",
  ]) {
    assert.deepEqual(
      findInResultDescriptions(results, query).matches,
      [],
      query,
    );
  }
});

test("case matching handles final sigma and accents that compose only in lowercase", () => {
  const results = {
    state: "results",
    text: "letters",
    rows: [row("letters", "T\u0308 Ο\u0301ΣΑ")],
    skipped: [],
  };
  const { matches } = findInResultDescriptions(results, "ẗ ός");
  assert.deepEqual(
    matches.map((hit) => hit.match),
    ["T\u0308 Ο\u0301Σ"],
  );
});
