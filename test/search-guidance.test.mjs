import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyProjectHint,
  loadDescription,
  planProjectHint,
  projectHint,
  searchDescription,
  serverInstructions,
} from "../packages/server/src/search-guidance.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, "fixtures", "search-jobs.json");

test("guidance texts stay within length limits and follow wording rules", () => {
  assert.equal(typeof serverInstructions, "string");
  assert.ok(serverInstructions.length > 0 && serverInstructions.length <= 160);

  assert.equal(typeof searchDescription, "string");
  assert.ok(searchDescription.length > 0 && searchDescription.length <= 500);

  assert.equal(typeof loadDescription, "string");
  assert.ok(loadDescription.length > 0 && loadDescription.length <= 500);

  assert.equal(
    projectHint,
    "When you lack a tool or know-how for a job, search the ct-toolbelts MCP server first.",
  );

  // searchDescription covers when to search, when not to search, result ordering, and filters.
  assert.match(searchDescription, /tool is missing/i);
  assert.match(searchDescription, /house style/i);
  assert.match(searchDescription, /release notes/i);
  assert.match(searchDescription, /do not search.*everyday/i);
  assert.match(searchDescription, /belt first/i);
  assert.match(searchDescription, /single items/i);
  assert.match(searchDescription, /filter can hide/i);
  assert.match(searchDescription, /leave it out/i);
  assert.doesNotMatch(searchDescription, /one item or several/i);

  // loadDescription covers name from search and waiting for the user.
  assert.match(loadDescription, /name.*search/i);
  assert.match(loadDescription, /wait for the user/i);

  // No text claims approval, safety, or trust, or tells the agent to approve.
  for (const text of [
    serverInstructions,
    searchDescription,
    loadDescription,
    projectHint,
  ]) {
    assert.doesNotMatch(text, /\b(approv\w*|safe|safety|trust\w*)\b/i);
  }
});

test("planProjectHint detects present hint after trimming a line", () => {
  assert.deepEqual(planProjectHint(projectHint), { status: "present" });
  assert.deepEqual(planProjectHint(`# Rules\n  ${projectHint}  \n`), {
    status: "present",
  });
  assert.deepEqual(planProjectHint(`# Rules\r\n\t${projectHint}\t\r\n`), {
    status: "present",
  });
});

test("planProjectHint adds hint once and preserves existing bytes and LF style", () => {
  const withTrailingLf = "# Project rules\nUse strict mode.\n";
  const plan1 = planProjectHint(withTrailingLf);
  assert.equal(plan1.status, "offer");
  assert.equal(plan1.line, projectHint);
  assert.ok(plan1.result.startsWith(withTrailingLf));
  assert.equal(plan1.result, `${withTrailingLf}${projectHint}\n`);
  assert.deepEqual(planProjectHint(plan1.result), { status: "present" });

  const withoutTrailingLf = "# Project rules\nUse strict mode.";
  const plan2 = planProjectHint(withoutTrailingLf);
  assert.equal(plan2.status, "offer");
  assert.ok(plan2.result.startsWith(withoutTrailingLf));
  assert.equal(plan2.result, `${withoutTrailingLf}\n${projectHint}\n`);
  assert.deepEqual(planProjectHint(plan2.result), { status: "present" });

  const fromNull = planProjectHint(null);
  assert.equal(fromNull.status, "offer");
  assert.equal(fromNull.line, projectHint);
  assert.equal(fromNull.result, `${projectHint}\n`);
  assert.deepEqual(planProjectHint(fromNull.result), { status: "present" });
});

test("planProjectHint preserves CRLF style and every existing byte", () => {
  const crlfWithEnd = "# Project rules\r\nKeep CRLF.\r\n";
  const plan1 = planProjectHint(crlfWithEnd);
  assert.equal(plan1.status, "offer");
  assert.ok(plan1.result.startsWith(crlfWithEnd));
  assert.equal(plan1.result, `${crlfWithEnd}${projectHint}\r\n`);
  assert.deepEqual(planProjectHint(plan1.result), { status: "present" });

  const crlfNoEnd = "# Project rules\r\nKeep CRLF.";
  const plan2 = planProjectHint(crlfNoEnd);
  assert.equal(plan2.status, "offer");
  assert.ok(plan2.result.startsWith(crlfNoEnd));
  assert.equal(plan2.result, `${crlfNoEnd}\r\n${projectHint}\r\n`);
  assert.deepEqual(planProjectHint(plan2.result), { status: "present" });
});

test("applyProjectHint writes only on exact yes when file is unchanged", async () => {
  const current = "# Project rules\n";
  const plan = planProjectHint(current);
  assert.equal(plan.status, "offer");

  const deniedAnswers = ["no", "YES", "Yes", "y", true, null, undefined, ""];
  for (const answer of deniedAnswers) {
    let readCount = 0;
    let writeCount = 0;
    const outcome = await applyProjectHint({
      answer,
      plan,
      current,
      async read() {
        readCount += 1;
        return current;
      },
      async write() {
        writeCount += 1;
      },
    });
    assert.equal(outcome, "not-written");
    assert.equal(readCount, 0);
    assert.equal(writeCount, 0);
  }

  let presentWrites = 0;
  const presentOutcome = await applyProjectHint({
    answer: "yes",
    plan: { status: "present" },
    current: `${projectHint}\n`,
    async read() {
      return `${projectHint}\n`;
    },
    async write() {
      presentWrites += 1;
    },
  });
  assert.equal(presentOutcome, "not-written");
  assert.equal(presentWrites, 0);

  const written = [];
  const okOutcome = await applyProjectHint({
    answer: "yes",
    plan,
    current,
    async read() {
      return current;
    },
    async write(text) {
      written.push(text);
    },
  });
  assert.equal(okOutcome, "written");
  assert.deepEqual(written, [plan.result]);
});

test("applyProjectHint leaves changed file untouched", async () => {
  const current = "# Project rules\n";
  const plan = planProjectHint(current);
  let writeCount = 0;

  const outcome = await applyProjectHint({
    answer: "yes",
    plan,
    current,
    async read() {
      return "# Modified concurrently\n";
    },
    async write() {
      writeCount += 1;
    },
  });
  assert.equal(outcome, "changed");
  assert.equal(writeCount, 0);
});

test("search-jobs fixture has at least 24 valid jobs with unique ids and 8 of each kind", async () => {
  const raw = await readFile(fixturesPath, "utf8");
  const jobs = JSON.parse(raw);

  assert.ok(Array.isArray(jobs));
  assert.ok(jobs.length >= 24);

  const ids = new Set();
  const counts = { none: 0, one: 0, several: 0 };

  for (const job of jobs) {
    assert.equal(typeof job, "object");
    assert.ok(job !== null);
    assert.equal(typeof job.id, "string");
    assert.ok(job.id.trim().length > 0);
    assert.ok(!ids.has(job.id), `Duplicate id: ${job.id}`);
    ids.add(job.id);

    assert.equal(typeof job.request, "string");
    assert.ok(job.request.trim().length > 0);

    assert.ok(
      job.needs === "none" || job.needs === "one" || job.needs === "several",
    );
    counts[job.needs] += 1;

    assert.equal(typeof job.why, "string");
    assert.ok(job.why.trim().length > 0);
  }

  assert.ok(counts.none >= 8);
  assert.ok(counts.one >= 8);
  assert.ok(counts.several >= 8);
});
