import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PICKER_DESTINATIONS,
  checkPickerOutcomes,
  createDeferred,
  createFakePickerOpener,
  openPickerWithOutcome,
} from "../packages/adapters/src/adapter-picker-outcomes.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function makeAdapter(openPicker) {
  return {
    agent: "claude-code",
    openPicker,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
}

test("consecutive distinct destinations record opened outcomes in order", async () => {
  const opener = createFakePickerOpener([
    { result: "opened" },
    { result: "opened" },
  ]);
  const adapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });
  const destinations = [
    "http://127.0.0.1:4101/session-a",
    "http://127.0.0.1:4102/session-b",
  ];

  const report = await checkPickerOutcomes(adapter, {
    destinations,
    expected: ["opened", "opened"],
    inspectCalls: () => opener.calls,
  });

  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.attempts, [
    { index: 0, url: destinations[0], outcome: "opened" },
    { index: 1, url: destinations[1], outcome: "opened" },
  ]);
  assert.deepEqual(report.calls, [
    { index: 0, url: destinations[0], outcome: "opened", settledOrder: 1 },
    { index: 1, url: destinations[1], outcome: "opened", settledOrder: 2 },
  ]);
});

test("rejected open is followed by recovery on the next destination", async () => {
  const opener = createFakePickerOpener([
    { rejectWith: new Error("synthetic launcher failure") },
    { result: "opened" },
  ]);
  const adapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });
  const destinations = [
    "http://127.0.0.1:4201/first",
    "http://127.0.0.1:4202/second",
  ];

  const report = await checkPickerOutcomes(adapter, {
    destinations,
    expected: ["rejected", "opened"],
    inspectCalls: () => opener.calls,
  });

  assert.deepEqual(report.problems, []);
  assert.equal(report.attempts.length, 2);
  assert.deepEqual(report.attempts[0], {
    index: 0,
    url: destinations[0],
    outcome: "rejected",
    error: "synthetic launcher failure",
  });
  assert.deepEqual(report.attempts[1], {
    index: 1,
    url: destinations[1],
    outcome: "opened",
  });
  assert.equal(report.calls[0].outcome, "rejected");
  assert.equal(report.calls[0].error, "synthetic launcher failure");
  assert.equal(report.calls[1].outcome, "opened");
});

test("link-only adapter preserves link-shown distinction from opened", async () => {
  const opener = createFakePickerOpener([
    { result: "link-shown" },
    { result: "link-shown" },
  ]);
  const adapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });

  const ok = await checkPickerOutcomes(adapter, {
    destinations: DEFAULT_PICKER_DESTINATIONS,
    expected: ["link-shown", "link-shown"],
    inspectCalls: () => opener.calls,
  });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(
    ok.attempts.map((a) => a.outcome),
    ["link-shown", "link-shown"],
  );

  const mismatchOpener = createFakePickerOpener([{ result: "link-shown" }]);
  const mismatchAdapter = makeAdapter({
    supported: true,
    use: (url) => mismatchOpener.open(url),
  });
  const mismatch = await checkPickerOutcomes(mismatchAdapter, {
    destinations: ["http://127.0.0.1:4301/only-link"],
    expected: ["opened"],
    inspectCalls: () => mismatchOpener.calls,
  });
  assert.ok(
    mismatch.problems.some((p) =>
      p.includes("expected opened but got link-shown"),
    ),
  );
});

test("openPickerWithOutcome distinguishes opened, link-shown, and unsupported", async () => {
  const opener = createFakePickerOpener([
    { result: "opened" },
    { result: "link-shown" },
  ]);
  const supportedAdapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });

  assert.deepEqual(
    await openPickerWithOutcome(supportedAdapter, "http://127.0.0.1:4401/open"),
    { status: "opened", url: "http://127.0.0.1:4401/open" },
  );
  assert.deepEqual(
    await openPickerWithOutcome(supportedAdapter, "http://127.0.0.1:4402/link"),
    { status: "link-shown", url: "http://127.0.0.1:4402/link" },
  );

  const unsupportedAdapter = makeAdapter({
    supported: false,
    reason: "no browser opener in this environment",
  });
  assert.deepEqual(
    await openPickerWithOutcome(
      unsupportedAdapter,
      "http://127.0.0.1:4403/none",
    ),
    { status: "unsupported", reason: "no browser opener in this environment" },
  );
  assert.equal(opener.calls.length, 2);
});

test("unsupported adapter preserves reason and records no calls", async () => {
  const opener = createFakePickerOpener([]);
  const adapter = makeAdapter({
    supported: false,
    reason: "picker cannot be opened in headless mode",
  });

  const report = await checkPickerOutcomes(adapter, {
    expected: "unsupported",
    inspectCalls: () => opener.calls,
  });

  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.attempts, [
    {
      status: "unsupported",
      reason: "picker cannot be opened in headless mode",
    },
  ]);
  assert.deepEqual(report.calls, []);
});

test("empty unsupported reason and unexpected calls are reported", async () => {
  const emptyReasonAdapter = makeAdapter({ supported: false, reason: "   " });
  const emptyReport = await checkPickerOutcomes(emptyReasonAdapter, {
    expected: "unsupported",
    inspectCalls: () => [],
  });
  assert.ok(
    emptyReport.problems.some((p) => p.includes("empty unsupported reason")),
  );
  await assert.rejects(
    openPickerWithOutcome(emptyReasonAdapter, "http://127.0.0.1:4501/x"),
  );

  const leakyOpener = createFakePickerOpener([{ result: "opened" }]);
  await leakyOpener.open("http://127.0.0.1:4502/leaked");
  const leakyReport = await checkPickerOutcomes(makeAdapter(unsupported), {
    expected: "unsupported",
    inspectCalls: () => leakyOpener.calls,
  });
  assert.ok(leakyReport.problems.some((p) => p.includes("unexpected call")));
});

test("concurrent calls keep their own destinations when callbacks settle in reverse order", async () => {
  const first = createDeferred();
  const second = createDeferred();
  const opener = createFakePickerOpener([
    { promise: first.promise },
    { promise: second.promise },
  ]);
  const adapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });
  const destinations = [
    "http://127.0.0.1:4601/first",
    "http://127.0.0.1:4602/second",
  ];

  const checkPromise = checkPickerOutcomes(adapter, {
    destinations,
    expected: ["opened", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => opener.calls,
  });

  // Settle the second call before the first.
  second.resolve("link-shown");
  await Promise.resolve();
  first.resolve("opened");

  const report = await checkPromise;
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.attempts, [
    { index: 0, url: destinations[0], outcome: "opened" },
    { index: 1, url: destinations[1], outcome: "link-shown" },
  ]);

  const byIndex = [...report.calls].sort((a, b) => a.index - b.index);
  assert.equal(byIndex[0].url, destinations[0]);
  assert.equal(byIndex[0].outcome, "opened");
  assert.equal(byIndex[0].settledOrder, 2);
  assert.equal(byIndex[1].url, destinations[1]);
  assert.equal(byIndex[1].outcome, "link-shown");
  assert.equal(byIndex[1].settledOrder, 1);
});

test("swapped destination, invalid result, and forward settlement are caught", async () => {
  const swappedOpener = createFakePickerOpener([
    { result: "opened" },
    { result: "opened" },
  ]);
  const destinations = [
    "http://127.0.0.1:4701/alpha",
    "http://127.0.0.1:4702/beta",
  ];
  const swappedAdapter = makeAdapter({
    supported: true,
    use: (url) =>
      swappedOpener.open(
        url === destinations[0] ? destinations[1] : destinations[0],
      ),
  });
  const swappedReport = await checkPickerOutcomes(swappedAdapter, {
    destinations,
    inspectCalls: () => swappedOpener.calls,
  });
  assert.ok(
    swappedReport.problems.some((p) => p.includes("wrong destination")),
  );

  const invalidAdapter = makeAdapter({
    supported: true,
    use: async () => "maybe",
  });
  const invalidReport = await checkPickerOutcomes(invalidAdapter, {
    destinations: ["http://127.0.0.1:4703/bad"],
  });
  assert.ok(invalidReport.problems.some((p) => p.includes("invalid result")));

  const forwardOpener = createFakePickerOpener([
    { result: "opened" },
    { result: "link-shown" },
  ]);
  const forwardReport = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => forwardOpener.open(url) }),
    {
      destinations,
      expected: ["opened", "link-shown"],
      concurrent: true,
      verifyReverseSettlement: true,
      inspectCalls: () => forwardOpener.calls,
    },
  );
  assert.ok(
    forwardReport.problems.some((p) =>
      p.includes("did not settle in reverse order"),
    ),
  );
});

test("duplicate destinations and malformed openPicker are rejected", async () => {
  const opener = createFakePickerOpener([
    { result: "opened" },
    { result: "opened" },
  ]);
  const dupReport = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => opener.open(url) }),
    {
      destinations: [
        "http://127.0.0.1:4801/same",
        "http://127.0.0.1:4801/same",
      ],
      inspectCalls: () => opener.calls,
    },
  );
  assert.ok(dupReport.problems.some((p) => p.includes("duplicates")));

  const malformedReport = await checkPickerOutcomes(makeAdapter(undefined));
  assert.ok(
    malformedReport.problems.some((p) => p.includes("missing or malformed")),
  );
});

test("unexpected rejection without expected script fails the check", async () => {
  const opener = createFakePickerOpener([
    { rejectWith: new Error("boom") },
    { result: "opened" },
  ]);
  const report = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => opener.open(url) }),
    {
      destinations: ["http://127.0.0.1:4901/one", "http://127.0.0.1:4902/two"],
      inspectCalls: () => opener.calls,
    },
  );
  assert.ok(report.problems.some((p) => p.includes("threw an error")));
  assert.equal(report.attempts.length, 2);
  assert.equal(report.attempts[1].outcome, "opened");
});
