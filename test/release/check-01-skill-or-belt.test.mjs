import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../../packages/core/src/approval-decisions.ts";
import {
  createBeltDraft,
  partialBeltOffer,
} from "../../packages/core/src/belt-draft.ts";
import { rankBelts, searchBelts } from "../../packages/core/src/belt-search.ts";
import { searchIndex } from "../../packages/core/src/index-search.ts";
import { searchDescription } from "../../packages/server/src/search-guidance.ts";
import { createSkillBackend } from "../../packages/server/src/skill-backend.ts";
import { startFakeAgent } from "./fake-agent.mjs";
import { AGENTS, SOURCE_IDS, sampleBelt, tempDir } from "./samples.mjs";

const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "belt:example",
    name: overrides.name ?? "Example",
    kind: overrides.kind ?? { value: "belt", origin: "stated" },
    sources: overrides.sources ?? {
      value: [SOURCE_IDS[0]],
      origin: "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description !== undefined
      ? { description: overrides.description }
      : {}),
    ...(overrides.tasks !== undefined ? { tasks: overrides.tasks } : {}),
    ...(overrides.category !== undefined
      ? { category: overrides.category }
      : {}),
    ...(overrides.useCases !== undefined
      ? { useCases: overrides.useCases }
      : {}),
    ...(overrides.sourceTags !== undefined
      ? { sourceTags: overrides.sourceTags }
      : {}),
  };
}

function makeSampleCatalog() {
  const docsSkill = makeEntry({
    id: 'skill:["repo","example-org/alpha-skill","skills/alpha-notes"]',
    name: "alpha-notes",
    kind: { value: "skill", origin: "stated" },
    description: "Create documentation pages from outline notes.",
    tasks: {
      value: [{ verb: "create", object: "documentation pages" }],
      origin: "stated",
    },
    category: { value: "writing-and-content", origin: "stated" },
    sources: { value: [SOURCE_IDS[0]], origin: "stated" },
  });

  const reviewSkill = makeEntry({
    id: 'skill:["repo","example-org/beta-skill","skills/beta-review"]',
    name: "beta-review",
    kind: { value: "skill", origin: "stated" },
    description: "Review documentation drafts for clarity.",
    tasks: {
      value: [{ verb: "review", object: "documentation drafts" }],
      origin: "stated",
    },
    category: { value: "writing-and-content", origin: "stated" },
    sources: { value: [SOURCE_IDS[1]], origin: "stated" },
  });

  const pageTool = makeEntry({
    id: 'tool:["docs-server","create_page"]',
    name: "create_page",
    kind: { value: "tool", origin: "stated" },
    description: "Create documentation pages in the sample workspace.",
    tasks: {
      value: [{ verb: "create", object: "documentation pages" }],
      origin: "stated",
    },
    category: { value: "documents-and-files", origin: "stated" },
    sources: { value: [SOURCE_IDS[2]], origin: "stated" },
  });

  const docsBelt = makeEntry({
    id: "belt:sample-docs-belt",
    name: "sample-docs-belt",
    kind: { value: "belt", origin: "stated" },
    description: "Sample portable belt for repeatable release checks.",
    tasks: {
      value: [{ verb: "create", object: "documentation pages" }],
      origin: "stated",
    },
    category: { value: "documents-and-files", origin: "stated" },
    sources: { value: ["public-belt-list"], origin: "stated" },
  });

  const imageSkill = makeEntry({
    id: 'skill:["repo","example-org/image-skill","skills/resize-images"]',
    name: "resize-images",
    kind: { value: "skill", origin: "stated" },
    description: "Resize PNG images to target widths.",
    tasks: {
      value: [{ verb: "resize", object: "images" }],
      origin: "stated",
    },
    category: { value: "design-and-media", origin: "stated" },
    sources: { value: [SOURCE_IDS[3]], origin: "stated" },
  });

  return { docsSkill, reviewSkill, pageTool, docsBelt, imageSkill };
}

test("one need returns the skill", () => {
  const { docsSkill, reviewSkill, imageSkill } = makeSampleCatalog();

  const result = searchIndex([imageSkill, reviewSkill, docsSkill], {
    text: "create documentation pages",
  });

  assert.deepEqual(result, {
    hits: [
      {
        id: docsSkill.id,
        line: "alpha-notes [skill; writing-and-content] - Create documentation pages from outline notes.",
        matched: [
          { field: "task", word: "create" },
          { field: "description", word: "create" },
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "task", word: "pages" },
          { field: "description", word: "pages" },
        ],
      },
      {
        id: reviewSkill.id,
        line: "beta-review [skill; writing-and-content] - Review documentation drafts for clarity.",
        matched: [
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
        ],
      },
    ],
    total: 2,
    hidden: { total: 0, best: [] },
  });
});

test("a fitting belt is always shown, with single items beside it", async () => {
  const { docsSkill, pageTool, docsBelt, imageSkill } = makeSampleCatalog();
  const singleNeed = "create documentation pages";

  const beltResult = await searchBelts({
    needs: [singleNeed],
    local: async () => [],
    publicBelts: async () => [docsBelt],
  });

  assert.deepEqual(beltResult, {
    matches: [
      {
        candidate: {
          source: "public",
          entry: docsBelt,
        },
        covers: true,
        matched: [singleNeed],
        missing: [],
      },
    ],
    next: "offer-belt",
    message: "Found 1 matching belt covering the job.",
    publicUnavailable: false,
  });

  const indexResult = searchIndex([docsSkill, pageTool, docsBelt, imageSkill], {
    text: singleNeed,
  });

  assert.deepEqual(indexResult, {
    hits: [
      {
        id: pageTool.id,
        line: "create_page [tool; documents-and-files] - Create documentation pages in the sample workspace.",
        matched: [
          { field: "name", word: "create" },
          { field: "task", word: "create" },
          { field: "description", word: "create" },
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "name", word: "pages" },
          { field: "task", word: "pages" },
          { field: "description", word: "pages" },
        ],
      },
      {
        id: docsBelt.id,
        line: "sample-docs-belt [belt; documents-and-files] - Sample portable belt for repeatable release checks.",
        matched: [
          { field: "task", word: "create" },
          { field: "task", word: "documentation" },
          { field: "task", word: "pages" },
        ],
      },
      {
        id: docsSkill.id,
        line: "alpha-notes [skill; writing-and-content] - Create documentation pages from outline notes.",
        matched: [
          { field: "task", word: "create" },
          { field: "description", word: "create" },
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "task", word: "pages" },
          { field: "description", word: "pages" },
        ],
      },
    ],
    total: 3,
    hidden: { total: 0, best: [] },
  });

  assert.match(
    searchDescription,
    /fitting belt first with single items beside it/i,
  );
});

test("no fitting belt says so and moves to single items", async () => {
  const { docsSkill, reviewSkill, imageSkill } = makeSampleCatalog();
  const unrelatedBelt = makeEntry({
    id: "belt:images-only",
    name: "images-only",
    description: "Resize and compress images.",
    tasks: {
      value: [{ verb: "resize", object: "images" }],
      origin: "stated",
    },
    category: { value: "design-and-media", origin: "stated" },
  });

  const beltResult = await searchBelts({
    needs: ["create documentation pages", "review documentation drafts"],
    local: async () => [],
    publicBelts: async () => [unrelatedBelt],
  });

  assert.deepEqual(beltResult, {
    matches: [],
    next: "single-items",
    message: "No belt fits this job. Single items come next.",
    publicUnavailable: false,
  });

  const fallbackResult = searchIndex([imageSkill, docsSkill, reviewSkill], {
    text: "create documentation pages review drafts",
  });

  assert.deepEqual(fallbackResult, {
    hits: [
      {
        id: reviewSkill.id,
        line: "beta-review [skill; writing-and-content] - Review documentation drafts for clarity.",
        matched: [
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "name", word: "review" },
          { field: "task", word: "review" },
          { field: "description", word: "review" },
          { field: "task", word: "drafts" },
          { field: "description", word: "drafts" },
        ],
      },
      {
        id: docsSkill.id,
        line: "alpha-notes [skill; writing-and-content] - Create documentation pages from outline notes.",
        matched: [
          { field: "task", word: "create" },
          { field: "description", word: "create" },
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "task", word: "pages" },
          { field: "description", word: "pages" },
        ],
      },
    ],
    total: 2,
    hidden: { total: 0, best: [] },
  });
});

test("a partial belt is offered with its missing parts listed", async () => {
  const { docsBelt } = makeSampleCatalog();
  const beltFile = await sampleBelt();
  const needs = [
    "create documentation pages",
    "review documentation drafts",
    "publish release notes",
  ];

  const result = await searchBelts({
    needs,
    local: async () => [{ source: "saved", entry: docsBelt }],
    publicBelts: async () => [],
  });

  assert.deepEqual(result, {
    matches: [
      {
        candidate: { source: "saved", entry: docsBelt },
        covers: false,
        matched: ["create documentation pages"],
        missing: ["review documentation drafts", "publish release notes"],
      },
    ],
    next: "offer-partial",
    message:
      'No belt covers every need. Top saved-first match "sample-docs-belt" is missing: review documentation drafts, publish release notes.',
    publicUnavailable: false,
  });

  const offer = partialBeltOffer({
    id: docsBelt.id,
    belt: beltFile,
    matched: result.matches[0].matched,
    missing: result.matches[0].missing,
  });

  assert.deepEqual(offer, {
    id: "belt:sample-docs-belt",
    name: "sample-docs-belt",
    missing: ["review documentation drafts", "publish release notes"],
    text: "The sample-docs-belt belt is missing: review documentation drafts, publish release notes.",
  });
});

test("items added one by one are tracked as one set", async () => {
  const draft = createBeltDraft({
    needs: ["create documentation pages", "review documentation drafts"],
  });

  const fromFirstSource = {
    ref: { kind: "skill", id: "alpha-notes" },
    item: {
      kind: "skill",
      name: "alpha-notes",
      repo: "github.com/example-org/alpha-skill",
      path: "skills/alpha-notes",
      commit: COMMIT_A,
      found_on: [SOURCE_IDS[0]],
    },
    foundOn: SOURCE_IDS[0],
    need: "create documentation pages",
  };

  const fromSecondSource = {
    ref: { kind: "skill", id: "beta-review" },
    item: {
      kind: "skill",
      name: "beta-review",
      repo: "github.com/example-org/beta-skill",
      path: "skills/beta-review",
      commit: COMMIT_B,
      found_on: [SOURCE_IDS[1]],
    },
    foundOn: SOURCE_IDS[1],
    need: "review documentation drafts",
  };

  assert.equal(draft.startBeltId, null);
  assert.deepEqual(draft.missing(), [
    "create documentation pages",
    "review documentation drafts",
  ]);

  const firstResult = await draft.add(fromFirstSource, async () => ({
    status: "loaded",
  }));
  assert.deepEqual(firstResult, { status: "added" });
  assert.deepEqual(draft.missing(), ["review documentation drafts"]);

  const secondResult = await draft.add(fromSecondSource, async () => ({
    status: "loaded",
  }));
  assert.deepEqual(secondResult, { status: "added" });
  assert.deepEqual(draft.missing(), []);

  assert.deepEqual(draft.added(), [
    { ref: fromFirstSource.ref, item: fromFirstSource.item },
    { ref: fromSecondSource.ref, item: fromSecondSource.item },
  ]);
});

test("starter belts get no special rank, approval or trust", async () => {
  const starterBelt = makeEntry({
    id: "belt:starter-docs",
    name: "starter-docs",
    description: "Starter belt for creating documentation pages.",
    sourceTags: ["starter"],
    tasks: {
      value: [{ verb: "create", object: "documentation pages" }],
      origin: "stated",
    },
    sources: { value: ["public-belt-list"], origin: "stated" },
  });

  const ordinaryBelt = makeEntry({
    id: "belt:alpha-docs",
    name: "alpha-docs",
    description: "Create documentation pages.",
    tasks: {
      value: [{ verb: "create", object: "documentation pages" }],
      origin: "stated",
    },
    sources: { value: ["public-belt-list"], origin: "stated" },
  });

  const ranked = rankBelts(
    ["create documentation pages"],
    [
      { source: "public", entry: starterBelt },
      { source: "public", entry: ordinaryBelt },
    ],
  );

  assert.deepEqual(ranked, [
    {
      candidate: { source: "public", entry: ordinaryBelt },
      covers: true,
      matched: ["create documentation pages"],
      missing: [],
    },
    {
      candidate: { source: "public", entry: starterBelt },
      covers: true,
      matched: ["create documentation pages"],
      missing: [],
    },
  ]);

  const searchResult = await searchBelts({
    needs: ["create documentation pages"],
    local: async () => [],
    publicBelts: async () => [starterBelt, ordinaryBelt],
  });

  assert.deepEqual(searchResult, {
    matches: ranked,
    next: "offer-belt",
    message: "Found 2 matching belts covering the job.",
    publicUnavailable: false,
  });

  const approval = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: starterBelt.id,
    setting: "one-time",
    itemId: starterBelt.id,
    currentVersion: "1.0.0",
    isNewItem: true,
    scan: "passed",
  });

  assert.deepEqual(approval, {
    outcome: "approval-required",
    reason: "No valid approval evidence matches this operation and scope.",
    requiresHumanApproval: true,
  });
});

test("searching never loads or downloads", async (t) => {
  const { docsBelt, docsSkill, pageTool } = makeSampleCatalog();
  const recorded = {
    searches: [],
    locates: [],
    downloads: [],
    scans: [],
    approvalsAsked: [],
    grantsSaved: [],
    originsSet: [],
  };

  const beltResult = await searchBelts({
    needs: ["create documentation pages"],
    local: async () => [{ source: "saved", entry: docsBelt }],
    publicBelts: async () => [],
  });
  assert.equal(beltResult.next, "offer-belt");

  const indexResult = searchIndex([docsBelt, docsSkill, pageTool], {
    text: "create documentation pages",
  });
  assert.equal(indexResult.total, 3);

  const root = await tempDir(t);
  const backend = createSkillBackend({
    overrides: { list: async () => [], add: async () => {} },
    siteNames: [SOURCE_IDS[0]],
    async search(text) {
      recorded.searches.push(text);
      return {
        found: [
          {
            source: SOURCE_IDS[0],
            name: "alpha-notes",
            description: "Create documentation pages from outline notes.",
            repo: "example-org/alpha-skill",
            path: "skills/alpha-notes",
            listingUrl: "https://example.test/skills/alpha-notes",
          },
        ],
        skipped: [],
      };
    },
    async locate(place) {
      recorded.locates.push(place);
      throw new Error("locate must not run during search");
    },
    async download(identity) {
      recorded.downloads.push(identity);
      throw new Error("download must not run during search");
    },
    scanners: { names: ["fake-release-scanner"], sendDataOut: false },
    async scan(folder) {
      recorded.scans.push(folder);
      throw new Error("scan must not run during search");
    },
    async ask(question) {
      recorded.approvalsAsked.push(question);
      return "unavailable";
    },
    grants: {
      async find(scope, scopeId) {
        if (scope === "source" && scopeId === "skill-sites") {
          return {
            valid: true,
            scope: "source",
            scopeId: "skill-sites",
            setting: "never-ask",
            operations: ["search"],
          };
        }
        return undefined;
      },
      async save(grant, label) {
        recorded.grantsSaved.push({ grant, label });
      },
    },
    origins: {
      async get() {
        return undefined;
      },
      async set(name, identity) {
        recorded.originsSet.push({ name, identity });
      },
    },
    async contextWindow() {
      return 200_000;
    },
  });

  const agent = await startFakeAgent({
    agent: AGENTS[0],
    backend,
    root,
    sessionId: "search-only-session",
  });

  const response = await agent.call("search", {
    query: "create documentation pages",
  });
  assert.equal(response.isError, false);
  assert.deepEqual(recorded, {
    searches: ["create documentation pages"],
    locates: [],
    downloads: [],
    scans: [],
    approvalsAsked: [],
    grantsSaved: [],
    originsSet: [],
  });
});

test("a filter that hides a fitting belt says so", () => {
  const { docsBelt, docsSkill, pageTool } = makeSampleCatalog();

  const result = searchIndex([docsBelt, docsSkill, pageTool], {
    text: "create documentation pages",
    filters: { kind: "skill" },
  });

  assert.deepEqual(result, {
    hits: [
      {
        id: docsSkill.id,
        line: "alpha-notes [skill; writing-and-content] - Create documentation pages from outline notes.",
        matched: [
          { field: "kind", word: "skill" },
          { field: "task", word: "create" },
          { field: "description", word: "create" },
          { field: "task", word: "documentation" },
          { field: "description", word: "documentation" },
          { field: "task", word: "pages" },
          { field: "description", word: "pages" },
        ],
      },
    ],
    total: 1,
    hidden: {
      total: 2,
      best: [
        {
          id: pageTool.id,
          line: "create_page [tool; documents-and-files] - Create documentation pages in the sample workspace.",
          hiddenBy: ["kind"],
        },
        {
          id: docsBelt.id,
          line: "sample-docs-belt [belt; documents-and-files] - Sample portable belt for repeatable release checks.",
          hiddenBy: ["kind"],
        },
      ],
    },
  });
});
