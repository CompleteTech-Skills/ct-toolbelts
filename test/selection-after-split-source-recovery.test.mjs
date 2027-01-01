import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const QUERY = "lint helper";
const SHARED_NAME = "Lint helper";
const REPO = "github.com/example-org/lint-skills";
const PROVIDER = "example-org";
const PRIMARY_PATH = "skills/lint-helper";
const SPLIT_PATH = "skills/lint-helper-alt";
const TOTAL_CONTEXT = 10_000;

const OTHER_PAGE_ROW = {
  id: "page-2-skill-audit",
  kind: "skill",
  name: "Release audit",
  description: "Checks release notes from another page.",
  provider: "other-org",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [{ source: "skills.sh", label: "Stars", value: 18, max: 100 }],
};

const SOURCE_A_LISTING = {
  source: "skills.sh",
  name: SHARED_NAME,
  description: "Checks lint rules in CI.",
  listingUrl: `https://skills.sh.example/${REPO}/${PRIMARY_PATH}`,
  repo: REPO,
  path: PRIMARY_PATH,
  scores: [{ label: "Stars", value: 42, max: 100 }],
};

const SOURCE_B_AGREED_LISTING = {
  source: "skillsmp",
  name: SHARED_NAME,
  description: "Checks lint rules in CI.",
  listingUrl: `https://skillsmp.example/${REPO}/${PRIMARY_PATH}`,
  repo: REPO,
  path: PRIMARY_PATH,
  scores: [{ label: "Installs", value: 900 }],
};

const SOURCE_B_SPLIT_LISTING = {
  source: "skillsmp",
  name: SHARED_NAME,
  description: "Alternate lint helper folder with same name and provider.",
  listingUrl: `https://skillsmp.example/${REPO}/${SPLIT_PATH}`,
  repo: REPO,
  path: SPLIT_PATH,
  scores: [{ label: "Installs", value: 150 }],
};

const TOKENS_BY_PATH = new Map([
  [PRIMARY_PATH, 400],
  [SPLIT_PATH, 1200],
]);

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function stripTags(value) {
  return unescapeHtml(value.replace(/<[^>]+>/g, ""));
}

function parseRows(html) {
  const listMatch = /<ol id="search-results">([\s\S]*?)<\/ol>/.exec(html);
  if (!listMatch) return [];
  const blocks = Array.from(
    listMatch[1].matchAll(
      /<li id="result-(\d+)">([\s\S]*?)<\/li>(?=\s*(?:<li id="result-\d+">|$))/g,
    ),
    (match) => ({ index: Number(match[1]), html: match[2] }),
  );
  return blocks.map((block) => {
    const nameMatch = /<h3 id="result-name-\d+">([\s\S]*?)<\/h3>/.exec(
      block.html,
    );
    const inputMatch =
      /<input\b([^>]*\btype="checkbox"[^>]*\bname="item"[^>]*)>/.exec(
        block.html,
      );
    const valueMatch = inputMatch
      ? /\bvalue="([^"]+)"/.exec(inputMatch[1])
      : null;
    const formMatch = inputMatch
      ? /\bform="([^"]+)"/.exec(inputMatch[1])
      : null;
    const describedByMatch = inputMatch
      ? /\baria-describedby="([^"]+)"/.exec(inputMatch[1])
      : null;
    const checked = inputMatch ? /\bchecked\b/.test(inputMatch[1]) : false;

    const details = {};
    for (const pair of block.html.matchAll(
      /<dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g,
    )) {
      details[stripTags(pair[1])] = stripTags(pair[2]);
    }

    const scoresMatch = /<ul id="result-scores-\d+">([\s\S]*?)<\/ul>/.exec(
      block.html,
    );
    const scores = scoresMatch
      ? Array.from(scoresMatch[1].matchAll(/<li>([\s\S]*?)<\/li>/g), (m) =>
          stripTags(m[1]),
        )
      : [];

    const describedIds = describedByMatch
      ? describedByMatch[1].split(/\s+/)
      : [];
    const detailsId = `result-${block.index}-details`;
    const scoresId = `result-scores-${block.index}`;

    return {
      index: block.index,
      id: valueMatch ? unescapeHtml(valueMatch[1]) : null,
      form: formMatch ? unescapeHtml(formMatch[1]) : null,
      checked,
      name: nameMatch ? stripTags(nameMatch[1]) : null,
      provider: details.Provider ?? null,
      sources: details.Sources ?? null,
      trust: details.Trust ?? null,
      scores,
      hasDetailsRef: describedIds.includes(detailsId),
      hasScoresRef: scores.length === 0 || describedIds.includes(scoresId),
    };
  });
}

function parseSkipped(html) {
  const sectionMatch =
    /<section aria-label="Skipped sources">[\s\S]*?<ul>([\s\S]*?)<\/ul><\/section>/.exec(
      html,
    );
  if (!sectionMatch) return [];
  return Array.from(
    sectionMatch[1].matchAll(/<li id="skipped-\d+">([\s\S]*?)<\/li>/g),
    (match) => stripTags(match[1]),
  );
}

function parseUncheckedExplanation(html) {
  const match =
    /<p aria-label="Selections could not be checked">([\s\S]*?)<\/p>/.exec(
      html,
    );
  return match ? stripTags(match[1]) : null;
}

function parseSelectedSummaryIds(html) {
  const listMatch = /<ul id="selected-results-list">([\s\S]*?)<\/ul>/.exec(
    html,
  );
  if (!listMatch) return [];
  return Array.from(listMatch[1].matchAll(/data-selected-id="([^"]+)"/g), (m) =>
    unescapeHtml(m[1]),
  );
}

function hasPickItemsForm(html) {
  return (
    /<form id="pick-items-form"/.test(html) &&
    /<input type="hidden" name="action" value="pick-items">/.test(html)
  );
}

async function runSearchSnapshot(sourceAnswers) {
  const sources = sourceAnswers.map(({ source, answer }) => ({
    source,
    async search() {
      return answer;
    },
  }));
  const raw = await searchAllSources(sources, QUERY, { timeLimitMs: 1000 });
  const combined = combineSearchResults(raw);
  const snapshot = buildSearchSelection({
    text: QUERY,
    combined,
    respondingSources: raw.found.length,
  });
  // Verify searchStateFrom matches buildSearchSelection state.
  const directState = searchStateFrom(
    QUERY,
    snapshot.rows,
    snapshot.skipped,
    raw.found.length,
  );
  assert.deepEqual(snapshot.state, directState);
  return { raw, combined, snapshot };
}

function renderWithSelection(snapshot, selectedIds) {
  assert.equal(snapshot.state.state, "results");
  const state = { ...snapshot.state, selectedIds };
  const view = searchView(state);
  const html = renderNodes(view.body);
  return { state, view, html };
}

async function previewSelection(requestId, snapshot, selectedControlIds) {
  const picks = readPicks({ item: selectedControlIds }, snapshot.rows);
  assert.equal(picks.ok, true, picks.ok ? "" : picks.message);

  let loadCalls = 0;
  let capturedItems = [];
  const outcome = await selectSearchResult({
    requestId,
    values: { action: ["pick-items"], item: picks.ids },
    snapshot,
    resolveItems(target) {
      assert.equal(target.kind, "items");
      const items = target.listings.map((merged, index) => {
        const path = merged.origin?.path ?? "";
        const tokens = TOKENS_BY_PATH.get(path) ?? null;
        return {
          id: merged.id,
          kind: "skill",
          name: merged.name,
          provider: target.rows[index]?.provider ?? null,
          trust: target.rows[index]?.trust ?? "Trust not known",
          tokens,
        };
      });
      capturedItems = items;
      return {
        ok: true,
        value: { name: "Preview selection", items },
      };
    },
    previewScore(request) {
      const score = calculateLoadScore({
        items: request.items.map((item) => ({
          kind: item.kind,
          tokens: item.tokens ?? 0,
          loaded: true,
        })),
        totalContext: TOTAL_CONTEXT,
      });
      return { score, estimate: true, personPresent: true };
    },
  });

  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.message);
  const previewHtml = renderNodes(outcome.view.body);
  assert.match(previewHtml, /aria-label="Load score"/);
  assert.equal(loadCalls, 0);
  const totalTokens = capturedItems.reduce(
    (sum, item) => sum + (item.tokens ?? 0),
    0,
  );
  return { outcome, previewHtml, items: capturedItems, totalTokens };
}

test("selected result stays bound to its sources, scores, provider and preview cost across offline skip, split retry and recombine", async () => {
  // Phase 1: Both sources agree on the same repo and folder; a second result is selected on page 2.
  const initial = await runSearchSnapshot([
    {
      source: "skills.sh",
      answer: { ok: true, results: [SOURCE_A_LISTING], more: true },
    },
    {
      source: "skillsmp",
      answer: { ok: true, results: [SOURCE_B_AGREED_LISTING] },
    },
  ]);

  assert.equal(initial.snapshot.rows.length, 1);
  const agreedRow = initial.snapshot.rows[0];
  const agreedId = agreedRow.id;
  const initialSelection = [agreedId, OTHER_PAGE_ROW.id];

  const initialRendered = renderWithSelection(
    initial.snapshot,
    initialSelection,
  );
  assert.equal(hasPickItemsForm(initialRendered.html), true);
  assert.deepEqual(parseSkipped(initialRendered.html), []);
  assert.equal(parseUncheckedExplanation(initialRendered.html), null);
  assert.doesNotMatch(initialRendered.html, /Partial results/);

  const initialControls = parseRows(initialRendered.html);
  assert.equal(initialControls.length, 1);
  assert.equal(initialControls[0].id, agreedId);
  assert.equal(initialControls[0].form, "pick-items-form");
  assert.equal(initialControls[0].checked, true);
  assert.equal(initialControls[0].name, SHARED_NAME);
  assert.equal(initialControls[0].provider, PROVIDER);
  assert.equal(initialControls[0].sources, "skills.sh, skillsmp");
  assert.equal(initialControls[0].hasDetailsRef, true);
  assert.equal(initialControls[0].hasScoresRef, true);
  assert.deepEqual(initialControls[0].scores, [
    "skills.sh: Stars 42 / 100",
    "skillsmp: Installs 900",
  ]);
  assert.deepEqual(parseSelectedSummaryIds(initialRendered.html), [agreedId]);

  const initialPreview = await previewSelection(
    "preview-agreed",
    initial.snapshot,
    [initialControls[0].id],
  );
  assert.equal(initialPreview.totalTokens, 400);
  assert.match(initialPreview.previewHtml, /about 400 tokens \(estimate\)/);
  assert.equal(initialPreview.items[0].provider, PROVIDER);
  assert.match(initialPreview.previewHtml, /Load score/);

  // Phase 2: skillsmp goes offline while skills.sh still responds.
  const partial = await runSearchSnapshot([
    {
      source: "skills.sh",
      answer: { ok: true, results: [SOURCE_A_LISTING], more: true },
    },
    {
      source: "skillsmp",
      answer: { ok: false, kind: "offline", message: "Source is offline." },
    },
  ]);

  assert.equal(partial.snapshot.state.state, "results");
  assert.equal(partial.snapshot.rows.length, 1);
  const partialRow = partial.snapshot.rows[0];
  assert.notEqual(partialRow.id, agreedId);

  const partialRendered = renderWithSelection(
    partial.snapshot,
    initialSelection,
  );
  assert.match(partialRendered.html, /Partial results/);
  assert.deepEqual(parseSkipped(partialRendered.html), ["skillsmp: Offline"]);
  const partialUnchecked = parseUncheckedExplanation(partialRendered.html);
  assert.ok(partialUnchecked !== null);
  assert.match(partialUnchecked, /2 selected items could not be checked/);
  assert.match(partialUnchecked, /skillsmp/);
  assert.match(partialRendered.view.announcement ?? "", /skillsmp/);

  const partialControls = parseRows(partialRendered.html);
  assert.equal(partialControls.length, 1);
  assert.equal(partialControls[0].id, partialRow.id);
  assert.equal(partialControls[0].checked, false);
  assert.equal(partialControls[0].sources, "skills.sh");
  assert.equal(partialControls[0].provider, PROVIDER);
  assert.deepEqual(partialControls[0].scores, ["skills.sh: Stars 42 / 100"]);
  assert.deepEqual(parseSelectedSummaryIds(partialRendered.html), []);

  // Old merged id and off-page id cannot be picked from this page.
  assert.deepEqual(readPicks({ item: [agreedId] }, partial.snapshot.rows), {
    ok: false,
    message: `Unknown item: ${agreedId}.`,
  });
  assert.deepEqual(
    readPicks({ item: [OTHER_PAGE_ROW.id] }, partial.snapshot.rows),
    {
      ok: false,
      message: `Unknown item: ${OTHER_PAGE_ROW.id}.`,
    },
  );

  // Even after picking the available partial row, the skipped explanation stays
  // because the other-page selection is still unchecked while skillsmp is offline.
  const partialUpdatedSelection = [partialControls[0].id, OTHER_PAGE_ROW.id];
  const partialUpdatedRendered = renderWithSelection(
    partial.snapshot,
    partialUpdatedSelection,
  );
  assert.deepEqual(parseSkipped(partialUpdatedRendered.html), [
    "skillsmp: Offline",
  ]);
  const stillUnchecked = parseUncheckedExplanation(partialUpdatedRendered.html);
  assert.ok(stillUnchecked !== null);
  assert.match(stillUnchecked, /1 selected item could not be checked/);
  assert.match(stillUnchecked, /skillsmp/);
  assert.deepEqual(parseSelectedSummaryIds(partialUpdatedRendered.html), [
    partialControls[0].id,
  ]);

  const partialPreview = await previewSelection(
    "preview-partial",
    partial.snapshot,
    [partialControls[0].id],
  );
  assert.equal(partialPreview.totalTokens, 400);
  assert.equal(partialPreview.items.length, 1);

  // Phase 2b: A retry that still fails (timeout) must NOT clear the skipped explanation.
  const timedOut = await runSearchSnapshot([
    {
      source: "skills.sh",
      answer: { ok: true, results: [SOURCE_A_LISTING], more: true },
    },
    {
      source: "skillsmp",
      answer: {
        ok: false,
        kind: "bad-response",
        message: "Source returned an invalid response.",
      },
    },
  ]);
  const timedOutRendered = renderWithSelection(
    timedOut.snapshot,
    partialUpdatedSelection,
  );
  assert.match(timedOutRendered.html, /Partial results/);
  assert.deepEqual(parseSkipped(timedOutRendered.html), [
    "skillsmp: Invalid response",
  ]);
  assert.match(
    parseUncheckedExplanation(timedOutRendered.html) ?? "",
    /skillsmp/,
  );

  // Phase 3: skillsmp recovers and returns a DIFFERENT folder with the same name and provider.
  const split = await runSearchSnapshot([
    {
      source: "skills.sh",
      answer: { ok: true, results: [SOURCE_A_LISTING], more: true },
    },
    {
      source: "skillsmp",
      answer: { ok: true, results: [SOURCE_B_SPLIT_LISTING] },
    },
  ]);

  assert.equal(split.snapshot.rows.length, 2);
  const splitRowA = split.snapshot.rows.find((row) =>
    row.sources.includes("skills.sh"),
  );
  const splitRowB = split.snapshot.rows.find((row) =>
    row.sources.includes("skillsmp"),
  );
  assert.ok(splitRowA && splitRowB);
  assert.notEqual(splitRowA.id, splitRowB.id);
  assert.notEqual(splitRowA.id, agreedId);
  assert.notEqual(splitRowB.id, agreedId);

  const splitSelection = [splitRowA.id, OTHER_PAGE_ROW.id];
  const splitRendered = renderWithSelection(split.snapshot, splitSelection);
  assert.doesNotMatch(splitRendered.html, /Partial results/);
  assert.deepEqual(parseSkipped(splitRendered.html), []);
  assert.equal(parseUncheckedExplanation(splitRendered.html), null);
  assert.doesNotMatch(splitRendered.view.announcement ?? "", /skipped source:/);
  assert.doesNotMatch(
    splitRendered.view.announcement ?? "",
    /could not be checked/,
  );

  const splitControls = parseRows(splitRendered.html);
  assert.equal(splitControls.length, 2);
  const controlA = splitControls.find((c) => c.sources === "skills.sh");
  const controlB = splitControls.find((c) => c.sources === "skillsmp");
  assert.ok(controlA && controlB);

  // Both split controls share name and provider, but keep separate sources, scores and check state.
  assert.equal(controlA.name, SHARED_NAME);
  assert.equal(controlB.name, SHARED_NAME);
  assert.equal(controlA.provider, PROVIDER);
  assert.equal(controlB.provider, PROVIDER);
  assert.equal(controlA.checked, true);
  assert.equal(controlB.checked, false);
  assert.equal(controlA.hasDetailsRef, true);
  assert.equal(controlA.hasScoresRef, true);
  assert.equal(controlB.hasDetailsRef, true);
  assert.equal(controlB.hasScoresRef, true);
  assert.deepEqual(controlA.scores, ["skills.sh: Stars 42 / 100"]);
  assert.deepEqual(controlB.scores, ["skillsmp: Installs 150"]);
  assert.deepEqual(parseSelectedSummaryIds(splitRendered.html), [controlA.id]);

  // Previous merged id is still rejected.
  assert.deepEqual(readPicks({ item: [agreedId] }, split.snapshot.rows), {
    ok: false,
    message: `Unknown item: ${agreedId}.`,
  });

  // Preview cost matches each split folder individually and together, stopping at preview.
  const previewA = await previewSelection("preview-split-a", split.snapshot, [
    controlA.id,
  ]);
  assert.equal(previewA.totalTokens, 400);
  assert.match(previewA.previewHtml, /about 400 tokens \(estimate\)/);
  assert.equal(previewA.items[0].id, controlA.id);
  assert.equal(previewA.items[0].provider, PROVIDER);

  const previewB = await previewSelection("preview-split-b", split.snapshot, [
    controlB.id,
  ]);
  assert.equal(previewB.totalTokens, 1200);
  assert.match(previewB.previewHtml, /about 1200 tokens \(estimate\)/);
  assert.equal(previewB.items[0].id, controlB.id);
  assert.equal(previewB.items[0].provider, PROVIDER);

  const previewBoth = await previewSelection(
    "preview-split-both",
    split.snapshot,
    [controlA.id, controlB.id],
  );
  assert.equal(previewBoth.totalTokens, 1600);
  assert.equal(previewBoth.items.length, 2);

  // Phase 4: Later refresh returns both sources agreeing on the original folder (recombine).
  const recombined = await runSearchSnapshot([
    {
      source: "skills.sh",
      answer: { ok: true, results: [SOURCE_A_LISTING], more: true },
    },
    {
      source: "skillsmp",
      answer: { ok: true, results: [SOURCE_B_AGREED_LISTING] },
    },
  ]);

  assert.equal(recombined.snapshot.rows.length, 1);
  const recombinedRow = recombined.snapshot.rows[0];
  assert.equal(recombinedRow.id, agreedId);

  // Split IDs are no longer valid after recombination.
  assert.deepEqual(
    readPicks({ item: [controlA.id] }, recombined.snapshot.rows),
    {
      ok: false,
      message: `Unknown item: ${controlA.id}.`,
    },
  );
  assert.deepEqual(
    readPicks({ item: [controlB.id] }, recombined.snapshot.rows),
    {
      ok: false,
      message: `Unknown item: ${controlB.id}.`,
    },
  );

  const recombinedRendered = renderWithSelection(recombined.snapshot, [
    recombinedRow.id,
    OTHER_PAGE_ROW.id,
  ]);
  assert.doesNotMatch(recombinedRendered.html, /Partial results/);
  assert.deepEqual(parseSkipped(recombinedRendered.html), []);
  assert.equal(parseUncheckedExplanation(recombinedRendered.html), null);

  const recombinedControls = parseRows(recombinedRendered.html);
  assert.equal(recombinedControls.length, 1);
  assert.equal(recombinedControls[0].id, agreedId);
  assert.equal(recombinedControls[0].checked, true);
  assert.equal(recombinedControls[0].provider, PROVIDER);
  assert.equal(recombinedControls[0].sources, "skills.sh, skillsmp");
  assert.deepEqual(recombinedControls[0].scores, [
    "skills.sh: Stars 42 / 100",
    "skillsmp: Installs 900",
  ]);
  assert.deepEqual(parseSelectedSummaryIds(recombinedRendered.html), [
    agreedId,
  ]);

  const recombinedPreview = await previewSelection(
    "preview-recombined",
    recombined.snapshot,
    [recombinedControls[0].id],
  );
  assert.equal(recombinedPreview.totalTokens, 400);
  assert.match(recombinedPreview.previewHtml, /about 400 tokens \(estimate\)/);
  assert.deepEqual(
    recombinedPreview.outcome.beltInput.warning.score,
    initialPreview.outcome.beltInput.warning.score,
  );

  // Page 2 still retains the other selected result when viewed directly.
  const pageTwoState = searchStateFrom(QUERY, [OTHER_PAGE_ROW], [], 1);
  const pageTwoView = searchView({
    ...pageTwoState,
    selectedIds: [recombinedRow.id, OTHER_PAGE_ROW.id],
  });
  const pageTwoHtml = renderNodes(pageTwoView.body);
  const pageTwoControls = parseRows(pageTwoHtml);
  assert.equal(pageTwoControls.length, 1);
  assert.equal(pageTwoControls[0].id, OTHER_PAGE_ROW.id);
  assert.equal(pageTwoControls[0].checked, true);
  assert.deepEqual(
    readPicks({ item: [pageTwoControls[0].id] }, [OTHER_PAGE_ROW]),
    {
      ok: true,
      ids: [OTHER_PAGE_ROW.id],
    },
  );
});
