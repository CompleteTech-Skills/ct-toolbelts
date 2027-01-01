import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  accessibilityProblems,
  announceScoreChange,
} from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertReviewView(view, { heading, actions, announcement }, step) {
  assert.deepEqual(accessibilityProblems(view), [], `${step}: accessibility`);
  const headings = findElements(view.body, (node) => node.tag === "h2");
  assert.equal(headings.length, 1, `${step}: one current step heading`);
  assert.equal(textOf(headings[0]), heading, `${step}: current heading`);

  const controls = findElements(view.body, (node) =>
    ["input", "button"].includes(node.tag.toLowerCase()),
  );
  for (const control of controls) {
    if (
      control.tag.toLowerCase() === "input" &&
      control.attrs.type === "hidden"
    )
      continue;
    const label = findElements(
      view.body,
      (node) =>
        node.tag.toLowerCase() === "label" &&
        (findElements(node.children, (child) => child === control).length > 0 ||
          (typeof control.attrs.id === "string" &&
            node.attrs.for === control.attrs.id)),
    )[0];
    assert.ok(
      label || (control.tag.toLowerCase() === "button" && textOf(control)),
      `${step}: ${control.tag} ${JSON.stringify(control.attrs)} has associated text`,
    );
  }

  const update = renderUpdate(view);
  assert.match(update.main, new RegExp(heading));
  for (const action of actions)
    assert.match(update.main, new RegExp(action, "i"));
  assert.equal(update.announcement, announcement, `${step}: live announcement`);
  assert.match(renderPage(view), /aria-live="polite"/);
  return update;
}

const listing = (name, path, tokens) => ({
  source: "skills.sh",
  name,
  listingUrl: `https://skills.sh/example/${path}`,
  description: `${name} description`,
  repo: "github.com/example-org/review-skills",
  path: `skills/${path}`,
  scores: [{ label: "Installs", value: 12 }],
  tokens,
});

test("keyboard review navigation keeps mixed previews and returning partial results accessible", async () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing("Review skill", "review-skill", 400),
          listing("Review tool", "review-tool", 900),
        ],
      },
    ],
    skipped: [
      { source: "agentskill.sh", reason: "offline", message: "Offline." },
    ],
  });
  const snapshot = buildSearchSelection({
    text: "review",
    combined,
    respondingSources: 1,
  });
  const searchUpdate = assertReviewView(
    snapshot.view,
    {
      heading: "Partial results",
      actions: ["Review skill", "Review tool", "agentskill.sh", "offline"],
      announcement: snapshot.view.announcement,
    },
    "partial search results",
  );
  assert.match(searchUpdate.announcement ?? "", /2 results/);
  assert.match(searchUpdate.main, /agentskill\.sh/i);

  const ids = snapshot.rows.map((row) => row.id);
  const selected = await selectSearchResult({
    requestId: "mixed-preview-a",
    values: { action: ["pick-items"], item: ids },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Mixed review belt",
        items: [
          {
            id: "review-skill",
            kind: "skill",
            name: "Review skill",
            provider: "example-org",
            trust: "Trust not known",
            tokens: 400,
          },
          {
            id: "review-tool",
            kind: "tool",
            name: "Review tool",
            provider: "example-org",
            trust: "Trust not known",
            tokens: 900,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: calculateLoadScore({
        items: [
          { kind: "skill", tokens: 400, loaded: true },
          { kind: "tool", tokens: 900, loaded: true },
        ],
        totalContext: 10000,
      }),
      estimate: false,
      personPresent: true,
    }),
  });
  assert.equal(selected.ok, true);
  const previewA = assertReviewView(
    selected.view,
    {
      heading: "Mixed review belt",
      actions: ["Update score", "Load"],
      announcement: selected.view.announcement,
    },
    "mixed belt preview",
  );
  assert.match(previewA.main, /skill: Review skill/);
  assert.match(previewA.main, /tool: Review tool/);
  assert.match(previewA.main, /Load score/);

  const before = selected.beltInput.warning;
  const nextScore = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 7000, loaded: true },
      { kind: "tool", tokens: 9000, loaded: true },
    ],
    totalContext: 10000,
  });
  const nextWarning = describeScore(nextScore, {
    estimate: false,
    personPresent: true,
  });
  assert.equal(nextScore.itemCount, selected.beltInput.items.length);
  const changedAnnouncement = announceScoreChange(before, nextWarning);
  assert.ok(
    changedAnnouncement,
    "same item count still announces changed score and level",
  );
  assert.match(changedAnnouncement, new RegExp(nextWarning.score));
  assert.match(changedAnnouncement, new RegExp(nextWarning.label));

  const partial = buildSearchSelection({
    text: "review",
    combined: {
      ...combined,
      skipped: [
        {
          source: "skillsdirectory.com",
          reason: "timeout",
          message: "Timed out.",
        },
      ],
    },
    respondingSources: 0,
  });
  const unavailable = await selectSearchResult({
    requestId: "mixed-preview-unavailable",
    values: { action: ["pick-items"], item: [partial.rows[0].id] },
    snapshot: partial,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Partial review belt",
        items: [
          {
            id: "review-skill",
            kind: "skill",
            name: "Review skill",
            provider: "example-org",
            trust: "Trust not known",
            tokens: 400,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: {
        ...calculateLoadScore({
          items: [{ kind: "skill", tokens: 400, loaded: true }],
          totalContext: 10000,
        }),
        display: "unknown",
        level: null,
      },
      estimate: true,
      personPresent: true,
    }),
  });
  assert.equal(unavailable.ok, true, unavailable.ok ? "" : unavailable.message);
  const returned = assertReviewView(
    partial.view,
    {
      heading: "All sources failed",
      actions: [
        "Review skill",
        "Review tool",
        "skillsdirectory.com",
        "Timed out",
      ],
      announcement: partial.view.announcement,
    },
    "return to all-sources-failed results",
  );
  assert.match(returned.announcement ?? "", /2 results/);
  assert.match(unavailable.view.announcement ?? "", /unknown Unknown/i);
  assert.match(unavailable.view.announcement ?? "", /no score/i);
  assert.equal(unavailable.beltInput.warning.level, null);
  assert.match(renderUpdate(unavailable.view).main, /\? Unknown: unknown/);
});
