import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MIN_CONFIDENCE,
  pickItem,
} from "../packages/core/src/pick-item.ts";
import {
  presentPickResult,
  readPickAlternatives,
} from "../packages/core/src/pick-result-alternatives.ts";

const REASON_NO_MODEL = "No decision model is available.";
const REASON_EMPTY_ORDER = "No items are available to pick.";
const REASON_NO_OPTIONS = "No options fit the decision model request.";
const REASON_MODEL_FAILED = "Decision model request failed.";
const REASON_LOW_CONFIDENCE =
  "Decision model confidence was below the minimum.";
const REASON_SEVERAL_NOT_BELT =
  "Several items are needed and the best option is not a belt.";
const REASON_NONE = "Decision model judged that no listed option fits.";
const REASON_POOR_FIT =
  "Decision model judged that the best listed option does not fit.";
const REASON_ITEM = "Decision model suggested a listed option.";

const order = ["id-dup-a", "id-belt", "id-dup-b", "id-private"];

const options = [
  {
    id: "opt-dup-a",
    kind: "skill",
    name: "Deploy helper",
    description: "First deploy helper",
  },
  {
    id: "opt-belt",
    kind: "belt",
    name: "Release belt",
    description: "Multi-step release belt",
  },
  {
    id: "opt-dup-b",
    kind: "skill",
    name: "Deploy helper",
    description: "Second deploy helper",
  },
];

const ids = new Map([
  ["opt-dup-a", "id-dup-a"],
  ["opt-belt", "id-belt"],
  ["opt-dup-b", "id-dup-b"],
]);

const displayRows = [
  { id: "id-dup-a", line: "Deploy helper" },
  { id: "id-belt", line: "Release belt" },
  { id: "id-dup-b", line: "Deploy helper" },
  { id: "id-private", line: "Private entry" },
];

const limits = [
  {
    label: "default (0.6)",
    minConfidence: undefined,
    below: 0.59,
    exact: 0.6,
    above: 0.61,
    high: 0.9,
  },
  {
    label: "caller (0.75)",
    minConfidence: 0.75,
    below: 0.74,
    exact: 0.75,
    above: 0.76,
    high: 0.95,
  },
];

function ok(answers) {
  return {
    ok: true,
    answers,
    usage: { inputTokens: 12, estimatedCostUsd: null },
  };
}

function scriptedModel(responses) {
  const calls = [];
  const model = {
    id: "scripted-offline-model",
    async ask(request, signal) {
      calls.push({ request, signal });
      const next = responses[calls.length - 1];
      if (typeof next === "function") return next(request, signal);
      return next;
    },
  };
  return { model, calls };
}

function allowedPrepare(overrides = {}) {
  return async () => ({
    allowed: true,
    job: "Deploy a service safely",
    options,
    ids,
    ...overrides,
  });
}

function expectedOtherRows(selectedId) {
  return displayRows.filter((row) => row.id !== selectedId);
}

test("confidence cutoff matrix for amount=one across default and caller limits", async (t) => {
  for (const limit of limits) {
    for (const stage of ["amount", "best", "fits"]) {
      for (const band of ["below", "exact", "above"]) {
        const value = limit[band];
        await t.test(
          `${limit.label} vary ${stage}=${band} (${value})`,
          async () => {
            const amountConfidence = stage === "amount" ? value : limit.high;
            const bestConfidence = stage === "best" ? value : limit.high;
            const fitsConfidence = stage === "fits" ? value : limit.high;

            const { model, calls } = scriptedModel([
              ok([
                { type: "amount", value: "one", confidence: amountConfidence },
                {
                  type: "best",
                  option: "opt-dup-b",
                  confidence: bestConfidence,
                },
              ]),
              ok([
                {
                  type: "fits",
                  option: "opt-dup-b",
                  fits: true,
                  confidence: fitsConfidence,
                },
              ]),
            ]);

            const result = await pickItem({
              order,
              prepare: allowedPrepare(),
              model,
              ...(limit.minConfidence === undefined
                ? {}
                : { minConfidence: limit.minConfidence }),
            });
            const presented = presentPickResult(result, displayRows);

            const fitReached = stage === "fits" || band !== "below";
            assert.equal(calls.length, fitReached ? 2 : 1);
            assert.deepEqual(calls[0].request.questions, [
              { type: "amount" },
              { type: "best" },
            ]);
            if (fitReached) {
              assert.deepEqual(calls[1].request.questions, [
                { type: "fits", option: "opt-dup-b" },
              ]);
            }

            assert.deepEqual(result.order, order);

            if (band === "below") {
              assert.deepEqual(result, {
                pick: null,
                confidence: null,
                basis: "index",
                reason: REASON_LOW_CONFIDENCE,
                order,
              });
              assert.deepEqual(presented, {
                pick: null,
                confidence: null,
                basis: "index",
                reason: REASON_LOW_CONFIDENCE,
                alternatives: displayRows,
              });
            } else {
              const expectedConfidence = Math.min(
                amountConfidence,
                bestConfidence,
                fitsConfidence,
              );
              assert.deepEqual(result, {
                pick: { kind: "item", id: "id-dup-b" },
                confidence: expectedConfidence,
                basis: "model",
                reason: REASON_ITEM,
                order,
              });
              assert.deepEqual(presented, {
                pick: { kind: "item", id: "id-dup-b", line: "Deploy helper" },
                confidence: expectedConfidence,
                basis: "model",
                reason: REASON_ITEM,
                alternatives: expectedOtherRows("id-dup-b"),
              });
              assert.deepEqual(
                presented.alternatives.map((row) => row.id),
                ["id-dup-a", "id-belt", "id-private"],
              );
            }
          },
        );
      }
    }
  }
});

test("confidence cutoff matrix for amount=several with belt vs non-belt", async (t) => {
  for (const limit of limits) {
    for (const stage of ["amount", "best", "fits"]) {
      for (const band of ["below", "exact", "above"]) {
        const value = limit[band];
        await t.test(
          `${limit.label} belt vary ${stage}=${band} (${value})`,
          async () => {
            const amountConfidence = stage === "amount" ? value : limit.high;
            const bestConfidence = stage === "best" ? value : limit.high;
            const fitsConfidence = stage === "fits" ? value : limit.high;

            const { model, calls } = scriptedModel([
              ok([
                {
                  type: "amount",
                  value: "several",
                  confidence: amountConfidence,
                },
                {
                  type: "best",
                  option: "opt-belt",
                  confidence: bestConfidence,
                },
              ]),
              ok([
                {
                  type: "fits",
                  option: "opt-belt",
                  fits: true,
                  confidence: fitsConfidence,
                },
              ]),
            ]);

            const result = await pickItem({
              order,
              prepare: allowedPrepare(),
              model,
              ...(limit.minConfidence === undefined
                ? {}
                : { minConfidence: limit.minConfidence }),
            });
            const presented = presentPickResult(result, displayRows);

            const fitReached = stage === "fits" || band !== "below";
            assert.equal(calls.length, fitReached ? 2 : 1);
            assert.deepEqual(result.order, order);

            if (band === "below") {
              assert.equal(result.basis, "index");
              assert.equal(result.pick, null);
              assert.equal(result.confidence, null);
              assert.equal(result.reason, REASON_LOW_CONFIDENCE);
              assert.deepEqual(presented.alternatives, displayRows);
            } else {
              const expectedConfidence = Math.min(
                amountConfidence,
                bestConfidence,
                fitsConfidence,
              );
              assert.deepEqual(result.pick, { kind: "item", id: "id-belt" });
              assert.equal(result.confidence, expectedConfidence);
              assert.equal(result.basis, "model");
              assert.equal(result.reason, REASON_ITEM);
              assert.deepEqual(
                presented.alternatives,
                expectedOtherRows("id-belt"),
              );
            }
          },
        );
      }
    }

    await t.test(
      `${limit.label} several with non-belt skips fits and falls back`,
      async () => {
        const { model, calls } = scriptedModel([
          ok([
            { type: "amount", value: "several", confidence: limit.high },
            { type: "best", option: "opt-dup-a", confidence: limit.high },
          ]),
        ]);

        const result = await pickItem({
          order,
          prepare: allowedPrepare(),
          model,
          ...(limit.minConfidence === undefined
            ? {}
            : { minConfidence: limit.minConfidence }),
        });
        const presented = presentPickResult(result, displayRows);

        assert.equal(calls.length, 1);
        assert.deepEqual(result, {
          pick: null,
          confidence: null,
          basis: "index",
          reason: REASON_SEVERAL_NOT_BELT,
          order,
        });
        assert.deepEqual(presented.alternatives, displayRows);
      },
    );
  }
});

test("confidence cutoff matrix for amount=none skips fits and ignores low best confidence", async (t) => {
  for (const limit of limits) {
    for (const band of ["below", "exact", "above"]) {
      const amountConfidence = limit[band];
      await t.test(
        `${limit.label} amount=none (${band}: ${amountConfidence})`,
        async () => {
          const { model, calls } = scriptedModel([
            ok([
              { type: "amount", value: "none", confidence: amountConfidence },
              { type: "best", option: "opt-dup-a", confidence: 0.01 },
            ]),
          ]);

          const result = await pickItem({
            order,
            prepare: allowedPrepare(),
            model,
            ...(limit.minConfidence === undefined
              ? {}
              : { minConfidence: limit.minConfidence }),
          });
          const presented = presentPickResult(result, displayRows);

          assert.equal(calls.length, 1);
          assert.deepEqual(result.order, order);

          if (band === "below") {
            assert.deepEqual(result, {
              pick: null,
              confidence: null,
              basis: "index",
              reason: REASON_LOW_CONFIDENCE,
              order,
            });
            assert.deepEqual(presented, {
              pick: null,
              confidence: null,
              basis: "index",
              reason: REASON_LOW_CONFIDENCE,
              alternatives: displayRows,
            });
          } else {
            assert.deepEqual(result, {
              pick: { kind: "neither" },
              confidence: amountConfidence,
              basis: "model",
              reason: REASON_NONE,
              order,
            });
            assert.deepEqual(presented, {
              pick: { kind: "neither" },
              confidence: amountConfidence,
              basis: "model",
              reason: REASON_NONE,
              alternatives: displayRows,
            });
          }
        },
      );
    }
  }
});

test("distinguishes confident negative fit, uncertain fits answer, and unavailable model", async (t) => {
  assert.equal(DEFAULT_MIN_CONFIDENCE, 0.6);

  await t.test(
    "confident negative fit at exact and above threshold returns neither with min confidence",
    async () => {
      for (const fitsConfidence of [0.6, 0.88]) {
        const { model, calls } = scriptedModel([
          ok([
            { type: "amount", value: "one", confidence: 0.92 },
            { type: "best", option: "opt-dup-a", confidence: 0.85 },
          ]),
          ok([
            {
              type: "fits",
              option: "opt-dup-a",
              fits: false,
              confidence: fitsConfidence,
            },
          ]),
        ]);

        const result = await pickItem({
          order,
          prepare: allowedPrepare(),
          model,
        });
        const presented = presentPickResult(result, displayRows);

        assert.equal(calls.length, 2);
        const expectedConfidence = Math.min(0.92, 0.85, fitsConfidence);
        assert.deepEqual(result, {
          pick: { kind: "neither" },
          confidence: expectedConfidence,
          basis: "model",
          reason: REASON_POOR_FIT,
          order,
        });
        assert.deepEqual(presented, {
          pick: { kind: "neither" },
          confidence: expectedConfidence,
          basis: "model",
          reason: REASON_POOR_FIT,
          alternatives: displayRows,
        });
      }
    },
  );

  await t.test(
    "uncertain negative fit below threshold falls back to index order",
    async () => {
      const { model, calls } = scriptedModel([
        ok([
          { type: "amount", value: "one", confidence: 0.92 },
          { type: "best", option: "opt-dup-a", confidence: 0.85 },
        ]),
        ok([
          {
            type: "fits",
            option: "opt-dup-a",
            fits: false,
            confidence: 0.59,
          },
        ]),
      ]);

      const result = await pickItem({
        order,
        prepare: allowedPrepare(),
        model,
      });
      const presented = presentPickResult(result, displayRows);

      assert.equal(calls.length, 2);
      assert.deepEqual(result, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_LOW_CONFIDENCE,
        order,
      });
      assert.deepEqual(presented, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_LOW_CONFIDENCE,
        alternatives: displayRows,
      });
    },
  );

  await t.test(
    "unavailable model (null and error response) falls back with distinct reason",
    async () => {
      const nullModelResult = await pickItem({
        order,
        prepare: allowedPrepare(),
        model: null,
      });
      const nullModelPresented = presentPickResult(
        nullModelResult,
        displayRows,
      );

      assert.deepEqual(nullModelResult, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_NO_MODEL,
        order,
      });
      assert.deepEqual(nullModelPresented, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_NO_MODEL,
        alternatives: displayRows,
      });

      const firstUnavailable = scriptedModel([
        { ok: false, kind: "unavailable", message: "offline" },
      ]);
      const firstUnavailableResult = await pickItem({
        order,
        prepare: allowedPrepare(),
        model: firstUnavailable.model,
      });
      assert.equal(firstUnavailable.calls.length, 1);
      assert.deepEqual(firstUnavailableResult, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_MODEL_FAILED,
        order,
      });

      const secondUnavailable = scriptedModel([
        ok([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "opt-dup-a", confidence: 0.9 },
        ]),
        { ok: false, kind: "unavailable", message: "offline" },
      ]);
      const secondUnavailableResult = await pickItem({
        order,
        prepare: allowedPrepare(),
        model: secondUnavailable.model,
      });
      assert.equal(secondUnavailable.calls.length, 2);
      assert.deepEqual(secondUnavailableResult, {
        pick: null,
        confidence: null,
        basis: "index",
        reason: REASON_MODEL_FAILED,
        order,
      });
      assert.deepEqual(
        presentPickResult(secondUnavailableResult, displayRows).alternatives,
        displayRows,
      );

      const distinctReasons = new Set([
        REASON_POOR_FIT,
        REASON_LOW_CONFIDENCE,
        REASON_NO_MODEL,
        REASON_MODEL_FAILED,
      ]);
      assert.equal(distinctReasons.size, 4);
    },
  );
});

test("edge limits 0 and 1 behave cleanly at exact boundaries", async () => {
  const zeroModel = scriptedModel([
    ok([
      { type: "amount", value: "one", confidence: 0 },
      { type: "best", option: "opt-dup-a", confidence: 0 },
    ]),
    ok([{ type: "fits", option: "opt-dup-a", fits: true, confidence: 0 }]),
  ]);
  const zeroResult = await pickItem({
    order,
    prepare: allowedPrepare(),
    model: zeroModel.model,
    minConfidence: 0,
  });
  assert.equal(zeroModel.calls.length, 2);
  assert.deepEqual(zeroResult.pick, { kind: "item", id: "id-dup-a" });
  assert.equal(zeroResult.confidence, 0);
  assert.equal(zeroResult.basis, "model");

  const oneExact = scriptedModel([
    ok([
      { type: "amount", value: "one", confidence: 1 },
      { type: "best", option: "opt-dup-a", confidence: 1 },
    ]),
    ok([{ type: "fits", option: "opt-dup-a", fits: true, confidence: 1 }]),
  ]);
  const oneExactResult = await pickItem({
    order,
    prepare: allowedPrepare(),
    model: oneExact.model,
    minConfidence: 1,
  });
  assert.equal(oneExact.calls.length, 2);
  assert.deepEqual(oneExactResult.pick, { kind: "item", id: "id-dup-a" });
  assert.equal(oneExactResult.confidence, 1);

  const oneBelow = scriptedModel([
    ok([
      { type: "amount", value: "one", confidence: 1 },
      { type: "best", option: "opt-dup-a", confidence: 1 },
    ]),
    ok([{ type: "fits", option: "opt-dup-a", fits: true, confidence: 0.999 }]),
  ]);
  const oneBelowResult = await pickItem({
    order,
    prepare: allowedPrepare(),
    model: oneBelow.model,
    minConfidence: 1,
  });
  assert.equal(oneBelow.calls.length, 2);
  assert.equal(oneBelowResult.basis, "index");
  assert.equal(oneBelowResult.pick, null);
  assert.equal(oneBelowResult.confidence, null);
  assert.deepEqual(oneBelowResult.order, order);
});

test("repeated display names stay separated by ID and empty shortlists skip the model", async () => {
  const { model: dupModel } = scriptedModel([
    ok([
      { type: "amount", value: "one", confidence: 0.9 },
      { type: "best", option: "opt-dup-a", confidence: 0.8 },
    ]),
    ok([{ type: "fits", option: "opt-dup-a", fits: true, confidence: 0.7 }]),
  ]);
  const dupResult = await pickItem({
    order,
    prepare: allowedPrepare(),
    model: dupModel,
  });
  const dupPresented = presentPickResult(dupResult, displayRows);
  assert.deepEqual(dupPresented.pick, {
    kind: "item",
    id: "id-dup-a",
    line: "Deploy helper",
  });
  assert.equal(dupPresented.confidence, 0.7);
  assert.deepEqual(
    dupPresented.alternatives.map((row) => row.id),
    ["id-belt", "id-dup-b", "id-private"],
  );
  assert.equal(dupPresented.alternatives[1].line, "Deploy helper");
  assert.deepEqual(readPickAlternatives(dupPresented, 0, 2), {
    rows: [displayRows[1], displayRows[2]],
    nextOffset: 2,
  });

  const { model: emptyModel, calls: emptyCalls } = scriptedModel([]);
  const emptyResult = await pickItem({
    order: [],
    prepare: allowedPrepare({ options: [], ids: new Map() }),
    model: emptyModel,
  });
  assert.equal(emptyCalls.length, 0);
  assert.deepEqual(emptyResult, {
    pick: null,
    confidence: null,
    basis: "index",
    reason: REASON_EMPTY_ORDER,
    order: [],
  });
  assert.deepEqual(presentPickResult(emptyResult, []), {
    pick: null,
    confidence: null,
    basis: "index",
    reason: REASON_EMPTY_ORDER,
    alternatives: [],
  });

  const { model: noOptModel, calls: noOptCalls } = scriptedModel([]);
  const noOptResult = await pickItem({
    order,
    prepare: allowedPrepare({ options: [], ids: new Map() }),
    model: noOptModel,
  });
  assert.equal(noOptCalls.length, 0);
  assert.deepEqual(noOptResult, {
    pick: null,
    confidence: null,
    basis: "index",
    reason: REASON_NO_OPTIONS,
    order,
  });
  assert.deepEqual(
    presentPickResult(noOptResult, displayRows).alternatives,
    displayRows,
  );
});
