import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function responseFor(securityScore) {
  const target = {
    slug: "example-org/guide",
    name: "Guide",
    description: "A shared guide listing.",
    githubOwner: "example-org",
    githubRepo: "guides",
    githubPath: "skills/guide/SKILL.md",
    installCount: 31,
    githubStars: 12,
  };
  if (securityScore !== "missing") target.securityScore = securityScore;

  return {
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://agentskill.sh/api/skills?q=guide&limit=10",
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            data: [
              target,
              {
                slug: "other-org/guide",
                name: "Guide",
                description: "A namesake in another folder.",
                githubOwner: "other-org",
                githubRepo: "guides",
                githubPath: "skills/guide/SKILL.md",
                securityScore: 77,
                installCount: 4,
                githubStars: 2,
              },
            ],
            hasMore: false,
            total: 2,
            totalExact: true,
          },
        },
      },
    ],
  };
}

test("agentskill.sh score refresh replays through combined results and picker", async () => {
  let currentFixture = responseFor(84);
  const connector = createAgentskillShConnector({
    fetch: (url, init) => createReplayFetch(currentFixture)(url, init),
    now: () => 1234,
  });

  const cases = [
    {
      score: 84,
      expected: { label: "agentskill.sh security score", value: 84, max: 100 },
    },
    {
      score: 0,
      expected: { label: "agentskill.sh security score", value: 0, max: 100 },
    },
    { score: "missing", expected: undefined },
    { score: 101, expected: undefined },
  ];

  for (const { score, expected } of cases) {
    currentFixture = responseFor(score);
    const answer = await connector.search({ text: "guide" });
    assert.equal(answer.ok, true);

    const combined = combineSearchResults({
      found: [
        { source: "agentskill.sh", results: answer.results, more: answer.more },
        {
          source: "skills.sh",
          more: false,
          results: [
            {
              source: "skills.sh",
              name: "Guide",
              listingUrl: "https://skills.sh/example-org/guide",
              repo: "github.com/example-org/guides",
              path: "skills/guide",
              scores: [{ label: "Stars", value: 19 }],
            },
          ],
        },
      ],
      skipped: [],
    });
    const target = combined.results.find(
      (result) => result.origin?.repo === "github.com/example-org/guides",
    );
    const namesake = combined.results.find(
      (result) => result.origin?.repo === "github.com/other-org/guides",
    );
    assert.ok(target);
    assert.ok(namesake);
    assert.notEqual(target.id, namesake.id);

    const agentskillListing = target.listings.find(
      (listing) => listing.source === "agentskill.sh",
    );
    assert.ok(agentskillListing);
    const securityScores = agentskillListing.scores.filter(
      (entry) => entry.label === "agentskill.sh security score",
    );
    assert.deepEqual(securityScores, expected ? [expected] : []);
    assert.deepEqual(
      agentskillListing.scores.filter((entry) =>
        ["installCount", "githubStars"].includes(entry.label),
      ),
      [
        { label: "installCount", value: 31 },
        { label: "githubStars", value: 12 },
      ],
    );

    const snapshot = buildSearchSelection({
      text: "guide",
      combined,
      respondingSources: 2,
    });
    const row = snapshot.rows.find((entry) => entry.id === target.id);
    assert.ok(row);
    assert.deepEqual(
      row.scores.find(
        (entry) =>
          entry.source === "agentskill.sh" &&
          entry.label === "agentskill.sh security score",
      ),
      expected ? { ...expected, source: "agentskill.sh" } : undefined,
    );
    assert.deepEqual(
      row.scores.find((entry) => entry.source === "skills.sh"),
      { source: "skills.sh", label: "Stars", value: 19 },
    );

    const html = renderNodes(snapshot.view.body);
    const targetRowIndex = snapshot.rows.findIndex(
      (entry) => entry.id === target.id,
    );
    const targetScoreStart = html.indexOf(
      `id="result-scores-${targetRowIndex}"`,
    );
    const targetScoreEnd = html.indexOf("</ul>", targetScoreStart);
    const targetScoreHtml = html.slice(targetScoreStart, targetScoreEnd);
    if (expected) {
      assert.ok(
        targetScoreHtml.includes(
          `agentskill.sh: agentskill.sh security score ${expected.value} / 100`,
        ),
      );
    } else {
      assert.doesNotMatch(
        targetScoreHtml,
        /agentskill\.sh: agentskill\.sh security score/,
      );
    }
    assert.match(html, /agentskill\.sh: installCount 31/);
    assert.match(html, /agentskill\.sh: githubStars 12/);
    assert.match(html, /skills\.sh: Stars 19/);
    assert.match(html, /other-org/);
  }
});
