import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const INDEX_SEARCH_URL = new URL(
  "../packages/core/src/index-search.ts",
  import.meta.url,
).href;
const LOCAL_INDEX_URL = new URL(
  "../packages/core/src/local-index.ts",
  import.meta.url,
).href;
const LOCAL_QUERY_URL = new URL(
  "../packages/core/src/local-query-pages.ts",
  import.meta.url,
).href;

const WORKER_SCRIPT = `
const payload = JSON.parse(process.argv[1]);
const { action, indexPath, entries, queries, requestedLocale, requestedTag } = payload;

const { explainRankingOrder, searchIndex } = await import(payload.indexSearchUrl);
const { nodeIndexFile, openLocalIndex } = await import(payload.localIndexUrl);
const { startLocalQuery } = await import(payload.localQueryUrl);

const resolvedCollatorLocale = new Intl.Collator().resolvedOptions().locale;
const resolvedDateLocale = new Intl.DateTimeFormat().resolvedOptions().locale;
let canonicalTag = null;
let supportedTags = [];
try {
  canonicalTag = Intl.getCanonicalLocales(requestedTag);
  supportedTags = Intl.Collator.supportedLocalesOf([requestedTag]);
} catch {
  canonicalTag = null;
  supportedTags = [];
}

const localeInfo = {
  requestedLocale,
  requestedTag,
  canonicalTag,
  supportedTags,
  runtimeSupported: supportedTags.length > 0,
  resolvedCollatorLocale,
  resolvedDateLocale,
  resolvedMatchesRequested:
    supportedTags.length > 0 &&
    resolvedCollatorLocale.toLowerCase() === supportedTags[0].toLowerCase(),
};

const index = await openLocalIndex(nodeIndexFile(indexPath));

if (action === "write") {
  await index.add("synthetic", entries);
  console.log(JSON.stringify({ localeInfo, storedIds: index.all().map((entry) => entry.id) }));
} else if (action === "query") {
  const allEntries = index.all();
  const results = {};
  for (const spec of queries) {
    const first = searchIndex(allEntries, spec.query);
    const pages = [];
    const session = startLocalQuery(index, spec.query);
    let current = session.result;
    while (current !== undefined) {
      pages.push(current);
      current = session.nextPage(current);
    }
    const output = { first, pages };
    if (spec.explainPair) {
      output.explain = explainRankingOrder(
        allEntries,
        spec.query,
        spec.explainPair[0],
        spec.explainPair[1],
      );
    }
    results[spec.name] = output;
  }
  console.log(JSON.stringify({ localeInfo, storedIds: allEntries.map((entry) => entry.id), results }));
} else {
  throw new Error("Unknown action: " + String(action));
}
`;

const LOCALE_ENV_KEYS = [
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LANGUAGE",
];

function childEnvForLocale(locale) {
  const env = { ...process.env };
  for (const key of LOCALE_ENV_KEYS) {
    delete env[key];
  }
  env.LANG = locale;
  env.LC_ALL = locale;
  env.LC_COLLATE = locale;
  env.LC_CTYPE = locale;
  env.LANGUAGE = locale;
  return env;
}

function runInLocaleSubprocess(payload) {
  const res = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      WORKER_SCRIPT,
      JSON.stringify({
        ...payload,
        indexSearchUrl: INDEX_SEARCH_URL,
        localIndexUrl: LOCAL_INDEX_URL,
        localQueryUrl: LOCAL_QUERY_URL,
      }),
    ],
    {
      env: childEnvForLocale(payload.requestedLocale),
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.equal(
    res.status,
    0,
    `subprocess failed for locale ${payload.requestedLocale}: ${res.stderr || res.stdout}`,
  );
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines.at(-1));
}

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({ id, name, category, kind = "skill", description }) {
  return {
    id,
    name,
    description,
    kind: marked(kind),
    category: marked(category),
    provider: marked("synthetic-provider"),
    tasks: marked([{ verb: "check", object: "entries" }]),
    useCases: marked(["deterministic search"]),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const SYNTHETIC_ENTRIES = [
  makeEntry({
    id: "skill:tie-2",
    name: "Archive café",
    category: "documents-and-files",
    description: "Numeric suffix two",
  }),
  makeEntry({
    id: "skill:tie-10",
    name: "Archive café",
    category: "documents-and-files",
    description: "Numeric suffix ten",
  }),
  makeEntry({
    id: "skill:tie-02",
    name: "Archive cafe\u0301",
    category: "documents-and-files",
    description: "Decomposed accent entry",
  }),
  makeEntry({
    id: "skill:tie-01",
    name: "Archive café",
    category: "documents-and-files",
    description: "Composed accent entry",
  }),
  makeEntry({
    id: "belt:hidden-archive",
    name: "Archive café",
    category: "testing-and-quality",
    kind: "belt",
    description: "Matches text but wrong category",
  }),
  makeEntry({
    id: "skill:tr-dotted",
    name: "\u0130stanbul guide",
    category: "documents-and-files",
    description: "Starts with capital dotted I",
  }),
  makeEntry({
    id: "skill:tr-dotless",
    name: "ısparta guide",
    category: "documents-and-files",
    description: "Starts with lowercase dotless i",
  }),
  makeEntry({
    id: "skill:tr-ascii",
    name: "Istanbul guide",
    category: "documents-and-files",
    description: "Starts with ASCII capital I",
  }),
  makeEntry({
    id: "skill:resume-decomposed",
    name: "re\u0301sume\u0301 helper",
    category: "security",
    description: "Hidden by documents-and-files filter",
  }),
  makeEntry({
    id: "skill:resume-composed",
    name: "résumé helper",
    category: "documents-and-files",
    description: "Visible composed accent match",
  }),
];

const EXPECTED_STORED_IDS = [
  "belt:hidden-archive",
  "skill:resume-composed",
  "skill:resume-decomposed",
  "skill:tie-01",
  "skill:tie-02",
  "skill:tie-10",
  "skill:tie-2",
  "skill:tr-ascii",
  "skill:tr-dotless",
  "skill:tr-dotted",
];

const QUERIES = [
  {
    name: "tiesPagedWithHidden",
    query: {
      text: "archive café",
      filters: { category: "documents-and-files" },
      limit: 2,
      offset: 0,
    },
    explainPair: ["skill:tie-2", "skill:tie-10"],
  },
  {
    name: "decomposedAccentWithHidden",
    query: {
      text: "re\u0301sume\u0301",
      filters: { category: "documents-and-files" },
      limit: 5,
      offset: 0,
    },
  },
  {
    name: "dottedCapitalI",
    query: {
      text: "\u0130stanbul",
      limit: 5,
      offset: 0,
    },
  },
  {
    name: "asciiCapitalI",
    query: {
      text: "Istanbul",
      limit: 5,
      offset: 0,
    },
  },
  {
    name: "dotlessLowerI",
    query: {
      text: "ısparta",
      limit: 5,
      offset: 0,
    },
  },
  {
    name: "filterOnlyOrder",
    query: {
      filters: { category: "documents-and-files" },
      limit: 4,
      offset: 0,
    },
  },
];

const EXPECTED_RESULTS = {
  tiesPagedWithHidden: {
    pages: [
      {
        total: 4,
        nextOffset: 2,
        hits: [
          {
            id: "skill:tie-01",
            line: "Archive café [skill; documents-and-files] - Composed accent entry",
            matched: [
              { field: "category", word: "documents-and-files" },
              { field: "name", word: "archive" },
              { field: "name", word: "café" },
            ],
          },
          {
            id: "skill:tie-02",
            line: "Archive cafe\u0301 [skill; documents-and-files] - Decomposed accent entry",
            matched: [
              { field: "category", word: "documents-and-files" },
              { field: "name", word: "archive" },
              { field: "name", word: "café" },
            ],
          },
        ],
        hidden: {
          total: 1,
          best: [
            {
              id: "belt:hidden-archive",
              line: "Archive café [belt; testing-and-quality] - Matches text but wrong category",
              hiddenBy: ["category"],
            },
          ],
        },
      },
      {
        total: 4,
        hits: [
          {
            id: "skill:tie-10",
            line: "Archive café [skill; documents-and-files] - Numeric suffix ten",
            matched: [
              { field: "category", word: "documents-and-files" },
              { field: "name", word: "archive" },
              { field: "name", word: "café" },
            ],
          },
          {
            id: "skill:tie-2",
            line: "Archive café [skill; documents-and-files] - Numeric suffix two",
            matched: [
              { field: "category", word: "documents-and-files" },
              { field: "name", word: "archive" },
              { field: "name", word: "café" },
            ],
          },
        ],
        hidden: {
          total: 1,
          best: [
            {
              id: "belt:hidden-archive",
              line: "Archive café [belt; testing-and-quality] - Matches text but wrong category",
              hiddenBy: ["category"],
            },
          ],
        },
      },
    ],
    explainOrdered: ["skill:tie-10", "skill:tie-2"],
    explainDecidedBy: "id",
  },
  decomposedAccentWithHidden: {
    pages: [
      {
        total: 1,
        hits: [
          {
            id: "skill:resume-composed",
            line: "résumé helper [skill; documents-and-files] - Visible composed accent match",
            matched: [
              { field: "category", word: "documents-and-files" },
              { field: "name", word: "résumé" },
            ],
          },
        ],
        hidden: {
          total: 1,
          best: [
            {
              id: "skill:resume-decomposed",
              line: "re\u0301sume\u0301 helper [skill; security] - Hidden by documents-and-files filter",
              hiddenBy: ["category"],
            },
          ],
        },
      },
    ],
  },
  dottedCapitalI: {
    pages: [
      {
        total: 1,
        hits: [
          {
            id: "skill:tr-dotted",
            line: "\u0130stanbul guide [skill; documents-and-files] - Starts with capital dotted I",
            matched: [{ field: "name", word: "i\u0307stanbul" }],
          },
        ],
        hidden: { total: 0, best: [] },
      },
    ],
  },
  asciiCapitalI: {
    pages: [
      {
        total: 1,
        hits: [
          {
            id: "skill:tr-ascii",
            line: "Istanbul guide [skill; documents-and-files] - Starts with ASCII capital I",
            matched: [{ field: "name", word: "istanbul" }],
          },
        ],
        hidden: { total: 0, best: [] },
      },
    ],
  },
  dotlessLowerI: {
    pages: [
      {
        total: 1,
        hits: [
          {
            id: "skill:tr-dotless",
            line: "ısparta guide [skill; documents-and-files] - Starts with lowercase dotless i",
            matched: [{ field: "name", word: "ısparta" }],
          },
        ],
        hidden: { total: 0, best: [] },
      },
    ],
  },
  filterOnlyOrder: {
    pages: [
      {
        total: 8,
        nextOffset: 4,
        hits: [
          {
            id: "skill:resume-composed",
            line: "résumé helper [skill; documents-and-files] - Visible composed accent match",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tie-01",
            line: "Archive café [skill; documents-and-files] - Composed accent entry",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tie-02",
            line: "Archive cafe\u0301 [skill; documents-and-files] - Decomposed accent entry",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tie-10",
            line: "Archive café [skill; documents-and-files] - Numeric suffix ten",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
        ],
        hidden: { total: 0, best: [] },
      },
      {
        total: 8,
        hits: [
          {
            id: "skill:tie-2",
            line: "Archive café [skill; documents-and-files] - Numeric suffix two",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tr-ascii",
            line: "Istanbul guide [skill; documents-and-files] - Starts with ASCII capital I",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tr-dotless",
            line: "ısparta guide [skill; documents-and-files] - Starts with lowercase dotless i",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
          {
            id: "skill:tr-dotted",
            line: "\u0130stanbul guide [skill; documents-and-files] - Starts with capital dotted I",
            matched: [{ field: "category", word: "documents-and-files" }],
          },
        ],
        hidden: { total: 0, best: [] },
      },
    ],
  },
};

const WRITER_LOCALES = [
  { env: "en_US.UTF-8", tag: "en-US" },
  { env: "tr_TR.UTF-8", tag: "tr-TR" },
];

const READER_LOCALES = [
  { env: "C", tag: "C" },
  { env: "en_US.UTF-8", tag: "en-US" },
  { env: "tr_TR.UTF-8", tag: "tr-TR" },
  { env: "de_DE.UTF-8", tag: "de-DE" },
  { env: "sv_SE.UTF-8", tag: "sv-SE" },
  { env: "ja_JP.UTF-8", tag: "ja-JP" },
];

test("search ordering, normalization, lines, hidden reasons and pagination are identical across child locales and reversed input order", async (t) => {
  const parentEnvSnapshot = { ...process.env };
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "query-locale-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const observedLocales = [];

  for (const order of ["forward", "reversed"]) {
    const entries =
      order === "forward"
        ? SYNTHETIC_ENTRIES
        : [...SYNTHETIC_ENTRIES].reverse();

    for (const writer of WRITER_LOCALES) {
      const indexPath = join(
        root,
        `index-${order}-${writer.tag.toLowerCase()}.json`,
      );
      const writeOutcome = runInLocaleSubprocess({
        action: "write",
        indexPath,
        entries,
        queries: [],
        requestedLocale: writer.env,
        requestedTag: writer.tag,
      });
      observedLocales.push({
        phase: `write:${order}`,
        ...writeOutcome.localeInfo,
      });
      assert.deepEqual(
        writeOutcome.storedIds,
        EXPECTED_STORED_IDS,
        `stored ID order for ${order} writer ${writer.env}`,
      );

      for (const reader of READER_LOCALES) {
        const readOutcome = runInLocaleSubprocess({
          action: "query",
          indexPath,
          entries: [],
          queries: QUERIES,
          requestedLocale: reader.env,
          requestedTag: reader.tag,
        });
        observedLocales.push({
          phase: `read:${order}:${writer.tag}`,
          ...readOutcome.localeInfo,
        });
        const label = `order=${order} writer=${writer.env} reader=${reader.env} (resolved=${readOutcome.localeInfo.resolvedCollatorLocale}, supported=${readOutcome.localeInfo.runtimeSupported})`;

        assert.deepEqual(
          readOutcome.storedIds,
          EXPECTED_STORED_IDS,
          `${label}: stored IDs`,
        );

        for (const [queryName, expected] of Object.entries(EXPECTED_RESULTS)) {
          const actual = readOutcome.results[queryName];
          assert.ok(actual, `${label}: missing query ${queryName}`);
          assert.deepEqual(
            actual.first,
            expected.pages[0],
            `${label} ${queryName}: first page`,
          );
          assert.deepEqual(
            actual.pages,
            expected.pages,
            `${label} ${queryName}: all pages`,
          );
          if (expected.explainOrdered !== undefined) {
            assert.deepEqual(
              actual.explain?.ordered,
              expected.explainOrdered,
              `${label} ${queryName}: explain ordered`,
            );
            assert.equal(
              actual.explain?.decidedBy,
              expected.explainDecidedBy,
              `${label} ${queryName}: explain decidedBy`,
            );
          }
        }
      }
    }
  }

  // Distinguish requested locale tags from locales actually supported by Intl.
  const cRecords = observedLocales.filter((item) => item.requestedTag === "C");
  assert.ok(cRecords.length > 0);
  for (const record of cRecords) {
    assert.equal(record.canonicalTag, null);
    assert.equal(record.runtimeSupported, false);
    assert.equal(record.resolvedMatchesRequested, false);
  }

  const trRecords = observedLocales.filter(
    (item) => item.requestedTag === "tr-TR",
  );
  assert.ok(trRecords.length > 0);
  for (const record of trRecords) {
    assert.deepEqual(
      record.supportedTags,
      Intl.Collator.supportedLocalesOf(["tr-TR"]),
    );
    assert.equal(
      record.runtimeSupported,
      Intl.Collator.supportedLocalesOf(["tr-TR"]).length > 0,
    );
  }

  // Verify parent environment remained untouched.
  assert.deepEqual({ ...process.env }, parentEnvSnapshot);
});
