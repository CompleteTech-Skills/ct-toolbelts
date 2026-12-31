import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  assertSearchEquivalence,
  computeDescriptionStats,
  createMatchedCorpora,
  DEFAULT_ENTRY_COUNT,
  DEFAULT_QUERIES,
  formatLongDescriptionProfileMarkdown,
  MAX_DESCRIPTION_LENGTH,
  parseCliArgs,
  runLongDescriptionProfile,
} from "../experiments/index-long-description-profile.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const execFileAsync = promisify(execFile);
const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../experiments/index-long-description-profile.ts",
);

async function withTempDir(fn) {
  const base = await realpath(os.tmpdir());
  const dir = await realpath(
    await mkdtemp(path.join(base, "ct-index-long-desc-test-")),
  );
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function flattenEntries(corpus) {
  return corpus.scopes
    .flatMap((scope) =>
      scope.entries.map((entry) => ({ scope: scope.scope, entry })),
    )
    .sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1));
}

test("createMatchedCorpora keeps IDs, scopes, tasks, and metadata identical with valid short and long multibyte descriptions", () => {
  assert.equal(DEFAULT_ENTRY_COUNT, 10_000);
  const corpora = createMatchedCorpora(14);
  assert.equal(corpora.entryCount, 14);
  assert.equal(corpora.short.variant, "short");
  assert.equal(corpora.long.variant, "long");

  const shortRows = flattenEntries(corpora.short);
  const longRows = flattenEntries(corpora.long);
  assert.equal(shortRows.length, 14);
  assert.equal(longRows.length, 14);

  for (let i = 0; i < shortRows.length; i += 1) {
    const s = shortRows[i];
    const l = longRows[i];
    assert.equal(s.scope, l.scope);

    // Every entry must satisfy checkIndexEntry validation.
    checkIndexEntry(s.entry);
    checkIndexEntry(l.entry);

    const { description: sDesc, ...sRest } = s.entry;
    const { description: lDesc, ...lRest } = l.entry;
    assert.deepEqual(sRest, lRest);

    assert.ok(typeof sDesc === "string" && sDesc.length > 0);
    assert.ok(typeof lDesc === "string" && lDesc.length > sDesc.length);
    assert.ok(lDesc.length <= MAX_DESCRIPTION_LENGTH);

    // Both corpora must include multibyte UTF-8 text.
    assert.ok(Buffer.byteLength(sDesc, "utf8") > sDesc.length);
    assert.ok(Buffer.byteLength(lDesc, "utf8") > lDesc.length);
  }

  const shortStats = computeDescriptionStats(shortRows.map((r) => r.entry));
  const longStats = computeDescriptionStats(longRows.map((r) => r.entry));
  assert.ok(longStats.totalChars > shortStats.totalChars);
  assert.ok(longStats.totalUtf8Bytes > shortStats.totalUtf8Bytes);
  assert.ok(longStats.totalUtf8Bytes > longStats.totalChars);
});

test("runLongDescriptionProfile measures persisted bytes, entry counts, and injected-clock durations separately", async () => {
  await withTempDir(async (tempRoot) => {
    const corpora = createMatchedCorpora(12, DEFAULT_QUERIES);
    const ticks = [];
    let current = 0;
    const step = 5;
    const clock = () => {
      const value = current;
      ticks.push(value);
      current += step;
      return value;
    };

    const result = await runLongDescriptionProfile(corpora, {
      tempRoot,
      clock,
      iterations: 2,
    });

    assert.equal(result.entryCount, 12);
    assert.equal(result.iterations, 2);
    assert.equal(result.equivalence.verified, true);
    assert.equal(result.equivalence.queriesChecked, DEFAULT_QUERIES.length);

    assert.equal(result.short.entryCount, 12);
    assert.equal(result.long.entryCount, 12);
    assert.equal(
      result.short.shareableCount + result.short.privateCount,
      result.short.entryCount,
    );
    assert.equal(
      result.long.shareableCount + result.long.privateCount,
      result.long.entryCount,
    );
    assert.ok(result.long.persistedBytes > result.short.persistedBytes);

    // Each query ran twice, taking 5ms per iteration from the injected clock.
    assert.equal(result.short.queries.length, DEFAULT_QUERIES.length);
    assert.equal(result.long.queries.length, DEFAULT_QUERIES.length);
    for (let i = 0; i < DEFAULT_QUERIES.length; i += 1) {
      assert.equal(result.short.queries[i].durationMs, 10);
      assert.equal(result.long.queries[i].durationMs, 10);
      assert.equal(result.short.queries[i].total, result.long.queries[i].total);
      assert.equal(
        result.short.queries[i].hiddenTotal,
        result.long.queries[i].hiddenTotal,
      );
    }
    assert.equal(result.short.totalSearchMs, DEFAULT_QUERIES.length * 10);
    assert.equal(result.long.totalSearchMs, DEFAULT_QUERIES.length * 10);
    assert.equal(result.short.meanSearchMs, 5);
    assert.equal(result.long.meanSearchMs, 5);

    // Temp directory created for the run must be cleaned up.
    assert.deepEqual(await readdir(tempRoot), []);

    const markdown = formatLongDescriptionProfileMarkdown(result);
    assert.match(markdown, /# Local index long-description profile/);
    assert.match(markdown, /\| short \| 12 \|/);
    assert.match(markdown, /\| long \| 12 \|/);
    assert.match(markdown, /no timing thresholds/i);
  });
});

test("assertSearchEquivalence rejects mismatched counts, IDs, matches, offsets, and hidden entries", () => {
  const queries = [{ text: "audit", limit: 5 }];
  const base = {
    hits: [
      {
        id: "skill:a:1",
        line: "Skill A",
        matched: [{ field: "description", word: "audit" }],
      },
    ],
    total: 2,
    nextOffset: 1,
    hidden: {
      total: 1,
      best: [{ id: "tool:b:1", line: "Tool B", hiddenBy: ["kind"] }],
    },
  };

  assert.deepEqual(assertSearchEquivalence([base], [base], queries), {
    verified: true,
    queriesChecked: 1,
  });

  assert.throws(
    () => assertSearchEquivalence([base], [{ ...base, total: 3 }], queries),
    /total 2 !== 3/,
  );
  assert.throws(
    () =>
      assertSearchEquivalence([base], [{ ...base, nextOffset: 2 }], queries),
    /nextOffset 1 !== 2/,
  );
  assert.throws(
    () =>
      assertSearchEquivalence(
        [base],
        [{ ...base, hits: [{ ...base.hits[0], id: "skill:a:2" }] }],
        queries,
      ),
    /hit\[0\]\.id/,
  );
  assert.throws(
    () =>
      assertSearchEquivalence(
        [base],
        [
          {
            ...base,
            hits: [
              {
                ...base.hits[0],
                matched: [{ field: "name", word: "audit" }],
              },
            ],
          },
        ],
        queries,
      ),
    /matched differs/,
  );
  assert.throws(
    () =>
      assertSearchEquivalence(
        [base],
        [{ ...base, hidden: { ...base.hidden, total: 2 } }],
        queries,
      ),
    /hidden\.total/,
  );
  assert.throws(
    () =>
      assertSearchEquivalence(
        [base],
        [
          {
            ...base,
            hidden: {
              total: 1,
              best: [{ id: "tool:b:9", line: "Tool B", hiddenBy: ["kind"] }],
            },
          },
        ],
        queries,
      ),
    /hidden\.best\[0\]\.id/,
  );
});

test("cleans up isolated temporary files when equivalence fails or the clock throws", async () => {
  await withTempDir(async (tempRoot) => {
    // Force an equivalence failure by adding a matching query token to one short description.
    const corpora = createMatchedCorpora(6, [
      { text: "uniquemismatch", limit: 5 },
    ]);
    corpora.short.scopes[0].entries[0].description += " uniquemismatch";

    await assert.rejects(
      () => runLongDescriptionProfile(corpora, { tempRoot }),
      /Search equivalence failed/,
    );
    assert.deepEqual(await readdir(tempRoot), []);

    // Force a clock failure mid-run.
    let calls = 0;
    const cleanCorpora = createMatchedCorpora(6, [{ text: "audit", limit: 5 }]);
    await assert.rejects(
      () =>
        runLongDescriptionProfile(cleanCorpora, {
          tempRoot,
          clock: () => {
            calls += 1;
            if (calls === 2) throw new Error("clock exploded");
            return calls;
          },
        }),
      /clock exploded/,
    );
    assert.deepEqual(await readdir(tempRoot), []);
  });
});

test("refuses invalid arguments and keeps large CLI runs explicit", async () => {
  assert.throws(() => createMatchedCorpora(0), TypeError);
  assert.throws(() => createMatchedCorpora(-5), TypeError);
  assert.throws(() => createMatchedCorpora(1.5), TypeError);
  assert.throws(() => createMatchedCorpora(4, []), TypeError);

  const small = createMatchedCorpora(4);
  await assert.rejects(
    () => runLongDescriptionProfile(small, { iterations: 0 }),
    TypeError,
  );
  await assert.rejects(
    () => runLongDescriptionProfile(small, { clock: "nope" }),
    TypeError,
  );

  assert.deepEqual(parseCliArgs(["--run-10000"]), {
    entryCount: 10_000,
    json: false,
    help: false,
  });
  assert.deepEqual(parseCliArgs(["--entries", "8", "--json"]), {
    entryCount: 8,
    json: true,
    help: false,
  });
  assert.throws(() => parseCliArgs(["--entries", "0"]), TypeError);
  assert.throws(() => parseCliArgs(["--bogus"]), TypeError);

  // Without explicit flag, CLI prints usage and exits non-zero without running.
  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        "--experimental-strip-types",
        scriptPath,
      ]),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /--run-10000/);
      return true;
    },
  );

  // Explicit small run works end-to-end.
  const { stdout } = await execFileAsync(process.execPath, [
    "--experimental-strip-types",
    scriptPath,
    "--entries",
    "6",
  ]);
  assert.match(stdout, /Requested entries: 6/);
  assert.match(stdout, /Result equivalence verified: yes/);
});
