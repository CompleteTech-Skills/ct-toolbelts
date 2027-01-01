import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const SHARED_NAME = "Site check";
const PRIMARY_REPO = "github.com/example-org/site-skills";
const PRIMARY_PATH = "skills/site-check";
const NAMESAKE_REPO = "github.com/other-org/alt-skills";
const NAMESAKE_PATH = "skills/site-check";

function listing(source, name, repo, path, scores, description) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${repo}/${path}`,
    ...(description === undefined ? {} : { description }),
    repo,
    path,
    scores,
  };
}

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

function rowBlocks(html) {
  const listMatch = /<ol id="search-results">([\s\S]*?)<\/ol>/.exec(html);
  assert.ok(listMatch, "Expected rendered #search-results list");
  return Array.from(
    listMatch[1].matchAll(
      /<li id="result-(\d+)">([\s\S]*?)<\/li>(?=\s*(?:<li id="result-\d+">|$))/g,
    ),
    (match) => ({ index: Number(match[1]), html: match[2] }),
  );
}

function parseRow(block) {
  const nameMatch = /<h3 id="result-name-\d+">([\s\S]*?)<\/h3>/.exec(
    block.html,
  );
  const inputMatch = /<input\b([^>]*\bname="item"[^>]*)>/.exec(block.html);
  const idMatch = inputMatch ? /\bvalue="([^"]+)"/.exec(inputMatch[1]) : null;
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

  return {
    index: block.index,
    id: idMatch ? unescapeHtml(idMatch[1]) : null,
    name: nameMatch ? stripTags(nameMatch[1]) : null,
    provider: details.Provider ?? null,
    sources: details.Sources ?? null,
    trust: details.Trust ?? null,
    scores,
    checked,
    describedBy: describedByMatch ? describedByMatch[1].split(/\s+/) : [],
  };
}

function skippedItems(html) {
  const sectionMatch =
    /<section aria-label="Skipped sources">[\s\S]*?<ul>([\s\S]*?)<\/ul><\/section>/.exec(
      html,
    );
  if (!sectionMatch) return [];
  return Array.from(
    sectionMatch[1].matchAll(/<li id="skipped-\d+">([\s\S]*?)<\/li>/g),
    (m) => stripTags(m[1]),
  );
}

function selectedSummaryIds(html) {
  const listMatch = /<ul id="selected-results-list">([\s\S]*?)<\/ul>/.exec(
    html,
  );
  if (!listMatch) return [];
  return Array.from(listMatch[1].matchAll(/data-selected-id="([^"]+)"/g), (m) =>
    unescapeHtml(m[1]),
  );
}

test("merged row keeps differing score scales beside their own source with skipped fourth site", () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing(
            "skills.sh",
            SHARED_NAME,
            PRIMARY_REPO,
            PRIMARY_PATH,
            [{ label: "Popularity", value: 82, max: 100 }],
            "Checks links and basic structure.",
          ),
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          listing(
            "skillsmp",
            SHARED_NAME,
            PRIMARY_REPO,
            PRIMARY_PATH,
            [{ label: "Quality", value: 4, max: 5 }],
            "Checks links and basic structure.",
          ),
        ],
      },
      {
        source: "agentskill.sh",
        more: false,
        results: [
          listing(
            "agentskill.sh",
            SHARED_NAME,
            PRIMARY_REPO,
            PRIMARY_PATH,
            [],
            "Checks links and basic structure.",
          ),
        ],
      },
    ],
    skipped: [
      {
        source: "clawhub",
        reason: "sign-in-needed",
        message: "Authentication required.",
      },
    ],
  });

  const snapshot = buildSearchSelection({
    text: "site check",
    combined,
    respondingSources: 3,
  });

  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.state.state, "results");
  const html = renderNodes(snapshot.view.body);
  const rows = rowBlocks(html).map(parseRow);

  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.id, snapshot.rows[0].id);
  assert.equal(row.name, SHARED_NAME);
  assert.equal(row.provider, "example-org");
  assert.equal(row.sources, "agentskill.sh, skills.sh, skillsmp");
  assert.equal(row.trust, "Trust not known");

  // Two distinct score scales stay beside their contributing source; none invented for agentskill.sh.
  assert.deepEqual(row.scores, [
    "skills.sh: Popularity 82 / 100",
    "skillsmp: Quality 4 / 5",
  ]);
  assert.doesNotMatch(html, /average|normalized|combined/i);
  assert.doesNotMatch(html, /81|80%|0\.82|0\.8/);

  // Skipped fourth site appears with its plain-word reason and is excluded from row sources.
  assert.match(html, /<h2>Partial results<\/h2>/);
  assert.deepEqual(skippedItems(html), ["clawhub: Sign-in needed"]);
  assert.doesNotMatch(row.sources ?? "", /clawhub/);
  assert.match(
    snapshot.view.announcement ?? "",
    /1 result, 1 skipped source\./,
  );

  // Selection accepts the merged row identifier and rejects unknown or duplicate IDs.
  assert.deepEqual(readPicks({ item: [row.id] }, snapshot.rows), {
    ok: true,
    ids: [row.id],
  });
  assert.equal(readPicks({ item: ["unknown-id"] }, snapshot.rows).ok, false);
  assert.equal(readPicks({ item: [row.id, row.id] }, snapshot.rows).ok, false);

  // Caller-supplied trust text renders verbatim on the row when provided.
  const withTrust = buildSearchSelection({
    text: "site check",
    combined,
    respondingSources: 3,
    trustLabels: { [row.id]: "Reviewed by local team" },
  });
  const trustedRow = rowBlocks(renderNodes(withTrust.view.body)).map(
    parseRow,
  )[0];
  assert.equal(trustedRow.trust, "Reviewed by local team");
});

test("rebuilding after a timeout and namesake from another folder keeps scores and IDs on their own rows", () => {
  const initial = buildSearchSelection({
    text: "site check",
    combined: combineSearchResults({
      found: [
        {
          source: "skills.sh",
          more: false,
          results: [
            listing(
              "skills.sh",
              SHARED_NAME,
              PRIMARY_REPO,
              PRIMARY_PATH,
              [{ label: "Popularity", value: 82, max: 100 }],
              "Primary folder check.",
            ),
          ],
        },
        {
          source: "skillsmp",
          more: false,
          results: [
            listing(
              "skillsmp",
              SHARED_NAME,
              PRIMARY_REPO,
              PRIMARY_PATH,
              [{ label: "Quality", value: 4, max: 5 }],
              "Primary folder check.",
            ),
          ],
        },
        {
          source: "agentskill.sh",
          more: false,
          results: [
            listing(
              "agentskill.sh",
              SHARED_NAME,
              PRIMARY_REPO,
              PRIMARY_PATH,
              [],
              "Primary folder check.",
            ),
          ],
        },
      ],
      skipped: [],
    }),
    respondingSources: 3,
  });
  const originalId = initial.rows[0].id;

  // Rebuild after skills.sh times out and a namesake from another folder appears on agentskill.sh.
  const rebuilt = buildSearchSelection({
    text: "site check",
    combined: combineSearchResults({
      found: [
        {
          source: "skillsmp",
          more: false,
          results: [
            listing(
              "skillsmp",
              SHARED_NAME,
              PRIMARY_REPO,
              PRIMARY_PATH,
              [{ label: "Quality", value: 4, max: 5 }],
              "Primary folder check.",
            ),
          ],
        },
        {
          source: "agentskill.sh",
          more: false,
          results: [
            listing(
              "agentskill.sh",
              SHARED_NAME,
              PRIMARY_REPO,
              PRIMARY_PATH,
              [],
              "Primary folder check.",
            ),
            listing(
              "agentskill.sh",
              SHARED_NAME,
              NAMESAKE_REPO,
              NAMESAKE_PATH,
              [{ label: "Rating", value: 9, max: 10 }],
              "Different folder namesake.",
            ),
          ],
        },
      ],
      skipped: [
        {
          source: "skills.sh",
          reason: "timeout",
          message: "Timed out waiting for response.",
        },
      ],
    }),
    respondingSources: 2,
  });

  assert.equal(rebuilt.rows.length, 2);
  assert.equal(rebuilt.state.state, "results");

  const viewWithEarlierSelected = searchView({
    ...rebuilt.state,
    selectedIds: [originalId],
  });
  const earlierHtml = renderNodes(viewWithEarlierSelected.body);
  const earlierRows = rowBlocks(earlierHtml).map(parseRow);

  assert.equal(earlierRows.length, 2);
  const primaryRow = earlierRows.find((r) => r.provider === "example-org");
  const namesakeRow = earlierRows.find((r) => r.provider === "other-org");
  assert.ok(primaryRow, "Expected primary folder row");
  assert.ok(namesakeRow, "Expected namesake folder row");

  // Dropping a contributing site changes the merged ID, so the earlier ID does not
  // silently attach to either the rebuilt primary row or the namesake.
  assert.notEqual(primaryRow.id, originalId);
  assert.notEqual(namesakeRow.id, originalId);
  assert.notEqual(primaryRow.id, namesakeRow.id);
  assert.equal(primaryRow.checked, false);
  assert.equal(namesakeRow.checked, false);
  assert.deepEqual(selectedSummaryIds(earlierHtml), []);
  assert.match(
    earlierHtml,
    /1 selected item could not be checked because these sources were skipped: skills\.sh\./,
  );
  assert.equal(readPicks({ item: [originalId] }, rebuilt.rows).ok, false);

  assert.equal(primaryRow.name, SHARED_NAME);
  assert.equal(namesakeRow.name, SHARED_NAME);
  assert.equal(primaryRow.sources, "agentskill.sh, skillsmp");
  assert.equal(namesakeRow.sources, "agentskill.sh");
  assert.equal(primaryRow.trust, "Trust not known");
  assert.equal(namesakeRow.trust, "Trust not known");

  // Only surviving primary scores remain on the primary row; namesake score stays on its own row.
  assert.deepEqual(primaryRow.scores, ["skillsmp: Quality 4 / 5"]);
  assert.deepEqual(namesakeRow.scores, ["agentskill.sh: Rating 9 / 10"]);
  assert.doesNotMatch(earlierHtml, /skills\.sh: Popularity 82 \/ 100/);

  // Each checkbox describes only its own row details and score list.
  assert.ok(
    primaryRow.describedBy.includes(`result-${primaryRow.index}-details`),
  );
  assert.ok(
    primaryRow.describedBy.includes(`result-scores-${primaryRow.index}`),
  );
  assert.ok(
    !primaryRow.describedBy.includes(`result-scores-${namesakeRow.index}`),
  );
  assert.ok(
    namesakeRow.describedBy.includes(`result-scores-${namesakeRow.index}`),
  );

  // Selecting the rebuilt primary ID checks only the primary folder row, not the namesake.
  const viewWithPrimarySelected = searchView({
    ...rebuilt.state,
    selectedIds: [primaryRow.id],
  });
  const html = renderNodes(viewWithPrimarySelected.body);
  const rows = rowBlocks(html).map(parseRow);
  const selectedPrimary = rows.find((r) => r.provider === "example-org");
  const unselectedNamesake = rows.find((r) => r.provider === "other-org");
  assert.equal(selectedPrimary?.checked, true);
  assert.equal(unselectedNamesake?.checked, false);
  assert.deepEqual(selectedSummaryIds(html), [primaryRow.id]);
  assert.deepEqual(readPicks({ item: [primaryRow.id] }, rebuilt.rows), {
    ok: true,
    ids: [primaryRow.id],
  });
  assert.deepEqual(readPicks({ item: [namesakeRow.id] }, rebuilt.rows), {
    ok: true,
    ids: [namesakeRow.id],
  });
  assert.deepEqual(skippedItems(html), ["skills.sh: Timed out"]);
  assert.match(
    viewWithPrimarySelected.announcement ?? "",
    /2 results, 1 skipped source\./,
  );
});

test("offline rendering preserves cached scores, sources, trust, selection, and escapes inert text", () => {
  const cachedCombined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing(
            "skills.sh",
            "<script>inert</script> check",
            PRIMARY_REPO,
            PRIMARY_PATH,
            [{ label: "Popularity", value: 64, max: 100 }],
            "Cached <b>inert</b> description.",
          ),
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          listing(
            "skillsmp",
            "<script>inert</script> check",
            PRIMARY_REPO,
            PRIMARY_PATH,
            [{ label: "Quality", value: 3, max: 5 }],
            "Cached <b>inert</b> description.",
          ),
        ],
      },
      {
        source: "agentskill.sh",
        more: false,
        results: [
          listing(
            "agentskill.sh",
            "<script>inert</script> check",
            PRIMARY_REPO,
            PRIMARY_PATH,
            [],
            "Cached <b>inert</b> description.",
          ),
        ],
      },
    ],
    skipped: [],
  });

  const cachedSnapshot = buildSearchSelection({
    text: "site check",
    combined: cachedCombined,
    respondingSources: 3,
  });
  const cachedId = cachedSnapshot.rows[0].id;
  const offlineSkipped = [
    { source: "agentskill.sh", reason: "offline", message: "Offline." },
    { source: "clawhub", reason: "offline", message: "Offline." },
    { source: "skills.sh", reason: "offline", message: "Offline." },
    { source: "skillsmp", reason: "offline", message: "Offline." },
  ];

  const offlineState = searchStateFrom(
    "site check",
    cachedSnapshot.rows,
    offlineSkipped,
    0,
  );
  assert.equal(offlineState.state, "offline");

  const view = searchView({
    ...offlineState,
    selectedIds: [cachedId],
  });
  const html = renderNodes(view.body);

  assert.match(html, /<h2>Offline<\/h2>/);
  assert.match(html, /You are offline\. Showing saved results\./);
  assert.deepEqual(skippedItems(html), [
    "agentskill.sh: Offline",
    "clawhub: Offline",
    "skills.sh: Offline",
    "skillsmp: Offline",
  ]);

  const rows = rowBlocks(html).map(parseRow);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, cachedId);
  assert.equal(rows[0].name, "<script>inert</script> check");
  assert.equal(rows[0].provider, "example-org");
  assert.equal(rows[0].sources, "agentskill.sh, skills.sh, skillsmp");
  assert.equal(rows[0].trust, "Trust not known");
  assert.deepEqual(rows[0].scores, [
    "skills.sh: Popularity 64 / 100",
    "skillsmp: Quality 3 / 5",
  ]);
  assert.equal(rows[0].checked, true);
  assert.deepEqual(selectedSummaryIds(html), [cachedId]);

  // Inert text is escaped as plain text, never rendered as HTML tags.
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<b>inert<\/b>/i);
  assert.match(html, /&lt;script&gt;inert&lt;\/script&gt; check/);
  assert.match(html, /Cached &lt;b&gt;inert&lt;\/b&gt; description\./);
  assert.match(
    view.announcement ?? "",
    /Offline\. 1 result, 4 skipped sources\./,
  );
});
