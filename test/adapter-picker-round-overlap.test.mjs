import assert from "node:assert/strict";
import test from "node:test";
import { checkPickerRoundOverlap } from "../packages/adapters/src/adapter-picker-round-overlap.ts";

function scenario({
  delivery = (listener, event) => listener(event),
  unsupported,
} = {}) {
  let emit;
  return {
    createAdapter({ openPicker }) {
      const listeners = new Set();
      emit = (event) => {
        for (const listener of [...listeners]) delivery(listener, event);
      };
      return {
        adapter: {
          openPicker:
            unsupported?.capability === "openPicker"
              ? { supported: false, reason: unsupported.reason }
              : { supported: true, use: openPicker },
          rounds:
            unsupported?.capability === "rounds"
              ? { supported: false, reason: unsupported.reason }
              : {
                  supported: true,
                  use(listener) {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                  },
                },
        },
        emitRound: emit,
      };
    },
    startPickerRequest(openPicker) {
      return openPicker();
    },
    completePickerRequest(complete, result) {
      complete(result);
    },
    emitRound(sessionId) {
      emit({ sessionId });
    },
  };
}

test("active subscriber gets each round during pending open, link fallback, rejection, and recovery", async () => {
  const report = await checkPickerRoundOverlap(scenario());
  assert.deepEqual(report, { problems: [] });
});

test("reports lost and duplicate round delivery with actionable counts", async (t) => {
  await t.test("lost event", async () => {
    const report = await checkPickerRoundOverlap(
      scenario({ delivery: () => {} }),
    );
    assert.ok(
      report.problems.some((problem) => problem.includes("expected 4, got 0")),
    );
  });
  await t.test("duplicate event", async () => {
    const report = await checkPickerRoundOverlap(
      scenario({
        delivery: (listener, event) => {
          listener(event);
          listener(event);
        },
      }),
    );
    assert.ok(
      report.problems.some((problem) => problem.includes("expected 4, got 8")),
    );
  });
});

test("unsupported picker and rounds capabilities are reported independently", async (t) => {
  await t.test("picker unsupported", async () => {
    assert.deepEqual(
      await checkPickerRoundOverlap(
        scenario({
          unsupported: {
            capability: "openPicker",
            reason: "picker unavailable",
          },
        }),
      ),
      {
        problems: [],
        unsupported: { capability: "openPicker", reason: "picker unavailable" },
      },
    );
  });
  await t.test("rounds unsupported", async () => {
    assert.deepEqual(
      await checkPickerRoundOverlap(
        scenario({
          unsupported: {
            capability: "rounds",
            reason: "round hook unavailable",
          },
        }),
      ),
      {
        problems: [],
        unsupported: { capability: "rounds", reason: "round hook unavailable" },
      },
    );
  });
});
