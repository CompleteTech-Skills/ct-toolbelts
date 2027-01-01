import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

test("unencodable skill segments drop only their rows and later searches recover", async () => {
  const calls = [];
  const connector = createSkillsShConnector({
    official: { owners: ["Official-Owner"] },
    loadSearch: async () => async (query, options) => {
      calls.push({ query, options });
      if (query === "all malformed") {
        return [
          { name: "bad\ud800name", source: "Official-Owner/Repo", installs: 1 },
          {
            name: "ignored fallback",
            source: "Official-Owner/Repo@bad\udfffskill",
            installs: 2,
          },
        ];
      }
      return [
        { name: "Emoji 🧰", source: "Official-Owner/Repo@🧰", installs: 3 },
        {
          name: "Combining e\u0301",
          source: "MixedOwner/MixedRepo@e\u0301",
          installs: 4,
        },
        { name: "Domain", source: "docs.example.com", installs: 5 },
        { name: "bad\ud800name", source: "owner/repo", installs: 6 },
        { name: "bad explicit", source: "owner/repo@x\ud800y", installs: 7 },
      ];
    },
  });

  const allDropped = await connector.search({
    text: "all malformed",
    limit: 2,
  });
  assert.deepEqual(allDropped, {
    ok: true,
    results: [],
    more: true,
    dropped: 2,
  });

  const recovered = await connector.search({ text: "unicode", limit: 5 });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.dropped, 2);
  assert.equal(recovered.more, true);
  assert.deepEqual(
    recovered.results.map(({ name, listingUrl, provider, repo, official }) => ({
      name,
      listingUrl,
      ...(provider === undefined ? {} : { provider }),
      ...(repo === undefined ? {} : { repo }),
      ...(official === undefined ? {} : { official }),
    })),
    [
      {
        name: "Emoji 🧰",
        listingUrl: "https://skills.sh/Official-Owner/Repo/%F0%9F%A7%B0",
        provider: "Official-Owner",
        repo: "github.com/official-owner/repo",
        official: { basis: "skills.sh official list" },
      },
      {
        name: "Combining e\u0301",
        listingUrl: "https://skills.sh/MixedOwner/MixedRepo/e%CC%81",
        provider: "MixedOwner",
        repo: "github.com/mixedowner/mixedrepo",
      },
      {
        name: "Domain",
        listingUrl: "https://skills.sh/",
      },
    ],
  );
  assert.deepEqual(calls, [
    { query: "all malformed", options: { limit: 2 } },
    { query: "unicode", options: { limit: 5 } },
  ]);
});
