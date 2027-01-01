import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";
import {
  buildLocalToolSelection,
  selectLocalToolResult,
} from "../packages/picker/src/local-tool-results.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";
import { readPicks } from "../packages/picker/src/search-view.ts";

// Shared base label with literal type parameters, ampersand, quotes, internal
// double spacing, and non-English words.
const SHARED_CORE_LABEL = "Map<K, V> & Set<T>  \"core\" 'ops' — résumé 日本語";

const QUERY_TEXT = "Map<K, V> & \"core\"  'ops' — café 日本語";

const BELT_NAME = `${SHARED_CORE_LABEL} (belt)`;
const BELT_DESCRIPTION =
  "Belt for Array<Result<T, E>> & safe  \"batch\" 'runs'\nwith naïve Zürich defaults.";
const BELT_ID = 'belt:map-kv-"core"&ops';

const SKILL_NAME = `${SHARED_CORE_LABEL} (skill)`;
const SKILL_DESCRIPTION =
  "Skill for Parse<Option<T>> & strict  \"text\" 'check'\nwith über 中文 notes.";

const TOOL_SERVER = "srv-alpha";
const TOOL_NAME = `${SHARED_CORE_LABEL} (tool)`;
const TOOL_DESCRIPTION =
  "Tool for List<Pair<A, B>> & exact  \"id\" 'filter'\nwith Grüße 한글 output.";
const TOOL_ID = toolEntryId(TOOL_SERVER, TOOL_NAME);

const TRUST_LABELS = {
  belt: 'Signed by "Team A" & checked <v1> — café',
  skill: "Reviewed 'partner' & <org>  checks — 日本語",
  tool: 'Local "server" & <alpha>  trust — 한글',
};

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function extractPageParts(html) {
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/);
  assert.ok(titleMatch, "missing <title> element");

  const headingMatch = html.match(/<h1 tabindex="-1">([\s\S]*?)<\/h1>/);
  assert.ok(headingMatch, "missing focusable <h1> element");

  const mainStart = `<main id="${PICKER_MAIN_ID}">`;
  const mainEnd = `</main><div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">`;
  const mainStartIndex = html.indexOf(mainStart);
  const mainEndIndex = html.indexOf(mainEnd);
  assert.ok(mainStartIndex >= 0, "missing main container opening tag");
  assert.ok(mainEndIndex > mainStartIndex, "missing main container closing");

  const main = html.slice(mainStartIndex + mainStart.length, mainEndIndex);
  const announcementStart = mainEndIndex + mainEnd.length;
  const announcementEnd = html.indexOf("</div><noscript>", announcementStart);
  assert.ok(
    announcementEnd >= announcementStart,
    "missing announcement closing tag",
  );

  return {
    title: titleMatch[1],
    heading: headingMatch[1],
    main,
    announcement: html.slice(announcementStart, announcementEnd),
  };
}

function findElementById(nodes, id) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.attrs.id === id) return node;
    const found = findElementById(node.children, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function textContentOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContentOf).join("");
}

function collectTextNodes(nodes, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") {
      out.push(node);
    } else {
      collectTextNodes(node.children, out);
    }
  }
  return out;
}

function findInputAttributes(html, tagPattern) {
  const matches = html.match(tagPattern) ?? [];
  return matches.map((tag) => {
    const attrs = {};
    const attrPattern = /([a-z][a-z0-9:_-]*)(?:="([^"]*)")?/gi;
    let m;
    while ((m = attrPattern.exec(tag.slice("<input".length, -1))) !== null) {
      attrs[m[1]] = m[2] === undefined ? true : unescapeHtml(m[2]);
    }
    return attrs;
  });
}

function assertEncodedExactlyOnce(html, raw, label) {
  const once = escapeHtml(raw);
  const twice = escapeHtml(once);
  assert.ok(
    html.includes(once),
    `${label}: expected single-escaped text in HTML`,
  );
  if (raw !== once) {
    assert.ok(
      !html.includes(raw),
      `${label}: raw unescaped text must not appear in HTML`,
    );
  }
  if (twice !== once) {
    assert.ok(
      !html.includes(twice),
      `${label}: double-escaped text must not appear in HTML`,
    );
  }
}

function assertNoDoubleEncoding(html, label) {
  assert.doesNotMatch(
    html,
    /&amp;(?:amp|lt|gt|quot|#39);/,
    `${label}: found double-encoded HTML entity`,
  );
}

function assertPageAndUpdateParity(view, label) {
  const pageHtml = renderPage(view);
  const page = extractPageParts(pageHtml);
  const update = renderUpdate(view);

  assert.equal(update.title, view.title, `${label}: update title matches view`);
  assert.equal(
    page.title,
    escapeHtml(update.title),
    `${label}: page <title> escaped once`,
  );
  assert.equal(
    page.heading,
    escapeHtml(update.title),
    `${label}: page <h1> escaped once`,
  );
  assert.equal(
    unescapeHtml(page.title),
    view.title,
    `${label}: <title> roundtrips`,
  );
  assert.equal(
    update.main,
    renderNodes(view.body),
    `${label}: update main matches renderNodes`,
  );
  assert.equal(page.main, update.main, `${label}: page main matches update`);

  if (view.announcement === null) {
    assert.equal(update.announcement, null, `${label}: null announcement`);
    assert.equal(page.announcement, "", `${label}: empty live region`);
  } else {
    assert.equal(
      update.announcement,
      view.announcement,
      `${label}: update announcement matches view`,
    );
    assert.equal(
      page.announcement,
      escapeHtml(update.announcement),
      `${label}: page live region escaped once`,
    );
    assert.equal(
      unescapeHtml(page.announcement),
      view.announcement,
      `${label}: live region roundtrips`,
    );
  }

  assertNoDoubleEncoding(pageHtml, `${label} (page)`);
  assertNoDoubleEncoding(update.main, `${label} (update)`);
  return { pageHtml, page, update };
}

function makeFixture({ mode }) {
  const skillListingA = {
    source: 'skills.sh & "mirror"',
    name: SKILL_NAME,
    listingUrl: "https://example.invalid/skills/map-kv-a",
    description: SKILL_DESCRIPTION,
    repo: "github.com/example-org/typed-helpers",
    path: "skills/map-kv",
    scores: [
      { label: "Rank<T>", value: '1 & "top"', max: 10 },
      { label: "Fit", value: 9, max: 10 },
    ],
  };

  const skillListingB = {
    source: "skillsmp",
    name: SKILL_NAME,
    listingUrl: "https://example.invalid/skills/map-kv-b",
    description: SKILL_DESCRIPTION,
    repo: "github.com/example-org/typed-helpers",
    path: "skills/map-kv",
    scores: [{ label: "Quality<Q>", value: 8, max: 10 }],
  };

  const beltMatch = {
    candidate: {
      source: "saved",
      entry: {
        id: BELT_ID,
        name: BELT_NAME,
        description: BELT_DESCRIPTION,
        kind: { value: "belt", origin: "stated" },
        provider: {
          value: 'Example "Team" & <Org> — café',
          origin: "stated",
        },
        sources: { value: ['local & "saved"'], origin: "stated" },
        private: false,
        mayBeSaved: true,
      },
    },
    covers: true,
    matched: ["map typed helpers"],
    missing: [],
  };

  const toolEntry = {
    id: TOOL_ID,
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    kind: { value: "tool", origin: "stated" },
    provider: {
      value: "Alpha <MCP> & 'tools' — Zürich",
      origin: "stated",
    },
    sources: { value: ['local-mcp & "cache"'], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };

  const skipped =
    mode === "offline"
      ? [
          {
            source: 'skillsmp & "remote"',
            reason: "offline",
            message: "Source is offline.",
          },
          {
            source: "agentskill.sh <v2>",
            reason: "offline",
            message: "Network unavailable.",
          },
        ]
      : [
          {
            source: 'agentskill.sh <v2> & "slow"',
            reason: "timeout",
            message: "Timed out waiting for reply.",
          },
          {
            source: "registry 'mirror'",
            reason: "limit-reached",
            message: "Rate limit reached.",
          },
        ];

  const respondingSources = mode === "offline" ? 0 : 2;
  const combined = combineSearchResults({
    found: [
      { source: 'skills.sh & "mirror"', results: [skillListingA], more: false },
      { source: "skillsmp", results: [skillListingB], more: false },
    ],
    skipped,
  });

  assert.equal(
    combined.results.length,
    1,
    "both skill listings merge into one result",
  );
  const skillId = combined.results[0].id;

  const baseSnapshot = buildSearchSelection({
    text: QUERY_TEXT,
    combined,
    belts: {
      matches: [beltMatch],
      next: "offer-belt",
      message: "One matching belt.",
      publicUnavailable: false,
    },
    respondingSources,
    trustLabels: {
      [BELT_ID]: TRUST_LABELS.belt,
      [skillId]: TRUST_LABELS.skill,
    },
  });

  const snapshot = buildLocalToolSelection({
    snapshot: baseSnapshot,
    tools: [{ server: TOOL_SERVER, entry: toolEntry }],
    trustLabels: {
      [TOOL_ID]: TRUST_LABELS.tool,
    },
  });

  return {
    snapshot,
    skillId,
    beltId: BELT_ID,
    toolId: TOOL_ID,
    skipped,
    respondingSources,
  };
}

function makeScorePreview() {
  return {
    score: {
      value: 18,
      band: "low",
      tokens: 120,
    },
    estimate: true,
    personPresent: false,
  };
}

test("combined result text roundtrips through search view, full page, and incremental update for partial and offline displays", async () => {
  for (const mode of ["partial", "offline"]) {
    const { snapshot, beltId, skillId, toolId, skipped } = makeFixture({
      mode,
    });

    // All three kinds exist with near-identical labels and distinct IDs.
    assert.equal(snapshot.rows.length, 3, `${mode}: expected 3 rows`);
    assert.deepEqual(
      snapshot.rows.map((row) => row.kind),
      ["belt", "skill", "tool"],
      `${mode}: expected belt, skill, and tool kinds`,
    );
    assert.deepEqual(
      new Set(snapshot.rows.map((row) => row.id)).size,
      3,
      `${mode}: all three IDs must be distinct`,
    );
    assert.equal(
      snapshot.state.state,
      mode === "offline" ? "offline" : "results",
      `${mode}: search state`,
    );
    assert.equal(snapshot.skipped.length, skipped.length, `${mode}: skipped`);

    const view = snapshot.view;

    // 1. Verify ViewNode text nodes retain the exact original unencoded strings.
    const allTextNodes = collectTextNodes(view.body);
    assert.ok(
      allTextNodes.every((text) => !/&(?:amp|lt|gt|quot|#39);/.test(text)),
      `${mode}: view text nodes must not be pre-encoded`,
    );

    const expectedRows = [
      { index: 0, name: BELT_NAME, description: BELT_DESCRIPTION },
      { index: 1, name: SKILL_NAME, description: SKILL_DESCRIPTION },
      { index: 2, name: TOOL_NAME, description: TOOL_DESCRIPTION },
    ];
    for (const item of expectedRows) {
      const nameNode = findElementById(view.body, `result-name-${item.index}`);
      const descNode = findElementById(
        view.body,
        `result-description-${item.index}`,
      );
      assert.ok(nameNode, `${mode}: missing result-name-${item.index}`);
      assert.ok(descNode, `${mode}: missing result-description-${item.index}`);
      assert.equal(
        textContentOf(nameNode),
        item.name,
        `${mode}: row ${item.index} name text node retains original string`,
      );
      assert.equal(
        textContentOf(descNode),
        item.description,
        `${mode}: row ${item.index} description text node retains original string`,
      );
    }

    // Skipped source text nodes retain original strings (sorted by combineSearchResults).
    assert.deepEqual(
      new Set(snapshot.skipped.map((entry) => entry.source)),
      new Set(skipped.map((entry) => entry.source)),
      `${mode}: skipped source names match`,
    );
    for (let i = 0; i < snapshot.skipped.length; i += 1) {
      const skippedNode = findElementById(view.body, `skipped-${i}`);
      assert.ok(skippedNode, `${mode}: missing skipped-${i}`);
      assert.ok(
        textContentOf(skippedNode).includes(snapshot.skipped[i].source),
        `${mode}: skipped-${i} retains original source name`,
      );
    }

    // 2. Render both full page and incremental update and verify parity + single encoding.
    const { pageHtml, update } = assertPageAndUpdateParity(
      view,
      `${mode} search`,
    );

    for (const target of [
      { name: "belt", value: BELT_NAME },
      { name: "belt desc", value: BELT_DESCRIPTION },
      { name: "skill", value: SKILL_NAME },
      { name: "skill desc", value: SKILL_DESCRIPTION },
      { name: "tool", value: TOOL_NAME },
      { name: "tool desc", value: TOOL_DESCRIPTION },
      { name: "query", value: QUERY_TEXT },
      { name: "belt trust", value: TRUST_LABELS.belt },
      { name: "skill trust", value: TRUST_LABELS.skill },
      { name: "tool trust", value: TRUST_LABELS.tool },
      { name: "score label", value: "Rank<T>" },
      { name: "score value", value: '1 & "top"' },
    ]) {
      assertEncodedExactlyOnce(
        pageHtml,
        target.value,
        `${mode} page ${target.name}`,
      );
      assertEncodedExactlyOnce(
        update.main,
        target.value,
        `${mode} update ${target.name}`,
      );
    }

    for (const entry of skipped) {
      assertEncodedExactlyOnce(
        pageHtml,
        entry.source,
        `${mode} page skipped source`,
      );
      assertEncodedExactlyOnce(
        update.main,
        entry.source,
        `${mode} update skipped source`,
      );
    }

    // Confirm partial vs offline headings survive both render paths.
    const expectedHeading =
      mode === "offline" ? "<h2>Offline</h2>" : "<h2>Partial results</h2>";
    assert.ok(pageHtml.includes(expectedHeading), `${mode}: page heading`);
    assert.ok(update.main.includes(expectedHeading), `${mode}: update heading`);

    // 3. Extract actual submitted form values from rendered HTML (single-decoded).
    const hiddenInputs = findInputAttributes(
      update.main,
      /<input type="hidden"[^>]*>/g,
    );
    const beltHidden = hiddenInputs.filter((input) => input.name === "belt");
    assert.equal(beltHidden.length, 1, `${mode}: one hidden belt input`);
    assert.equal(
      beltHidden[0].value,
      beltId,
      `${mode}: hidden belt value roundtrips exact id`,
    );

    const checkboxes = findInputAttributes(
      update.main,
      /<input id="result-item-\d+" type="checkbox"[^>]*>/g,
    );
    assert.equal(checkboxes.length, 2, `${mode}: two pickable checkboxes`);
    assert.deepEqual(
      checkboxes.map((box) => box.value),
      [skillId, toolId],
      `${mode}: checkbox values roundtrip exact skill and tool ids`,
    );

    // Belt ID is refused as a pick item; actual checkbox values are accepted.
    assert.equal(
      readPicks({ item: [beltHidden[0].value] }, snapshot.rows).ok,
      false,
    );
    assert.deepEqual(
      readPicks({ item: checkboxes.map((box) => box.value) }, snapshot.rows),
      { ok: true, ids: [skillId, toolId] },
      `${mode}: readPicks accepts exact decoded checkbox values`,
    );

    // 4. Submit actual belt form values through selectSearchResult and check fidelity.
    const beltOutcome = await selectSearchResult({
      requestId: `req-belt-${mode}`,
      values: { action: ["view-belt"], belt: [beltHidden[0].value] },
      snapshot,
      resolveItems: (target) => {
        assert.equal(target.kind, "belt");
        assert.equal(target.id, beltId);
        return {
          ok: true,
          value: {
            name: target.row.name,
            description: target.row.description,
            items: [
              {
                id: skillId,
                kind: "skill",
                name: SKILL_NAME,
                description: SKILL_DESCRIPTION,
                provider: 'Example "Team" & <Org>',
                trust: TRUST_LABELS.skill,
                tokens: 55,
              },
            ],
          },
        };
      },
      previewScore: (req) => {
        assert.deepEqual(
          req.items.map((item) => item.id),
          [skillId],
        );
        return makeScorePreview();
      },
    });

    assert.equal(beltOutcome.ok, true, `${mode}: belt selection succeeds`);
    const beltRendered = assertPageAndUpdateParity(
      beltOutcome.view,
      `${mode} belt view`,
    );
    assertEncodedExactlyOnce(
      beltRendered.pageHtml,
      BELT_NAME,
      `${mode} belt page name`,
    );
    assertEncodedExactlyOnce(
      beltRendered.update.main,
      BELT_NAME,
      `${mode} belt update name`,
    );
    assertEncodedExactlyOnce(
      beltRendered.update.main,
      BELT_DESCRIPTION,
      `${mode} belt update description`,
    );
    assertEncodedExactlyOnce(
      beltRendered.update.main,
      SKILL_NAME,
      `${mode} belt item name`,
    );

    // 5. Submit actual skill + tool checkbox values through selectLocalToolResult.
    const mixedOutcome = await selectLocalToolResult({
      requestId: `req-items-${mode}`,
      values: {
        action: ["pick-items"],
        item: checkboxes.map((box) => box.value),
      },
      snapshot,
      resolveItems: (target) => {
        assert.deepEqual(target.ids, [skillId, toolId]);
        return {
          ok: true,
          value: {
            name: 'Selected "items" & <mix> — café',
            description: "Combined  <skill> & 'tool' review.",
            items: [
              {
                id: skillId,
                kind: "skill",
                name: SKILL_NAME,
                description: SKILL_DESCRIPTION,
                provider: "example-org",
                trust: TRUST_LABELS.skill,
                tokens: 60,
              },
              {
                id: toolId,
                kind: "tool",
                name: TOOL_NAME,
                description: TOOL_DESCRIPTION,
                provider: "Alpha <MCP> & 'tools' — Zürich",
                trust: TRUST_LABELS.tool,
                tokens: 60,
              },
            ],
          },
        };
      },
      previewScore: (req) => {
        assert.deepEqual(
          req.items.map((item) => item.id),
          [skillId, toolId],
        );
        return makeScorePreview();
      },
    });

    assert.equal(mixedOutcome.ok, true, `${mode}: mixed selection succeeds`);
    assert.deepEqual(mixedOutcome.selectedIds, [skillId, toolId]);
    assert.deepEqual(mixedOutcome.previewedIds, [skillId, toolId]);

    const mixedRendered = assertPageAndUpdateParity(
      mixedOutcome.view,
      `${mode} mixed view`,
    );
    assertEncodedExactlyOnce(
      mixedRendered.update.main,
      SKILL_NAME,
      `${mode} mixed skill`,
    );
    assertEncodedExactlyOnce(
      mixedRendered.update.main,
      TOOL_NAME,
      `${mode} mixed tool`,
    );
    assertEncodedExactlyOnce(
      mixedRendered.update.main,
      TOOL_ID,
      `${mode} mixed tool id value`,
    );

    const mixedCheckboxes = findInputAttributes(
      mixedRendered.update.main,
      /<input type="checkbox" name="item"[^>]*>/g,
    );
    assert.deepEqual(
      mixedCheckboxes.map((box) => box.value),
      [skillId, toolId],
      `${mode}: belt view checkboxes preserve exact skill and tool ids`,
    );
  }
});
