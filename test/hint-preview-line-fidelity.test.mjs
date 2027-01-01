import test from "node:test";
import assert from "node:assert/strict";
import {
  applyProjectHint,
  planProjectHint,
  projectHint,
} from "../packages/server/src/search-guidance.ts";

function makeMemoryStore(initial) {
  let value = initial;
  const writes = [];
  let reads = 0;

  return {
    get value() {
      return value;
    },
    set value(next) {
      value = next;
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    async read() {
      reads += 1;
      return value;
    },
    async write(text) {
      writes.push(text);
      value = text;
    },
  };
}

test("planProjectHint detects a hint on the first line after a leading BOM", () => {
  const presentCases = [
    `\uFEFF${projectHint}`,
    `\uFEFF  ${projectHint}  \n`,
    `\uFEFF${projectHint}\r`,
    `\uFEFF${projectHint}\r\n# more`,
  ];

  for (const current of presentCases) {
    assert.deepEqual(planProjectHint(current), { status: "present" });
  }
});

test("planProjectHint preserves a leading BOM when appending", () => {
  const cases = [
    {
      input: "\uFEFF# Rules\nUse strict mode.\n",
      expected: `\uFEFF# Rules\nUse strict mode.\n${projectHint}\n`,
    },
    {
      input: "\uFEFF# Rules\r\nUse strict mode.\r\n",
      expected: `\uFEFF# Rules\r\nUse strict mode.\r\n${projectHint}\r\n`,
    },
    {
      input: "\uFEFF# Rules\rUse strict mode.\r",
      expected: `\uFEFF# Rules\rUse strict mode.\r${projectHint}\r`,
    },
    {
      input: "\uFEFF# Rules",
      expected: `\uFEFF# Rules\n${projectHint}\n`,
    },
  ];

  for (const { input, expected } of cases) {
    const plan = planProjectHint(input);
    assert.equal(plan.status, "offer");
    assert.equal(plan.line, projectHint);
    assert.ok(plan.result.startsWith(input));
    assert.equal(plan.result, expected);
    assert.deepEqual(planProjectHint(plan.result), { status: "present" });
  }
});

test("planProjectHint recognizes CR-only files for detection and appending", () => {
  assert.deepEqual(planProjectHint(`# Rules\r${projectHint}\r`), {
    status: "present",
  });
  assert.deepEqual(planProjectHint(`# Rules\r  ${projectHint}  `), {
    status: "present",
  });

  const withTrailingCr = "# Rules\rKeep CR.\r";
  const plan1 = planProjectHint(withTrailingCr);
  assert.equal(plan1.status, "offer");
  assert.ok(plan1.result.startsWith(withTrailingCr));
  assert.equal(plan1.result, `${withTrailingCr}${projectHint}\r`);
  assert.deepEqual(planProjectHint(plan1.result), { status: "present" });

  const withoutTrailingCr = "# Rules\rKeep CR.";
  const plan2 = planProjectHint(withoutTrailingCr);
  assert.equal(plan2.status, "offer");
  assert.ok(plan2.result.startsWith(withoutTrailingCr));
  assert.equal(plan2.result, `${withoutTrailingCr}\r${projectHint}\r`);
  assert.deepEqual(planProjectHint(plan2.result), { status: "present" });
});

test("planProjectHint uses the surrounding line ending for mixed text and preserves bytes", () => {
  const cases = [
    {
      name: "CRLF earlier, LF last, trailing LF",
      input: "# Title\r\nSection\n",
      newline: "\n",
      hasEnd: true,
    },
    {
      name: "CRLF earlier, LF last, no final newline",
      input: "# Title\r\nSection\nTail",
      newline: "\n",
      hasEnd: false,
    },
    {
      name: "LF earlier, CRLF last, trailing CRLF",
      input: "# Title\nSection\r\n",
      newline: "\r\n",
      hasEnd: true,
    },
    {
      name: "LF earlier, CRLF last, no final newline",
      input: "# Title\nSection\r\nTail",
      newline: "\r\n",
      hasEnd: false,
    },
    {
      name: "CRLF earlier, CR last, trailing CR",
      input: "# Title\r\nSection\r",
      newline: "\r",
      hasEnd: true,
    },
    {
      name: "CRLF earlier, CR last, no final newline",
      input: "# Title\r\nSection\rTail",
      newline: "\r",
      hasEnd: false,
    },
    {
      name: "CR earlier, LF last, trailing LF",
      input: "# Title\rSection\n",
      newline: "\n",
      hasEnd: true,
    },
    {
      name: "CR earlier, CRLF last, no final newline",
      input: "# Title\rSection\r\nTail",
      newline: "\r\n",
      hasEnd: false,
    },
    {
      name: "LF earlier, CR last, trailing CR",
      input: "# Title\nSection\r",
      newline: "\r",
      hasEnd: true,
    },
  ];

  for (const { name, input, newline, hasEnd } of cases) {
    const plan = planProjectHint(input);
    assert.equal(plan.status, "offer", name);
    assert.ok(plan.result.startsWith(input), name);
    const expected = hasEnd
      ? `${input}${projectHint}${newline}`
      : `${input}${newline}${projectHint}${newline}`;
    assert.equal(plan.result, expected, name);
    assert.deepEqual(planProjectHint(plan.result), { status: "present" }, name);
  }
});

test("preview, explicit acceptance and second preview with in-memory callbacks", async () => {
  const initialDocs = [
    "# Project\nNo final newline",
    "# Project\r\nCRLF earlier\nMixed no final newline",
    "\uFEFF# Project\rCR-only no final newline",
    null,
    "",
  ];

  for (const initial of initialDocs) {
    const store = makeMemoryStore(initial);
    const current = await store.read();
    const preview = planProjectHint(current);
    assert.equal(preview.status, "offer");
    assert.equal(store.writes.length, 0);

    const outcome = await applyProjectHint({
      answer: "yes",
      plan: preview,
      current,
      read: () => store.read(),
      write: (text) => store.write(text),
    });

    assert.equal(outcome, "written");
    assert.equal(store.writes.length, 1);
    assert.equal(store.value, preview.result);
    if (initial !== null) {
      assert.ok(store.value.startsWith(initial));
    }

    const secondCurrent = await store.read();
    const secondPreview = planProjectHint(secondCurrent);
    assert.deepEqual(secondPreview, { status: "present" });
    assert.equal(store.writes.length, 1);
  }
});

test("already present hint produces no write", async () => {
  const initial = `\uFEFF# Rules\r${projectHint}\r`;
  const store = makeMemoryStore(initial);
  const current = await store.read();
  const plan = planProjectHint(current);
  assert.deepEqual(plan, { status: "present" });

  const outcome = await applyProjectHint({
    answer: "yes",
    plan,
    current,
    read: () => store.read(),
    write: (text) => store.write(text),
  });

  assert.equal(outcome, "not-written");
  assert.equal(store.reads, 1);
  assert.equal(store.writes.length, 0);
  assert.equal(store.value, initial);
});

test("decline leaves the in-memory document unchanged without reading or writing", async () => {
  const initial = "# Rules\r\nKeep me.\n";
  const store = makeMemoryStore(initial);
  const current = await store.read();
  const plan = planProjectHint(current);
  assert.equal(plan.status, "offer");

  for (const answer of ["no", "YES", "y", "", null, undefined, true]) {
    const readsBefore = store.reads;
    const outcome = await applyProjectHint({
      answer,
      plan,
      current,
      read: () => store.read(),
      write: (text) => store.write(text),
    });
    assert.equal(outcome, "not-written");
    assert.equal(store.reads, readsBefore);
    assert.equal(store.writes.length, 0);
    assert.equal(store.value, initial);
  }
});

test("changed document between preview and acceptance refuses to write", async () => {
  const initial = "# Rules\r\nOriginal\r";
  const modified = "# Rules\r\nEdited concurrently\r";
  const store = makeMemoryStore(initial);
  const current = await store.read();
  const plan = planProjectHint(current);
  assert.equal(plan.status, "offer");

  store.value = modified;

  const outcome = await applyProjectHint({
    answer: "yes",
    plan,
    current,
    read: () => store.read(),
    write: (text) => store.write(text),
  });

  assert.equal(outcome, "changed");
  assert.equal(store.writes.length, 0);
  assert.equal(store.value, modified);
});
