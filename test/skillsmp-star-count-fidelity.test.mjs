import test from "node:test";
import assert from "node:assert/strict";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const requestUrl =
  "https://skillsmp.com/api/v1/skills/search?creator=Example-Org&limit=10&q=pdf";
const listing = (slug, author, stars) => ({
  name: "shared-skill",
  author,
  description: `Replay listing ${slug}.`,
  skillUrl: `https://skillsmp.com/creators/${author.toLowerCase()}/repo/${slug}`,
  githubUrl: `https://github.com/${author}/repo/tree/main/${slug}`,
  stars,
});

test("keeps SkillsMP listings when their optional star count is unusable", async () => {
  const fetch = createReplayFetch({
    exchanges: [
      {
        request: { method: "GET", url: requestUrl, auth: "none" },
        response: {
          status: 200,
          body: {
            success: true,
            data: {
              skills: [
                listing("zero", "Example-Org", 0),
                listing("safe", "example-org", 42),
                listing("negative", "Example-Org", -1),
                listing("fractional", "Example-Org", 1.5),
                listing("imprecise", "Example-Org", 9007199254740992),
                listing("other-creator", "Other-Org", 99),
              ],
              pagination: { hasNext: true, total: 24, totalIsExact: true },
            },
          },
        },
      },
    ],
  });
  const connector = createSkillsmpConnector({
    fetch,
    now: () => Date.UTC(2026, 11, 29, 12, 0, 0),
  });

  const result = await connector.search({
    text: "pdf",
    owner: "Example-Org",
    limit: 10,
  });

  assert.equal(result.ok, true);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 24, exact: true });
  assert.equal(result.dropped, 1);
  assert.deepEqual(
    result.results.map(({ name, listingUrl, scores, official }) => ({
      name,
      listingUrl,
      scores,
      official,
    })),
    [
      {
        name: "shared-skill",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/zero",
        scores: [{ label: "GitHub stars", value: 0 }],
        official: undefined,
      },
      {
        name: "shared-skill",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/safe",
        scores: [{ label: "GitHub stars", value: 42 }],
        official: undefined,
      },
      {
        name: "shared-skill",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/negative",
        scores: [],
        official: undefined,
      },
      {
        name: "shared-skill",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/fractional",
        scores: [],
        official: undefined,
      },
      {
        name: "shared-skill",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/imprecise",
        scores: [],
        official: undefined,
      },
    ],
  );
});
