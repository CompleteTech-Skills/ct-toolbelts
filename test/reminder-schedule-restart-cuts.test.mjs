import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";

function memoryStateFile() {
  let text = null;
  let lock = Promise.resolve();
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
    get text() {
      return text;
    },
  };
}

function userLoad(use, count = 1) {
  return Array.from({ length: count }, (_, index) => ({
    type: "load",
    item: { kind: index % 2 ? "tool" : "skill", id: `use-${use}-${index}` },
    cause: "user",
    time: new Date(Date.UTC(2026, 11, 30, 12, use, index)).toISOString(),
    round: 1,
  }));
}

function nonUseEvents(use, kind) {
  if (kind === "search") return [];
  return [
    {
      type: "load",
      item: { kind: "belt", id: `automatic-${use}` },
      cause: "automatic",
      time: new Date(Date.UTC(2026, 11, 30, 11, use)).toISOString(),
      round: 1,
    },
  ];
}

function expectedForUse(use, mode) {
  if (use <= 12 || mode === "opt-out") {
    if (mode !== "opt-out" || use <= 14) {
      if (use <= 30 && use % 10 === 0) return "ask-author";
      if (use <= 30 && use % 10 === 5) return "ask-tool-belts";
    }
  }
  if (mode === "opt-out") return null;
  if (mode === "immediate" || mode === "delayed") {
    if (mode === "immediate") {
      if (use > 12 && use % 5 === 0) return "credit-author";
      return null;
    }
    if (use === 15) return "thank";
    if (use > 15 && use % 5 === 0) return "credit-author";
    return null;
  }
  if (use <= 30 && use % 10 === 0) return "ask-author";
  if (use <= 30 && use % 10 === 5) return "ask-tool-belts";
  return null;
}

function expectedThanked(use, mode) {
  return (
    (mode === "immediate" && use >= 12) || (mode === "delayed" && use >= 15)
  );
}

async function runHistory(mode, restartEveryBoundary) {
  const file = memoryStateFile();
  let counter = openCommandReminderCount(file);
  let commandState = openStarCommandState(file);
  const observed = [];
  const expected = [];

  async function boundary(label, action) {
    const result = await action();
    observed.push([
      label,
      result.message ?? null,
      result.state.uses,
      result.state.thanked,
    ]);
    if (restartEveryBoundary) {
      counter = openCommandReminderCount(file);
      commandState = openStarCommandState(file);
      const reopened = await counter.read();
      assert.deepEqual(
        reopened,
        result.state,
        `${label}: reopening only reads saved state`,
      );
      if (file.text !== null) {
        assert.equal(file.text.includes("conversation"), false);
        assert.deepEqual(Object.keys(JSON.parse(file.text)), [
          "version",
          "uses",
          "toolBeltsStarred",
          "thanked",
          "dontAskAgain",
        ]);
      }
    }
    return result;
  }

  for (let use = 1; use <= 30; use++) {
    // Searching and automatic reloads sit on either side of every fifth use.
    if (use % 5 === 0 || use % 5 === 1) {
      const side = use % 5 === 0 ? "before" : "after";
      const search = await boundary(`search-${side}-${use}`, () =>
        counter.recordCommandBatch(nonUseEvents(use, "search")),
      );
      expected.push([
        `search-${side}-${use}`,
        null,
        use - 1,
        expectedThanked(use - 1, mode),
      ]);
      assert.equal(search.counted, false);
      const reload = await boundary(`reload-${side}-${use}`, () =>
        counter.recordCommandBatch(nonUseEvents(use, "reload")),
      );
      expected.push([
        `reload-${side}-${use}`,
        null,
        use - 1,
        expectedThanked(use - 1, mode),
      ]);
      assert.equal(reload.counted, false);
    }

    const isMilestone = use % 5 === 0;
    const result = await boundary(`use-${use}`, () =>
      counter.recordCommandBatch(userLoad(use, isMilestone ? 3 : 1)),
    );
    const useMessage = expectedForUse(use, mode);
    expected.push([
      `use-${use}`,
      useMessage,
      use,
      mode === "immediate" && use === 12 ? false : expectedThanked(use, mode),
    ]);
    assert.equal(result.counted, true);

    if (use === 12 && mode !== "unstarred") {
      const timing = mode === "immediate" ? "straight-away" : "next-fifth-use";
      const star = await boundary(`star-${timing}`, () =>
        commandState.recordStar(timing),
      );
      expected.push([
        `star-${timing}`,
        mode === "immediate" ? "thank" : null,
        use,
        mode === "immediate",
      ]);
      assert.equal(star.state.toolBeltsStarred, true);
    }

    if (use === 14 && mode === "opt-out") {
      const optedOut = await boundary("opt-out", async () => {
        const state = await commandState.setDontAskAgain();
        return { state, message: null };
      });
      expected.push(["opt-out", null, use, false]);
      assert.equal(optedOut.state.dontAskAgain, true);
    }
  }

  return { observed, expected, file };
}

for (const mode of ["unstarred", "immediate", "delayed", "opt-out"]) {
  test(`${mode} reminder schedule matches after restart at every command boundary through use 30`, async () => {
    const uninterrupted = await runHistory(mode, false);
    const restarted = await runHistory(mode, true);

    assert.deepEqual(uninterrupted.observed, uninterrupted.expected);
    assert.deepEqual(restarted.observed, restarted.expected);
    assert.deepEqual(restarted.observed, uninterrupted.observed);
    assert.equal(JSON.parse(restarted.file.text).uses, 30);
  });
}
