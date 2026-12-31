import test from "node:test";
import assert from "node:assert/strict";
import { projectHint } from "../packages/server/src/search-guidance.ts";
import {
  decideProjectHintReview,
  startProjectHintReview,
} from "../packages/server/src/search-hint-review-flow.ts";

function createMemoryStore(initial) {
  let value = initial;
  let reads = 0;
  let writes = 0;
  const written = [];
  let failNextRead = null;
  let failNextWrite = null;

  return {
    store: {
      async read() {
        reads += 1;
        if (failNextRead !== null) {
          const err = failNextRead;
          failNextRead = null;
          throw err;
        }
        return value;
      },
      async write(text) {
        writes += 1;
        if (failNextWrite !== null) {
          const err = failNextWrite;
          failNextWrite = null;
          throw err;
        }
        value = text;
        written.push(text);
      },
    },
    getValue: () => value,
    setValue: (next) => {
      value = next;
    },
    getReads: () => reads,
    getWrites: () => writes,
    getWritten: () => [...written],
    failReadOnce: (err) => {
      failNextRead = err;
    },
    failWriteOnce: (err) => {
      failNextWrite = err;
    },
  };
}

test("startProjectHintReview shows exact proposed line and preview and detects present hint", async () => {
  const missing = createMemoryStore("# Project rules\nKeep edits small.\n");
  const offer = await startProjectHintReview(missing.store);

  assert.equal(offer.status, "offer");
  assert.equal(offer.line, projectHint);
  assert.equal(offer.current, "# Project rules\nKeep edits small.\n");
  assert.equal(
    offer.preview,
    `# Project rules\nKeep edits small.\n${projectHint}\n`,
  );
  assert.equal(missing.getWrites(), 0);

  const present = createMemoryStore(`# Rules\r\n  ${projectHint}  \r\n`);
  const presentState = await startProjectHintReview(present.store);
  assert.deepEqual(presentState, {
    status: "present",
    current: `# Rules\r\n  ${projectHint}  \r\n`,
  });
  assert.equal(present.getWrites(), 0);
});

test("startProjectHintReview offers initial content when store returns null", async () => {
  const mem = createMemoryStore(null);
  const offer = await startProjectHintReview(mem.store);

  assert.equal(offer.status, "offer");
  assert.equal(offer.line, projectHint);
  assert.equal(offer.current, null);
  assert.equal(offer.preview, `${projectHint}\n`);

  const result = await decideProjectHintReview({
    store: mem.store,
    offer,
    answer: "yes",
  });
  assert.deepEqual(result, {
    status: "written",
    line: projectHint,
    result: `${projectHint}\n`,
  });
  assert.equal(mem.getValue(), `${projectHint}\n`);
  assert.deepEqual(mem.getWritten(), [`${projectHint}\n`]);
});

test("intervening edit returns a fresh preview and requires a new decision before writing", async () => {
  const initial = "# Project rules\r\nRule A.\r\n";
  const edited = "# Project rules\r\nRule A.\r\nRule B.\r\n";
  const mem = createMemoryStore(initial);

  const firstOffer = await startProjectHintReview(mem.store);
  assert.equal(firstOffer.status, "offer");

  mem.setValue(edited);

  const changed = await decideProjectHintReview({
    store: mem.store,
    offer: firstOffer,
    answer: "yes",
  });
  assert.equal(changed.status, "changed");
  assert.equal(mem.getWrites(), 0);
  assert.equal(mem.getValue(), edited);
  assert.equal(changed.offer.line, projectHint);
  assert.equal(changed.offer.current, edited);
  assert.equal(changed.offer.preview, `${edited}${projectHint}\r\n`);

  const secondResult = await decideProjectHintReview({
    store: mem.store,
    offer: changed.offer,
    answer: "yes",
  });
  assert.deepEqual(secondResult, {
    status: "written",
    line: projectHint,
    result: `${edited}${projectHint}\r\n`,
  });
  assert.equal(mem.getWrites(), 1);
  assert.equal(mem.getValue(), `${edited}${projectHint}\r\n`);
});

test("second reviewer adding the same line surfaces present without a duplicate write", async () => {
  const initial = "# Team rules\r\nUse strict mode.\r\n";
  const mem = createMemoryStore(initial);

  const reviewer1Offer = await startProjectHintReview(mem.store);
  const reviewer2Offer = await startProjectHintReview(mem.store);
  assert.equal(reviewer1Offer.status, "offer");
  assert.equal(reviewer2Offer.status, "offer");

  const reviewer2Result = await decideProjectHintReview({
    store: mem.store,
    offer: reviewer2Offer,
    answer: "yes",
  });
  assert.equal(reviewer2Result.status, "written");
  assert.equal(mem.getWrites(), 1);
  const expectedText = `${initial}${projectHint}\r\n`;
  assert.equal(mem.getValue(), expectedText);

  const reviewer1Result = await decideProjectHintReview({
    store: mem.store,
    offer: reviewer1Offer,
    answer: "yes",
  });
  assert.deepEqual(reviewer1Result, {
    status: "present",
    current: expectedText,
  });
  assert.equal(mem.getWrites(), 1);
  assert.equal(mem.getValue(), expectedText);
});

test("dismissal refuses all non-yes answers without reading or writing and allows CRLF retry", async () => {
  const crlf = "# Rules\r\nKeep CRLF.";
  const mem = createMemoryStore(crlf);

  const offer = await startProjectHintReview(mem.store);
  assert.equal(offer.status, "offer");
  assert.equal(offer.preview, `${crlf}\r\n${projectHint}\r\n`);
  const readsAfterStart = mem.getReads();

  const nonYesAnswers = [
    "no",
    "YES",
    "Yes",
    "y",
    "yes ",
    true,
    null,
    undefined,
    "",
  ];
  for (const answer of nonYesAnswers) {
    const declined = await decideProjectHintReview({
      store: mem.store,
      offer,
      answer,
    });
    assert.deepEqual(declined, {
      status: "declined",
      line: projectHint,
      current: crlf,
    });
  }

  assert.equal(mem.getReads(), readsAfterStart);
  assert.equal(mem.getWrites(), 0);
  assert.equal(mem.getValue(), crlf);

  const retryOffer = await startProjectHintReview(mem.store);
  assert.equal(retryOffer.status, "offer");
  const retryResult = await decideProjectHintReview({
    store: mem.store,
    offer: retryOffer,
    answer: "yes",
  });
  assert.deepEqual(retryResult, {
    status: "written",
    line: projectHint,
    result: `${crlf}\r\n${projectHint}\r\n`,
  });
  assert.equal(mem.getWrites(), 1);
  assert.equal(mem.getValue(), `${crlf}\r\n${projectHint}\r\n`);
});

test("failed reads and writes never report success and leave text unchanged until retry", async () => {
  const crlf = "# Rules\r\nCheck errors.\r\n";
  const mem = createMemoryStore(crlf);

  const previewReadErr = new Error("preview read boom");
  mem.failReadOnce(previewReadErr);
  const failedPreview = await startProjectHintReview(mem.store);
  assert.deepEqual(failedPreview, {
    status: "read-failed",
    stage: "preview",
    error: previewReadErr,
  });
  assert.equal(mem.getWrites(), 0);
  assert.equal(mem.getValue(), crlf);

  const offer = await startProjectHintReview(mem.store);
  assert.equal(offer.status, "offer");

  const recheckReadErr = new Error("recheck read boom");
  mem.failReadOnce(recheckReadErr);
  const failedRecheck = await decideProjectHintReview({
    store: mem.store,
    offer,
    answer: "yes",
  });
  assert.deepEqual(failedRecheck, {
    status: "read-failed",
    stage: "recheck",
    error: recheckReadErr,
    offer,
  });
  assert.equal(mem.getWrites(), 0);
  assert.equal(mem.getValue(), crlf);

  const writeErr = new Error("write boom");
  mem.failWriteOnce(writeErr);
  const failedWrite = await decideProjectHintReview({
    store: mem.store,
    offer,
    answer: "yes",
  });
  assert.deepEqual(failedWrite, {
    status: "write-failed",
    error: writeErr,
    offer,
  });
  assert.equal(mem.getValue(), crlf);
  assert.deepEqual(mem.getWritten(), []);

  const retryResult = await decideProjectHintReview({
    store: mem.store,
    offer,
    answer: "yes",
  });
  assert.deepEqual(retryResult, {
    status: "written",
    line: projectHint,
    result: `${crlf}${projectHint}\r\n`,
  });
  assert.equal(mem.getValue(), `${crlf}${projectHint}\r\n`);
  assert.deepEqual(mem.getWritten(), [`${crlf}${projectHint}\r\n`]);
});
