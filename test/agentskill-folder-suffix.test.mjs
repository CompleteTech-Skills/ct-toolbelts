import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const owner = "example-org";
const repo = "github.com/example-org/skills";

function row(slug, name, githubPath, extra = {}) {
  return {
    slug: `${owner}/${slug}`,
    name,
    githubOwner: owner,
    githubRepo: "skills",
    githubPath,
    ...extra,
  };
}

test("strips only a complete terminal SKILL.md filename and merges by folder", async () => {
  const data = [
    row("root", "root", "SKILL.md", {
      securityScore: 0,
      tags: ["zero-score", "offline"],
    }),
    row("nested", "nested", "Guides/skill.md"),
    row("suffix", "suffix", "tools/mySKILL.md"),
    row("repeat", "repeat", "skills/skills/SKILL.md"),
    row("same-one", "same", "one/same/SKILL.md"),
    row("same-two", "same", "two/same/SKILL.md"),
    row("nested-match", "nested", "Guides"),
    row("other-owner", "other", "skills/SKILL.md", {
      githubOwner: "someone-else",
    }),
    { slug: "example-org/invalid", githubOwner: owner },
  ];
  let requests = 0;
  const connector = createAgentskillShConnector({
    fetch: async () => {
      requests += 1;
      return {
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ data, total: data.length }),
      };
    },
    now: () => 1234,
  });

  const result = await connector.search({ text: "folders", owner, limit: 20 });
  assert.equal(requests, 1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.dropped, 2);
  assert.deepEqual(
    result.results.map(({ name, path }) => [name, path]),
    [
      ["root", "."],
      ["nested", "Guides"],
      ["suffix", "tools/mySKILL.md"],
      ["repeat", "skills/skills"],
      ["same", "one/same"],
      ["same", "two/same"],
      ["nested", "Guides"],
    ],
  );
  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 0, max: 100 },
  ]);
  assert.deepEqual(result.results[0].tags, ["zero-score", "offline"]);
  assert.equal(
    result.results.every((listing) => listing.provider === owner),
    true,
  );

  const merged = mergeListings([
    ...result.results,
    {
      source: "another-site",
      name: "nested",
      listingUrl: "https://another.example/nested",
      repo,
      path: "Guides",
      scores: [],
    },
  ]);
  assert.equal(merged.length, 6);
  assert.deepEqual(
    merged
      .map(({ origin, foundOn }) => [origin?.path, foundOn])
      .sort(([left], [right]) => left.localeCompare(right)),
    [
      [".", ["agentskill.sh"]],
      ["Guides", ["agentskill.sh", "another-site"]],
      ["one/same", ["agentskill.sh"]],
      ["skills/skills", ["agentskill.sh"]],
      ["tools/mySKILL.md", ["agentskill.sh"]],
      ["two/same", ["agentskill.sh"]],
    ],
  );
});
