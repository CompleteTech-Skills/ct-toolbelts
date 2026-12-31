import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { analyzePublicListProviderDiscovery } from "../packages/core/src/public-list-provider-discovery.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function skill(name, repo, folder, foundOn) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${folder}`,
    `    commit: ${COMMIT}`,
    ...(foundOn ? [`    found_on: [${foundOn.join(", ")}]`] : []),
  ];
}

function tool(server) {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    "    package: npm:@tools/server@1.0.0",
    "    tools:",
    "      - name: run",
    `        fingerprint: sha256:${"a".repeat(64)}`,
  ];
}

function belt(name, items, author = "") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${author || "Synthetic"} belt for provider discovery checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - find public skills",
    "category: research-and-search",
    "items:",
    ...items,
    "",
  ].join("\n");
}

function publicSkill(
  name,
  repo,
  folder,
  provider,
  sources = ["catalog.example"],
) {
  const listing = {
    name,
    repo,
    path: folder,
    listingUrl: `https://catalog.example/${encodeURIComponent(repo)}/${encodeURIComponent(folder)}`,
    sources,
  };
  if (provider !== undefined) listing.provider = provider;
  return entryFromListing(listing, { mayBeSaved: true });
}

function built(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("compares pinned owners with public providers and keeps other labels separate", () => {
  const list = built([
    {
      name: "mixed.yaml",
      text: belt(
        "mixed",
        [
          ...skill("alpha", "github.com/owner-a/shared", "skills/alpha", [
            "owner-a",
          ]),
          ...skill("beta", "github.com/owner-b/shared", "skills/beta", [
            "skills.sh",
          ]),
          ...skill("gamma", "github.com/owner-a/shared", "skills/other", [
            "catalog.example",
          ]),
          ...tool("owner-a"),
        ],
        "belt-author",
      ),
    },
    {
      name: "no-skills.yaml",
      text: belt("no-skills", [...tool("owner-z")]),
    },
  ]);
  const entries = [
    publicSkill(
      "alpha",
      "github.com/owner-a/shared",
      "skills/alpha",
      "owner-a",
      ["owner-a"],
    ),
    publicSkill(
      "beta",
      "github.com/owner-b/shared",
      "skills/beta",
      "third-party",
    ),
    publicSkill(
      "gamma",
      "github.com/owner-a/shared",
      "skills/other",
      undefined,
    ),
  ];

  const report = analyzePublicListProviderDiscovery(list.text, entries);
  assert.deepEqual(report.spanningOwners, [
    {
      file: "belts/mixed.yaml",
      beltName: "mixed",
      owners: ["owner-a", "owner-b"],
    },
  ]);
  assert.deepEqual(report.repeatedFolders, [
    {
      file: "belts/mixed.yaml",
      beltName: "mixed",
      owner: "owner-a",
      folders: [
        { repo: "github.com/owner-a/shared", path: "skills/alpha" },
        { repo: "github.com/owner-a/shared", path: "skills/other" },
      ],
    },
  ]);
  assert.deepEqual(report.withoutSkillPins, [
    { file: "belts/no-skills.yaml", beltName: "no-skills" },
  ]);
  const mixed = report.belts.find((row) => row.beltName === "mixed");
  assert.deepEqual(mixed.skills, [
    {
      repo: "github.com/owner-a/shared",
      owner: "owner-a",
      path: "skills/alpha",
      providers: [{ value: "owner-a", origin: "stated" }],
      providerMatchesOwner: true,
      foundOn: ["owner-a"],
    },
    {
      repo: "github.com/owner-a/shared",
      owner: "owner-a",
      path: "skills/other",
      providers: [],
      providerMatchesOwner: false,
      foundOn: ["catalog.example"],
    },
    {
      repo: "github.com/owner-b/shared",
      owner: "owner-b",
      path: "skills/beta",
      providers: [{ value: "third-party", origin: "stated" }],
      providerMatchesOwner: false,
      foundOn: ["skills.sh"],
    },
  ]);
  assert.equal(JSON.stringify(report).includes("belt-author"), false);
  assert.equal(JSON.stringify(report).includes('"server":"owner-a"'), false);
});

test("reports an owner change despite unchanged belt metadata", () => {
  const make = (owner) =>
    built([
      {
        name: "portable.yaml",
        text: belt(
          "portable",
          skill("same", `github.com/${owner}/repo`, "skills/same", [
            "catalog.example",
          ]),
          "unchanged author text",
        ),
      },
    ]);
  const before = make("old-owner");
  const after = make("new-owner");
  assert.deepEqual(before.list.belts[0].belt, {
    ...after.list.belts[0].belt,
    items: [
      {
        ...after.list.belts[0].belt.items[0],
        repo: "github.com/old-owner/repo",
      },
    ],
  });

  const searchEntries = [
    publicSkill(
      "same",
      "github.com/new-owner/repo",
      "skills/same",
      "new-owner",
    ),
  ];
  const earlier = analyzePublicListProviderDiscovery(before.text, [
    publicSkill(
      "same",
      "github.com/old-owner/repo",
      "skills/same",
      "old-owner",
    ),
  ]);
  const later = analyzePublicListProviderDiscovery(after.text, searchEntries);
  assert.equal(earlier.belts[0].skills[0].providerMatchesOwner, true);
  assert.equal(later.belts[0].skills[0].owner, "new-owner");
  assert.equal(later.belts[0].skills[0].providerMatchesOwner, true);
});

test("uses full repository identity when repositories share a name", () => {
  const list = built([
    {
      name: "twins.yaml",
      text: belt("twins", [
        ...skill("same", "github.com/one/shared", "skills/same", []),
        ...skill("same", "github.com/two/shared", "skills/same", []),
      ]),
    },
  ]);
  const report = analyzePublicListProviderDiscovery(list.text, [
    publicSkill("same", "github.com/one/shared", "skills/same", "one"),
    publicSkill("same", "github.com/two/shared", "skills/same", "two"),
  ]);
  assert.deepEqual(
    report.belts[0].skills.map(({ owner, providerMatchesOwner }) => ({
      owner,
      providerMatchesOwner,
    })),
    [
      { owner: "one", providerMatchesOwner: true },
      { owner: "two", providerMatchesOwner: true },
    ],
  );
});

test("reports same-path folders from distinct repositories owned by one owner", () => {
  const list = built([
    {
      name: "same-path.yaml",
      text: belt("same-path", [
        ...skill("first", "github.com/owner-a/first", ".", []),
        ...skill("second", "github.com/owner-a/second", ".", []),
      ]),
    },
  ]);
  const report = analyzePublicListProviderDiscovery(list.text, []);
  assert.deepEqual(report.repeatedFolders, [
    {
      file: "belts/same-path.yaml",
      beltName: "same-path",
      owner: "owner-a",
      folders: [
        { repo: "github.com/owner-a/first", path: "." },
        { repo: "github.com/owner-a/second", path: "." },
      ],
    },
  ]);
});

test("preserves each origin for matching provider values independent of entry order", () => {
  const list = built([
    {
      name: "origin.yaml",
      text: belt("origin", skill("same", "github.com/owner-a/repo", ".", [])),
    },
  ]);
  const stated = publicSkill("same", "github.com/owner-a/repo", ".", "owner-a");
  const workedOut = structuredClone(stated);
  workedOut.provider.origin = "worked-out";
  const expected = [
    { value: "owner-a", origin: "stated" },
    { value: "owner-a", origin: "worked-out" },
  ];

  for (const entries of [
    [stated, workedOut],
    [workedOut, stated],
  ]) {
    const report = analyzePublicListProviderDiscovery(list.text, entries);
    assert.deepEqual(report.belts[0].skills[0].providers, expected);
    assert.equal(report.belts[0].skills[0].providerMatchesOwner, true);
  }
});

test("shuffled rebuilds keep provider associations stable after serialization", () => {
  const files = [
    {
      name: "zeta.yaml",
      text: belt(
        "zeta",
        skill("z", "github.com/zeta/repo", "skills/z", ["zeta.example"]),
      ),
    },
    {
      name: "alpha.yaml",
      text: belt(
        "alpha",
        skill("a", "github.com/alpha/repo", "skills/a", ["alpha.example"]),
      ),
    },
  ];
  const first = built(files);
  const shuffled = built([...files].reverse());
  assert.equal(shuffled.text, first.text);
  const entries = [
    publicSkill("z", "github.com/zeta/repo", "skills/z", "zeta"),
    publicSkill("a", "github.com/alpha/repo", "skills/a", "alpha"),
  ];
  assert.deepEqual(
    analyzePublicListProviderDiscovery(
      JSON.stringify(JSON.parse(first.text)),
      entries,
    ),
    analyzePublicListProviderDiscovery(shuffled.text, entries),
  );
});
