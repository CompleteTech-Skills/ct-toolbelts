import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
} from "../packages/picker/src/save-belt-screen.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import { createUpdateOfferPageLifecycle } from "../packages/picker/src/update-offer-page-lifecycle.ts";

const originalBelt = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "A small fixture.",
  license: "CC-BY-4.0",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: "a".repeat(40),
    },
  ],
};

const addedSkill = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example/skills",
  path: "skills/link-audit",
  commit: "b".repeat(40),
};

const newerSkill = {
  kind: "skill",
  name: "header-check",
  repo: "github.com/example/skills",
  path: "skills/header-check",
  commit: "c".repeat(40),
};

const ordinaryQuestion = {
  suggestedName: "ordinary-belt",
  items: [
    {
      ref: { kind: "skill", id: "skill:link-audit" },
      label: "link-audit",
      checked: true,
      item: addedSkill,
    },
  ],
  choices: ["save", "not-now", "never-in-project"],
};

const ordinaryEligibleItems = [{ kind: "skill", id: "skill:link-audit" }];

function action(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name !== undefined ? { name: [name] } : {}),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function withTempLibrary(run) {
  const raw = await mkdtemp(join(tmpdir(), "update-offer-page-"));
  const root = await realpath(raw);
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });
  try {
    const initialText = JSON.stringify(originalBelt, null, 2);
    const stored = await library.put(initialText, "imported");
    assert.equal(stored.status, "stored");
    const offer = offerBeltUpdate(stored.entry, originalBelt, [addedSkill]);
    assert.ok(offer);
    await run({
      root,
      library,
      entry: stored.entry,
      offer,
      initialText,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function waitForOffer(lifecycle) {
  assert.match(
    await lifecycle.page(),
    new RegExp(`value="${UPDATE_BELT_ACTION}"`),
  );
}

test("updating raises the version, keeps the name, shows stored details, and returns to a queued save question", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const promptShown = deferred();
    const promptAnswer = deferred();
    const receivedPrompts = [];

    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt(view, question, eligibleItems) {
        receivedPrompts.push({ view, question, eligibleItems });
        promptShown.resolve();
        return promptAnswer.promise;
      },
    });

    const updatePromise = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);

    const offerHtml = await lifecycle.page();
    assert.match(offerHtml, new RegExp(`value="${UPDATE_BELT_ACTION}"`));
    assert.match(offerHtml, /sample-belt/);
    assert.match(offerHtml, /1\.2\.3/);
    assert.match(offerHtml, /1\.3\.0/);
    assert.match(offerHtml, /link-audit/);

    const saveView = saveQuestionView(ordinaryQuestion);
    const queuedSave = lifecycle.prompt(
      saveView,
      ordinaryQuestion,
      ordinaryEligibleItems,
    );

    const submitted = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("update"),
    );
    const outcome = await updatePromise;
    assert.deepEqual(outcome, {
      status: "updated",
      name: "sample-belt",
      version: "1.3.0",
    });
    assert.match(submitted.main, /sample-belt/);
    assert.match(submitted.main, /1\.3\.0/);

    await promptShown.promise;
    const nextHtml = await lifecycle.page();
    assert.match(nextHtml, /sample-belt/);
    assert.match(nextHtml, /1\.3\.0/);
    assert.match(nextHtml, /save-question-answer/);
    assert.equal(receivedPrompts.length, 1);
    assert.equal(
      receivedPrompts[0].question.suggestedName,
      ordinaryQuestion.suggestedName,
    );

    // Late repeated click while the next form is visible must not answer it.
    assert.equal(lifecycle.handleAction(action("not-now")), false);
    const lateUpdate = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("update"),
    );
    assert.match(lateUpdate.main, /save-question-answer/);
    assert.match(lateUpdate.main, /1\.3\.0/);

    const storedAfter = await library.get(entry.id);
    assert.ok(storedAfter);
    assert.equal(storedAfter.name, "sample-belt");
    assert.equal(storedAfter.version, "1.3.0");
    const parsed = readBelt(storedAfter.text, "portable");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "sample-belt");
    assert.equal(parsed.belt.version, "1.3.0");
    assert.equal(parsed.belt.items.length, 2);

    const expectedAnswer = {
      action: ["save-question-answer"],
      choice: ["save"],
      name: ["ordinary-belt"],
    };
    const saveResponse =
      await lifecycle.actions["save-question-answer"](expectedAnswer);
    // A raw prompt hands off input without a dialog to confirm a write.
    assert.match(saveResponse.main, /Answer received/);
    assert.doesNotMatch(saveResponse.main, /The belt was saved/);
    assert.doesNotMatch(saveResponse.main, /save-question-answer/);
    assert.deepEqual(await queuedSave, expectedAnswer);
  });
});

function pendingSavePage(library, offer) {
  const shown = deferred();
  const lifecycle = createUpdateOfferPageLifecycle({
    offer,
    belt: originalBelt,
    library,
    savePrompt() {
      shown.resolve();
      return new Promise(() => {});
    },
  });
  return { lifecycle, shown: shown.promise };
}

function pageWithPendingRead(library, offer, pauseAt = 1) {
  const reading = deferred();
  const release = deferred();
  let reads = 0;
  const page = pendingSavePage(
    {
      ...library,
      get(id) {
        if (++reads !== pauseAt) return library.get(id);
        reading.resolve();
        return release.promise;
      },
    },
    offer,
  );
  return { ...page, reading: reading.promise, release: release.resolve };
}

test("one page request waits for the reviewed entry before showing the offer", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const { lifecycle, reading, release } = pageWithPendingRead(library, offer);
    const update = lifecycle.presentUpdate();
    await reading;
    const page = lifecycle.page();
    const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
    await library.put(newer, entry.origin, { replace: true });
    release(await library.get(entry.id));
    const html = await page;
    assert.match(html, /update-belt-answer/);
    assert.match(html, /value="update"[^>]*disabled/);
    assert.doesNotMatch(html, /1\.3\.0|Waiting for/);
    await lifecycle.actions[UPDATE_BELT_ACTION](action("not-now"));
    assert.deepEqual(await update, { status: "not-saved" });
  });
});

for (const change of [
  "new version",
  "same-version edit",
  "missing entry",
  "read failure",
]) {
  test(`reloading a visible offer retires Update after a ${change}`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      let unavailable = false;
      let replacements = 0;
      const { lifecycle } = pendingSavePage(
        {
          ...library,
          async get(id) {
            if (unavailable) {
              if (change === "read failure") throw new Error("read failed");
              return undefined;
            }
            return library.get(id);
          },
          replaceIfUnchanged(...args) {
            replacements++;
            return library.replaceIfUnchanged(...args);
          },
        },
        offer,
      );
      const update = lifecycle.presentUpdate();
      const initial = await lifecycle.page();
      assert.match(initial, /Updates sample-belt in place to version 1\.3\.0/);
      assert.equal(await lifecycle.page(), initial);
      if (change === "new version" || change === "same-version edit") {
        const edit =
          change === "new version"
            ? { version: "4.0.0" }
            : { description: "Edited." };
        const replaced = await library.put(
          JSON.stringify({ ...originalBelt, ...edit }),
          entry.origin,
          { replace: true },
        );
        assert.equal(replaced.status, "stored");
      } else {
        unavailable = true;
      }
      const current = await library.get(entry.id);
      const reloaded = await lifecycle.page();
      assert.match(reloaded, /value="update"[^>]*disabled/);
      assert.match(reloaded, /fresh offer/i);
      assert.doesNotMatch(reloaded, /1\.3\.0|value="save-as-new"[^>]*disabled/);
      unavailable = false;
      assert.equal(await lifecycle.page(), reloaded);
      await lifecycle.actions[UPDATE_BELT_ACTION](action("update"));
      assert.deepEqual(await update, { status: "changed" });
      assert.equal(replacements, 0);
      assert.deepEqual(await library.get(entry.id), current);
    });
  });
}

for (const [name, error] of [
  ["taken", "That belt name is already taken."],
  ["bad name", "Invalid belt name."],
]) {
  test(`reloading a settled correction keeps "${name}" and its error when the original changes`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      if (name === "taken") {
        const stored = await library.put(
          JSON.stringify({ ...originalBelt, name }),
          "saved",
        );
        assert.equal(stored.status, "stored");
      }
      const { lifecycle } = pendingSavePage(library, offer);
      const update = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      const submit = lifecycle.actions[UPDATE_BELT_ACTION];
      const retry = await submit(action("save-as-new", name));
      assert.equal(retry.announcement, error);
      assert.match(retry.main, /1\.3\.0/);
      const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
      await library.put(newer, entry.origin, { replace: true });
      const page = await lifecycle.page();
      assert.ok(page.includes(`value="${name}"`));
      assert.ok(page.includes(error));
      assert.match(page, /value="update"[^>]*disabled/);
      assert.doesNotMatch(page, /1\.3\.0/);
      const current = await lifecycle.actions[SAVE_QUESTION_ACTION](
        ordinarySave("late"),
      );
      assert.equal(current.announcement, error);
      assert.ok(page.includes(current.main));
      await submit(action("save-as-new", "corrected"));
      assert.deepEqual(await update, {
        status: "saved",
        name: "corrected",
        version: "1.0.0",
      });
      assert.equal((await library.get(entry.id)).text, newer);
    });
  });

  test(`reloading during a retry keeps the correction for "${name}" and hides the stale update`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      if (name === "taken") {
        const stored = await library.put(
          JSON.stringify({ ...originalBelt, name }),
          "saved",
        );
        assert.equal(stored.status, "stored");
      }
      const { lifecycle, reading, release } = pageWithPendingRead(
        library,
        offer,
        2,
      );
      const update = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      const newer = await library.put(
        JSON.stringify({ ...originalBelt, version: "4.0.0" }),
        entry.origin,
        { replace: true },
      );
      assert.equal(newer.status, "stored");
      const values = action("save-as-new", name);
      const submit = lifecycle.actions[UPDATE_BELT_ACTION];
      // The direct handler can also accept the choice before a repeated click.
      if (name === "bad name")
        assert.equal(lifecycle.handleAction(values), true);
      const response = submit(values);
      await reading;
      const pages = [lifecycle.page(), lifecycle.page()];
      const lateSave = lifecycle.actions[SAVE_QUESTION_ACTION](
        ordinarySave("late"),
      );
      release(newer.entry);
      const correction = await response;
      assert.equal(correction.announcement, error);
      assert.deepEqual(await lateSave, correction);
      for (const html of await Promise.all(pages)) {
        assert.ok(html.includes(correction.main));
        assert.ok(html.includes(`value="${name}"`));
        assert.ok(html.includes(error));
        assert.match(html, /value="update"[^>]*disabled/);
        assert.doesNotMatch(html, /1\.3\.0/);
      }
      await submit(action("not-now"));
      assert.deepEqual(await update, { status: "not-saved" });
    });
  });
}

for (const end of ["close", "save-as-new", "retry"]) {
  test(`a pending reload releases the old form on ${end}`, async () => {
    await withTempLibrary(async ({ library, offer }) => {
      const { lifecycle, reading, release } = pageWithPendingRead(
        library,
        offer,
        2,
      );
      const update = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      const pages = [lifecycle.page(), lifecycle.page()];
      assert.equal(
        await Promise.race([reading.then(() => "reading"), ...pages]),
        "reading",
      );
      const submit = lifecycle.actions[UPDATE_BELT_ACTION];
      try {
        if (end === "close") lifecycle.close();
        else
          await submit(
            action("save-as-new", end === "retry" ? "bad name" : "copy"),
          );
        const html = await Promise.all(pages);
        assert.equal(html[0], html[1]);
        if (end === "retry") {
          assert.match(html[0], /Invalid belt name/);
          assert.match(html[0], /1\.3\.0/);
          await submit(action("not-now"));
        } else {
          assert.match(
            html[0],
            end === "close" ? /Nothing was saved/ : /copy.*1\.0\.0/,
          );
          assert.doesNotMatch(html[0], /<form/);
        }
        assert.equal(
          (await update).status,
          end === "save-as-new" ? "saved" : "not-saved",
        );
      } finally {
        release(undefined);
      }
      assert.doesNotMatch(await lifecycle.page(), /<form/);
    });
  });
}

for (const [stage, name] of [
  ["first display", null],
  ["an invalid name", "bad name"],
  ["a name collision", "taken"],
]) {
  test(`closing releases the queue during the read for ${stage}`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      if (name === "taken") {
        const stored = await library.put(
          JSON.stringify({ ...originalBelt, name }),
          "saved",
        );
        assert.equal(stored.status, "stored");
      }
      const { lifecycle, reading, release } = pageWithPendingRead(
        library,
        offer,
        name ? 2 : 1,
      );
      const ask = () =>
        lifecycle.prompt(
          saveQuestionView(ordinaryQuestion),
          ordinaryQuestion,
          ordinaryEligibleItems,
        );
      const update = lifecycle.presentUpdate();
      let response;
      if (name) {
        await waitForOffer(lifecycle);
        response = lifecycle.actions[UPDATE_BELT_ACTION](
          action("save-as-new", name),
        );
      }
      await reading;
      const queued = ask();
      const pages = [lifecycle.page(), lifecycle.page()];
      lifecycle.close();
      const later = ask();
      try {
        const finished = await Promise.race([
          Promise.all([update, queued, later, response, ...pages]),
          new Promise((resolve) => setImmediate(resolve)),
        ]);
        assert.ok(
          finished,
          "close should settle the queue before the read finishes",
        );
        const [outcome, beforeClose, afterClose, answer, ...htmlPages] =
          finished;
        assert.deepEqual(outcome, { status: "not-saved" });
        assert.equal(beforeClose, null);
        assert.equal(afterClose, null);
        if (name) assert.match(answer.main, /Nothing was saved/);
        for (const html of [...htmlPages, await lifecycle.page()]) {
          assert.match(html, /Nothing was saved/);
          assert.doesNotMatch(html, /<form|Waiting for/);
        }
      } finally {
        release(entry);
      }
      assert.match(await lifecycle.page(), /Nothing was saved/);
      assert.equal(lifecycle.handleAction(action("update")), false);
      assert.equal(
        (await library.list()).entries.length,
        name === "taken" ? 2 : 1,
      );
    });
  });
}

test("a page request and a submitted save question both reach the queued offer", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const { lifecycle, shown, reading, release } = pageWithPendingRead(
      library,
      offer,
    );
    const question = lifecycle.prompt(
      saveQuestionView(ordinaryQuestion),
      ordinaryQuestion,
      ordinaryEligibleItems,
    );
    await shown;
    const update = lifecycle.presentUpdate();
    assert.match(await lifecycle.page(), /save-question-answer/);
    const answer = { action: [SAVE_QUESTION_ACTION], choice: ["not-now"] };
    const response = lifecycle.actions[SAVE_QUESTION_ACTION](answer);
    await reading;
    const page = lifecycle.page();
    release(entry);
    assert.match(await page, /update-belt-answer/);
    assert.match((await response).main, /update-belt-answer/);
    assert.deepEqual(await question, answer);
    lifecycle.close();
    assert.deepEqual(await update, { status: "not-saved" });
  });
});

function ordinarySave(name) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    selected: ["0"],
  };
}

// Run the picker script against the rendered controls and dispatch POSTs locally.
async function openPicker(lifecycle) {
  const main = { innerHTML: await lifecycle.page() };
  const announcement = { textContent: "" };
  let submit;
  const document = {
    addEventListener(type, listener) {
      if (type === "submit") submit = listener;
    },
    getElementById(id) {
      return { main, announcement }[id];
    },
    querySelector: () => null,
  };
  class Form {}
  class Fields extends URLSearchParams {
    constructor(form, button) {
      super();
      for (const control of [...form.inputs, button]) {
        const field = control.match(/name="([^"]+)" value="([^"]*)"/);
        if (field) this.append(field[1], field[2]);
      }
    }
  }
  async function post(path, { method, body }) {
    assert.equal(path, "/action");
    assert.equal(method, "POST");
    const values = Object.fromEntries(
      Array.from(body.keys(), (key) => [key, body.getAll(key)]),
    );
    const update = await lifecycle.actions[body.get("action")](values);
    return { ok: true, json: () => update };
  }
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    lifecycle.script,
  )(document, Form, class {}, Fields, post);
  return {
    main,
    announcement,
    click(label) {
      const html = main.innerHTML.match(/<form\b[^>]*>.*?<\/form>/s)?.[0];
      assert.ok(html, `expected a form for ${label}`);
      const button = html
        .match(/<button\b[^>]*>[^<]*<\/button>/g)
        ?.find((control) => control.endsWith(`>${label}</button>`));
      assert.ok(button && !button.includes("disabled"), `expected ${label}`);
      const target = new Form();
      target.inputs = html
        .match(/<input\b[^>]*>/g)
        .filter(
          (input) =>
            !input.includes("disabled") &&
            (!input.includes('type="checkbox"') || input.includes("checked")),
        );
      return submit({ target, submitter: button, preventDefault() {} });
    },
  };
}

for (const closeEarly of [true, false]) {
  test(`a round save confirms before the queued offer ${closeEarly ? "closes" : "appears"}`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      const { lifecycle, shown, reading, release } = pageWithPendingRead(
        library,
        offer,
      );
      const dialog = createRoundSaveDialog({
        library,
        prompt: lifecycle.prompt,
      });
      const question = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
      await shown;
      const update = lifecycle.presentUpdate();
      const picker = await openPicker(lifecycle);
      const response = picker.click("Save");
      await reading;
      const answer = await question;
      assert.equal(answer.name, "ordinary-belt");
      const saved = (await library.list()).entries.find(
        (item) => item.name === answer.name,
      );
      assert.ok(saved);
      assert.equal((await library.get(saved.id)).version, "1.0.0");

      await Promise.race([
        response,
        new Promise((resolve) => setImmediate(resolve)),
      ]);
      assert.match(picker.main.innerHTML, /The belt was saved\./);
      assert.equal(picker.announcement.textContent, "The belt was saved.");
      assert.doesNotMatch(
        picker.main.innerHTML,
        /save-question-answer|update-belt-answer/,
      );
      const repeatedSave = await lifecycle.actions[SAVE_QUESTION_ACTION](
        ordinarySave("late"),
      );
      assert.equal(repeatedSave.main, picker.main.innerHTML);
      const next = picker.click("Continue");
      assert.equal(
        await Promise.race([
          next.then(() => "returned"),
          new Promise((resolve) => setImmediate(resolve, "waiting")),
        ]),
        "waiting",
      );
      if (closeEarly) {
        lifecycle.close();
        await next;
        release(entry);
        assert.match(picker.main.innerHTML, /The belt was saved\./);
        assert.doesNotMatch(picker.main.innerHTML, /Nothing was saved|<form/);
        assert.deepEqual(await update, { status: "not-saved" });
      } else {
        release(entry);
        await next;
        assert.match(picker.main.innerHTML, /update-belt-answer/);
        await picker.click("Update belt");
        assert.equal((await update).status, "updated");
        assert.equal((await library.get(entry.id)).version, "1.3.0");
        assert.match(picker.announcement.textContent, /sample-belt.*1\.3\.0/);
        assert.doesNotMatch(picker.main.innerHTML, /<form/);
      }
    });
  });
}

test("Continue rechecks an offer that became ready while the confirmation was visible", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const { lifecycle, shown, reading, release } = pageWithPendingRead(
      library,
      offer,
    );
    const dialog = createRoundSaveDialog({ library, prompt: lifecycle.prompt });
    const question = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const picker = await openPicker(lifecycle);
    const update = lifecycle.presentUpdate();
    await picker.click("Save");
    await question;
    await reading;
    release(entry);
    const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
    await library.put(newer, entry.origin, { replace: true });
    await picker.click("Continue");
    assert.match(picker.main.innerHTML, /value="update"[^>]*disabled/);
    assert.doesNotMatch(picker.main.innerHTML, /1\.3\.0/);
    await picker.click("Not now");
    assert.deepEqual(await update, { status: "not-saved" });
  });
});

test("a round save confirmation also leads to the next queued save question", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const dialog = createRoundSaveDialog({ library, prompt: lifecycle.prompt });
    const first = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const picker = await openPicker(lifecycle);
    const second = dialog.present(
      { ...ordinaryQuestion, suggestedName: "another-belt" },
      ordinaryEligibleItems,
    );
    await picker.click("Save");
    assert.equal((await first).name, "ordinary-belt");
    assert.match(picker.main.innerHTML, /The belt was saved\./);
    await picker.click("Continue");
    assert.match(picker.main.innerHTML, /value="another-belt"/);
    await picker.click("Not now");
    assert.deepEqual(await second, { choice: "not-now" });
    assert.doesNotMatch(picker.main.innerHTML, /<form/);
  });
});

test("a queued project opt-out returns its confirmation before the next save question", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const dialog = createRoundSaveDialog({ prompt: lifecycle.prompt, library });
    const first = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const second = dialog.present(
      { ...ordinaryQuestion, suggestedName: "another-belt" },
      ordinaryEligibleItems,
    );
    const response = await lifecycle.actions[SAVE_QUESTION_ACTION]({
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
    });
    assert.deepEqual(await first, { choice: "never-in-project" });
    assert.match(response.main, /turned off for this project/);
    assert.match(response.announcement, /turned off for this project/);
    assert.match(response.main, /Continue/);
    await lifecycle.actions[SAVE_QUESTION_ACTION]({
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
    });
    assert.deepEqual(await second, { choice: "not-now" });
  });
});

test("closing during a round save waits for the submitted write to finish", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const writing = deferred();
    const release = deferred();
    const dialog = createRoundSaveDialog({
      prompt: lifecycle.prompt,
      library: {
        async put(...args) {
          writing.resolve();
          await release.promise;
          return library.put(...args);
        },
      },
    });
    const question = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const response = lifecycle.actions[SAVE_QUESTION_ACTION](
      ordinarySave("ordinary-belt"),
    );
    await writing.promise;
    lifecycle.close();
    const during = await lifecycle.page();
    release.resolve();
    assert.equal((await question).name, "ordinary-belt");
    assert.match(during, /Saving the belt/);
    assert.equal((await response).announcement, "The belt was saved.");
    assert.match(await lifecycle.page(), /The belt was saved\./);
  });
});

test("closing before a round save starts prevents a late write", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const dialog = createRoundSaveDialog({ library, prompt: lifecycle.prompt });
    const question = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const response = lifecycle.actions[SAVE_QUESTION_ACTION](
      ordinarySave("ordinary-belt"),
    );
    lifecycle.close();
    assert.deepEqual(await question, { choice: "not-now" });
    assert.equal((await response).announcement, "Nothing was saved.");
    assert.equal((await library.list()).entries.length, 1);
  });
});

test("a queued round save returns the correction form until the library stores the belt", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const existing = await library.put(
      JSON.stringify({ ...originalBelt, name: "taken" }),
      "saved",
    );
    assert.equal(existing.status, "stored");
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const collision = deferred();
    const attempts = [];
    const dialog = createRoundSaveDialog({
      prompt: lifecycle.prompt,
      library: {
        async put(text, origin) {
          const result = await library.put(text, origin);
          attempts.push(result.status);
          if (attempts.length === 1) collision.resolve();
          return result;
        },
      },
    });
    const update = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const pending = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await lifecycle.actions[UPDATE_BELT_ACTION](action("not-now"));
    await update;
    await shown;

    const submit = lifecycle.actions[SAVE_QUESTION_ACTION];
    const taken = await submit(ordinarySave("taken"));
    await collision.promise;
    assert.deepEqual(attempts, ["exists"]);
    assert.match(taken.main, /save-question-answer/);
    assert.match(taken.main, /That belt name is already taken\./);
    assert.equal(taken.announcement, "That belt name is already taken.");
    assert.match(taken.main, /value="taken"/);
    assert.match(taken.main, /name="selected" value="0" checked/);
    assert.equal(
      (await library.get(existing.entry.id)).text,
      existing.entry.text,
    );

    const invalid = await submit(ordinarySave("bad/name"));
    assert.match(invalid.main, /save-question-answer/);
    assert.match(invalid.main, /Invalid belt name/);
    assert.match(invalid.main, /value="bad\/name/);
    assert.equal((await library.list()).entries.length, 2);

    const saved = await submit(ordinarySave("corrected"));
    assert.match(saved.main, /The belt was saved/);
    assert.doesNotMatch(saved.main, /<form/);
    const answer = await pending;
    assert.equal(answer.name, "corrected");
    await dialog.onAnswer(ordinaryQuestion, answer);
    assert.deepEqual(attempts, ["exists", "stored"]);
    const entries = (await library.list()).entries;
    assert.equal(entries.length, 3);
    assert.ok(
      entries.some(
        (entry) => entry.name === "corrected" && entry.origin === "saved",
      ),
    );
  });
});

test("a pending write keeps the save form active through a failure and a queued update", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const writing = deferred();
    const release = deferred();
    let writes = 0;
    const { lifecycle, shown } = pendingSavePage(library, offer);
    const dialog = createRoundSaveDialog({
      prompt: lifecycle.prompt,
      library: {
        async put() {
          writes++;
          writing.resolve();
          await release.promise;
          throw new Error("write failed");
        },
      },
    });
    const pending = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
    await shown;
    const submit = lifecycle.actions[SAVE_QUESTION_ACTION];
    const first = submit(ordinarySave("retry"));
    await writing.promise;
    const duplicate = submit(ordinarySave("duplicate"));
    const update = lifecycle.presentUpdate();
    const whileWriting = await lifecycle.page();
    release.resolve();
    assert.match(whileWriting, /save-question-answer/);
    assert.doesNotMatch(whileWriting, /The belt was saved/);
    const retry = await first;
    assert.deepEqual(await duplicate, retry);
    assert.equal(writes, 1);
    assert.match(retry.main, /writing to the library failed/);
    assert.match(retry.main, /save-question-answer/);
    assert.match(retry.main, /value="retry"/);

    const dismissed = await submit({
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
    });
    assert.match(dismissed.main, /update-belt-answer/);
    assert.deepEqual(await pending, { choice: "not-now" });
    await lifecycle.actions[UPDATE_BELT_ACTION](action("not-now"));
    assert.deepEqual(await update, { status: "not-saved" });
  });
});

test("only a settled opt-out turns off save questions", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    for (const valid of [false, true]) {
      const { lifecycle, shown } = pendingSavePage(library, offer);
      const dialog = createRoundSaveDialog({
        library,
        prompt: lifecycle.prompt,
      });
      const pending = dialog.present(ordinaryQuestion, ordinaryEligibleItems);
      await shown;
      const response = await lifecycle.actions[SAVE_QUESTION_ACTION]({
        action: valid ? [SAVE_QUESTION_ACTION] : [],
        choice: ["never-in-project"],
      });
      assert.deepEqual(await pending, {
        choice: valid ? "never-in-project" : "not-now",
      });
      assert.match(
        response.main,
        valid ? /turned off for this project/ : /Nothing was saved/,
      );
      assert.doesNotMatch(response.main, /save-question-answer/);
    }
    assert.equal((await library.list()).entries.length, 1);
  });
});

test("a pending save question stays answerable while an update waits", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const promptShown = deferred();
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt() {
        promptShown.resolve();
        return new Promise(() => {});
      },
    });

    const saveView = saveQuestionView(ordinaryQuestion);
    const queuedSave = lifecycle.prompt(
      saveView,
      ordinaryQuestion,
      ordinaryEligibleItems,
    );
    await promptShown.promise;

    const updatePromise = lifecycle.presentUpdate();
    const answer = {
      action: ["save-question-answer"],
      choice: ["not-now"],
    };
    const saveResponse =
      await lifecycle.actions["save-question-answer"](answer);
    assert.match(
      saveResponse.main,
      new RegExp(`value="${UPDATE_BELT_ACTION}"`),
    );
    assert.deepEqual(await queuedSave, answer);

    await waitForOffer(lifecycle);
    const updateResponse = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("not-now"),
    );
    assert.match(updateResponse.main, /Nothing was saved/);
    assert.deepEqual(await updatePromise, { status: "not-saved" });
  });
});

test("the first offer checks the original after waiting behind a save question", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    let replacements = 0;
    const { lifecycle, shown } = pendingSavePage(
      {
        ...library,
        replaceIfUnchanged(...args) {
          replacements++;
          return library.replaceIfUnchanged(...args);
        },
      },
      offer,
    );
    const ask = () =>
      lifecycle.prompt(
        saveQuestionView(ordinaryQuestion),
        ordinaryQuestion,
        ordinaryEligibleItems,
      );
    const dismiss = () =>
      lifecycle.actions[SAVE_QUESTION_ACTION]({
        action: [SAVE_QUESTION_ACTION],
        choice: ["not-now"],
      });

    const firstSave = ask();
    await shown;
    const update = lifecycle.presentUpdate();
    const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
    assert.equal(
      (await library.put(newer, entry.origin, { replace: true })).status,
      "stored",
    );
    const offerPage = await dismiss();
    await firstSave;
    assert.match(offerPage.main, /value="update"[^>]*disabled/);
    assert.doesNotMatch(offerPage.main, /1\.3\.0/);
    assert.match(offerPage.main, /value="save-as-new"/);
    assert.doesNotMatch(offerPage.main, /value="save-as-new"[^>]*disabled/);

    const nextSave = ask();
    const response = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("update"),
    );
    assert.deepEqual(await update, { status: "changed" });
    assert.equal(replacements, 0);
    assert.match(response.main, /save-question-answer/);
    assert.match(response.main, /changed during review/i);
    assert.match(response.announcement, /changed during review/i);
    assert.equal((await library.get(entry.id)).text, newer);
    await dismiss();
    await nextSave;
  });
});

test("closing resolves a pending save question and unblocks later prompts", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const promptShown = deferred();
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      savePrompt() {
        promptShown.resolve();
        return new Promise(() => {});
      },
    });

    const queuedSave = lifecycle.prompt(
      saveQuestionView(ordinaryQuestion),
      ordinaryQuestion,
      ordinaryEligibleItems,
    );
    await promptShown.promise;

    lifecycle.close();
    assert.equal(await queuedSave, null);
    assert.equal(
      await lifecycle.prompt(
        saveQuestionView(ordinaryQuestion),
        ordinaryQuestion,
        ordinaryEligibleItems,
      ),
      null,
    );
  });
});

test("serializes repeated update presentations and keeps the next offer answerable", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt() {
        return undefined;
      },
    });

    const first = lifecycle.presentUpdate();
    const second = lifecycle.presentUpdate();
    const picker = await openPicker(lifecycle);

    await picker.click("Not now");
    assert.deepEqual(await first, { status: "not-saved" });

    await picker.click("Continue");
    assert.match(picker.main.innerHTML, /update-belt-answer/);
    await picker.click("Update belt");
    assert.match(picker.main.innerHTML, /1\.3\.0/);
    assert.deepEqual(await second, {
      status: "updated",
      name: "sample-belt",
      version: "1.3.0",
    });
  });
});

test("a corrected first offer does not consume the queued second offer", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const promptShown = deferred();
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt() {
        promptShown.resolve();
        return new Promise(() => {});
      },
    });

    const first = lifecycle.presentUpdate();
    const second = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const queuedSave = lifecycle.prompt(
      saveQuestionView(ordinaryQuestion),
      ordinaryQuestion,
      ordinaryEligibleItems,
    );

    const takenName = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("save-as-new", "invalid/name"),
    );
    assert.match(takenName.main, /invalid/i);
    assert.match(takenName.main, new RegExp(`value="${UPDATE_BELT_ACTION}"`));

    await lifecycle.actions[UPDATE_BELT_ACTION](action("not-now"));
    assert.deepEqual(await first, { status: "not-saved" });
    await promptShown.promise;

    const saveResponse = await lifecycle.actions["save-question-answer"]({
      action: ["save-question-answer"],
      choice: ["not-now"],
    });
    assert.match(
      saveResponse.main,
      new RegExp(`value="${UPDATE_BELT_ACTION}"`),
    );
    assert.deepEqual(await queuedSave, {
      action: ["save-question-answer"],
      choice: ["not-now"],
    });

    await lifecycle.actions[UPDATE_BELT_ACTION](action("not-now"));
    assert.deepEqual(await second, { status: "not-saved" });
  });
});

test("save as new preserves the original copy and stores the new copy in temporary storage", async () => {
  await withTempLibrary(async ({ library, entry, offer, initialText }) => {
    const promptShown = deferred();
    const promptAnswer = deferred();

    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt() {
        promptShown.resolve();
        return promptAnswer.promise;
      },
    });

    const updatePromise = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const queuedSave = lifecycle.prompt(
      saveQuestionView(ordinaryQuestion),
      ordinaryQuestion,
      ordinaryEligibleItems,
    );

    const submit = lifecycle.actions[UPDATE_BELT_ACTION];
    const invalid = await submit(action("save-as-new", "invalid/name"));
    assert.match(invalid.main, /invalid\/name/);
    assert.match(invalid.main, new RegExp(`value="${UPDATE_BELT_ACTION}"`));

    const savedView = await submit(action("save-as-new", "sample-copy"));
    const outcome = await updatePromise;
    assert.deepEqual(outcome, {
      status: "saved",
      name: "sample-copy",
      version: "1.0.0",
    });
    assert.match(savedView.main, /sample-copy/);
    assert.match(savedView.main, /1\.0\.0/);

    await promptShown.promise;
    const nextHtml = await lifecycle.page();
    assert.match(nextHtml, /sample-copy/);
    assert.match(nextHtml, /1\.0\.0/);
    assert.match(nextHtml, /save-question-answer/);

    // Late repeated click while the next form is visible has no effect.
    assert.equal(
      lifecycle.handleAction(action("save-as-new", "second-copy")),
      false,
    );
    const late = await submit(action("save-as-new", "second-copy"));
    assert.match(late.main, /save-question-answer/);

    // Inspect both library copies in temporary storage.
    const listing = await library.list();
    assert.equal(listing.unreadable.length, 0);
    assert.equal(listing.entries.length, 2);

    const originalCopy = await library.get(entry.id);
    assert.ok(originalCopy);
    assert.equal(originalCopy.name, "sample-belt");
    assert.equal(originalCopy.version, "1.2.3");
    assert.equal(originalCopy.text, initialText);

    const copyMeta = listing.entries.find(
      (item) => item.name === "sample-copy",
    );
    assert.ok(copyMeta);
    const newCopy = await library.get(copyMeta.id);
    assert.ok(newCopy);
    assert.equal(newCopy.name, "sample-copy");
    assert.equal(newCopy.version, "1.0.0");
    assert.equal(newCopy.origin, "saved");
    const parsedCopy = readBelt(newCopy.text, "local");
    assert.equal(parsedCopy.ok, true);
    assert.equal(parsedCopy.belt.items.length, 2);

    promptAnswer.resolve({ choice: ["not-now"] });
    assert.deepEqual(await queuedSave, { choice: ["not-now"] });
  });
});

test("closing after a committed copy cannot turn its confirmation into a failure", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const stored = deferred();
    const release = deferred();
    let committed = false;
    let readsAfterSave = 0;
    const { lifecycle } = pendingSavePage(
      {
        ...library,
        async put(...args) {
          const result = await library.put(...args);
          committed = result.status === "stored";
          stored.resolve(result);
          return result;
        },
        async get(id) {
          if (committed) {
            readsAfterSave++;
            await release.promise;
          }
          return library.get(id);
        },
      },
      offer,
    );
    const update = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const response = lifecycle.actions[UPDATE_BELT_ACTION](
      action("save-as-new", "new"),
    );
    const result = await stored.promise;
    assert.equal(result.status, "stored");
    const copy = await library.get(result.entry.id);
    assert.equal(copy.name, "new");
    assert.equal(copy.version, "1.0.0");
    lifecycle.close();
    release.resolve();
    const confirmation = await response;
    assert.deepEqual(await update, {
      status: "saved",
      name: copy.name,
      version: copy.version,
    });
    assert.match(confirmation.main, /new&quot; was saved as version 1\.0\.0/);
    assert.match(
      confirmation.announcement,
      /"new" was saved as version 1\.0\.0/,
    );
    assert.equal(readsAfterSave, 0);
    assert.match(
      await lifecycle.page(),
      /new&quot; was saved as version 1\.0\.0/,
    );
  });
});

test("closing before the bridge starts a write leaves the library unchanged", async () => {
  await withTempLibrary(async ({ library, offer }) => {
    const { lifecycle } = pendingSavePage(library, offer);
    const update = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const response = lifecycle.actions[UPDATE_BELT_ACTION](
      action("save-as-new", "new"),
    );
    lifecycle.close();
    assert.equal((await update).status, "not-saved");
    assert.match((await response).main, /Nothing was saved/);
    assert.equal((await library.list()).entries.length, 1);
  });
});

for (const [method, choice, status, message] of [
  ["put", "save-as-new", "saved", /"new" was saved as version 1\.0\.0/],
  [
    "replaceIfUnchanged",
    "update",
    "updated",
    /"sample-belt" was updated to version 1\.3\.0/,
  ],
]) {
  test(`a failed ${method} is visible and announced alongside the queued save question`, async () => {
    await withTempLibrary(async ({ library, offer }) => {
      const failure = new Error("internal write details");
      const { lifecycle } = pendingSavePage(
        {
          ...library,
          async [method]() {
            throw failure;
          },
        },
        offer,
      );
      const rejected = assert.rejects(lifecycle.presentUpdate(), failure);
      await waitForOffer(lifecycle);
      const question = lifecycle.prompt(
        saveQuestionView(ordinaryQuestion),
        ordinaryQuestion,
        ordinaryEligibleItems,
      );

      const response = await lifecycle.actions[UPDATE_BELT_ACTION](
        action(choice, "new"),
      );
      await rejected;
      assert.match(response.main, /save-question-answer/);
      assert.match(response.main, /The update offer could not be completed\./);
      assert.equal(
        response.announcement,
        "The update offer could not be completed.",
      );
      assert.doesNotMatch(
        response.main,
        /internal write details|update-belt-answer/,
      );
      assert.ok((await lifecycle.page()).includes(response.main));
      const answer = { action: [SAVE_QUESTION_ACTION], choice: ["not-now"] };
      const shown = await lifecycle.actions[SAVE_QUESTION_ACTION](answer);
      assert.deepEqual(await question, answer);
      assert.doesNotMatch(shown.main, /could not be completed|<form/);
    });
  });

  test(`closing waits for an unfinished ${method} before reporting the outcome`, async () => {
    await withTempLibrary(async ({ library, offer }) => {
      const started = deferred();
      const release = deferred();
      const { lifecycle } = pendingSavePage(
        {
          ...library,
          async [method](...args) {
            started.resolve();
            await release.promise;
            return library[method](...args);
          },
        },
        offer,
      );
      const update = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      const response = lifecycle.actions[UPDATE_BELT_ACTION](
        action(choice, "new"),
      );
      await started.promise;
      lifecycle.close();
      try {
        assert.match(await lifecycle.page(), /Saving the belt/);
        const early = await Promise.race([
          update,
          response,
          new Promise((resolve) => setImmediate(resolve)),
        ]);
        assert.equal(early, undefined);
      } finally {
        release.resolve();
      }
      assert.equal((await update).status, status);
      assert.match((await response).announcement, message);
    });
  });

  test(`closing as ${method} returns a stored result confirms the pending action`, async () => {
    await withTempLibrary(async ({ library, offer }) => {
      const committed = deferred();
      const { lifecycle } = pendingSavePage(
        {
          ...library,
          async [method](...args) {
            const result = await library[method](...args);
            committed.resolve(result);
            return result;
          },
        },
        offer,
      );
      const update = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      const response = lifecycle.actions[UPDATE_BELT_ACTION](
        action(choice, "new"),
      );
      assert.equal((await committed.promise).status, "stored");
      lifecycle.close();
      const confirmation = await response;
      assert.equal((await update).status, status);
      assert.match(confirmation.announcement, message);
      assert.doesNotMatch(confirmation.main, /Nothing was saved/);
    });
  });
}

test("conflict returns to the queued save question without overwriting a newer base", async () => {
  await withTempLibrary(async ({ library, entry, offer, initialText }) => {
    const newerBelt = {
      ...originalBelt,
      version: "2.0.0",
      items: [...originalBelt.items, newerSkill],
    };
    const newerText = JSON.stringify(newerBelt, null, 2);
    const replaced = await library.replaceIfUnchanged(
      entry.id,
      initialText,
      newerText,
      entry.origin,
    );
    assert.equal(replaced.status, "stored");

    const promptShown = deferred();
    const promptAnswer = deferred();
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      async savePrompt() {
        promptShown.resolve();
        return promptAnswer.promise;
      },
    });

    const updatePromise = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const queuedSave = lifecycle.prompt(
      saveQuestionView(ordinaryQuestion),
      ordinaryQuestion,
      ordinaryEligibleItems,
    );

    const conflictView = await lifecycle.actions[UPDATE_BELT_ACTION](
      action("update"),
    );
    const outcome = await updatePromise;
    assert.deepEqual(outcome, { status: "changed" });
    assert.match(conflictView.main, /changed during review/i);

    await promptShown.promise;
    const nextHtml = await lifecycle.page();
    assert.match(nextHtml, /changed during review/i);
    assert.match(nextHtml, /save-question-answer/);

    // Late repeated update click does not overwrite the newer base or answer the next prompt.
    assert.equal(lifecycle.handleAction(action("update")), false);
    const late = await lifecycle.actions[UPDATE_BELT_ACTION](action("update"));
    assert.match(late.main, /save-question-answer/);

    const storedAfter = await library.get(entry.id);
    assert.ok(storedAfter);
    assert.equal(storedAfter.text, newerText);
    assert.equal(storedAfter.version, "2.0.0");

    promptAnswer.resolve({ choice: ["save"] });
    assert.deepEqual(await queuedSave, { choice: ["save"] });
  });
});

test("cancelling with not-now and closing skip unwanted writes", async (t) => {
  await t.test(
    "not-now releases the page to the queued save prompt",
    async () => {
      await withTempLibrary(async ({ library, entry, offer, initialText }) => {
        const promptShown = deferred();
        const promptAnswer = deferred();

        const lifecycle = createUpdateOfferPageLifecycle({
          offer,
          belt: originalBelt,
          library,
          async savePrompt() {
            promptShown.resolve();
            return promptAnswer.promise;
          },
        });

        const updatePromise = lifecycle.presentUpdate();
        await waitForOffer(lifecycle);
        const dialog = createRoundSaveDialog({
          library,
          prompt: lifecycle.prompt,
        });
        const queuedSave = dialog.present(
          ordinaryQuestion,
          ordinaryEligibleItems,
        );

        const cancelled = await lifecycle.actions[UPDATE_BELT_ACTION](
          action("not-now"),
        );
        assert.deepEqual(await updatePromise, { status: "not-saved" });
        assert.match(cancelled.main, /Nothing was saved/);

        await promptShown.promise;
        assert.equal(lifecycle.handleAction(action("update")), false);
        const stored = await library.get(entry.id);
        assert.ok(stored);
        assert.equal(stored.text, initialText);

        promptAnswer.resolve({
          action: [SAVE_QUESTION_ACTION],
          choice: ["not-now"],
        });
        assert.deepEqual(await queuedSave, { choice: "not-now" });
        assert.match(await lifecycle.page(), /Nothing was saved/);
      });
    },
  );

  await t.test(
    "close skips queued prompts and rejects late actions",
    async () => {
      await withTempLibrary(async ({ library, entry, offer, initialText }) => {
        let savePromptCalls = 0;
        const lifecycle = createUpdateOfferPageLifecycle({
          offer,
          belt: originalBelt,
          library,
          savePrompt() {
            savePromptCalls += 1;
            return null;
          },
        });

        const updatePromise = lifecycle.presentUpdate();
        await waitForOffer(lifecycle);
        const queuedSave = lifecycle.prompt(
          saveQuestionView(ordinaryQuestion),
          ordinaryQuestion,
          ordinaryEligibleItems,
        );

        lifecycle.close();
        assert.deepEqual(await updatePromise, { status: "not-saved" });
        assert.equal(await queuedSave, null);
        assert.equal(savePromptCalls, 0);
        assert.equal(lifecycle.handleAction(action("update")), false);
        assert.match(await lifecycle.page(), /Nothing was saved/);
        assert.equal((await library.get(entry.id))?.text, initialText);
      });
    },
  );
});

test("simultaneous update clicks only deliver one action", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      savePrompt: () => null,
    });

    const updatePromise = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const submit = lifecycle.actions[UPDATE_BELT_ACTION];
    const [first, second] = await Promise.all([
      submit(action("update")),
      submit(action("save-as-new", "should-not-exist")),
    ]);
    assert.equal(second.main, first.main);
    assert.deepEqual(await updatePromise, {
      status: "updated",
      name: "sample-belt",
      version: "1.3.0",
    });

    const listing = await library.list();
    assert.equal(listing.entries.length, 1);
    assert.equal((await library.get(entry.id))?.version, "1.3.0");
  });
});

for (const status of ["updated", "changed"]) {
  test(`a queued presentation cannot reuse an offer after ${status}`, async () => {
    await withTempLibrary(async ({ library, entry, offer }) => {
      let replacements = 0;
      const lifecycle = createUpdateOfferPageLifecycle({
        offer,
        belt: originalBelt,
        library: {
          ...library,
          replaceIfUnchanged(...args) {
            replacements++;
            return library.replaceIfUnchanged(...args);
          },
        },
        savePrompt: () => null,
      });
      const first = lifecycle.presentUpdate();
      const second = lifecycle.presentUpdate();
      await waitForOffer(lifecycle);
      if (status === "changed") {
        const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
        assert.equal(
          (await library.put(newer, entry.origin, { replace: true })).status,
          "stored",
        );
      }
      const submit = lifecycle.actions[UPDATE_BELT_ACTION];
      await submit(action("update"));
      assert.equal((await first).status, status);
      const current = await library.get(entry.id);
      assert.equal(current.version, status === "updated" ? "1.3.0" : "4.0.0");

      await waitForOffer(lifecycle);
      const page = await lifecycle.page();
      assert.match(page, /value="update"[^>]*disabled/);
      assert.match(page, /fresh offer/i);
      assert.doesNotMatch(page, /1\.3\.0/);
      assert.doesNotMatch(page, /value="save-as-new"[^>]*disabled/);

      const retry = await submit(action("save-as-new", "bad name"));
      assert.match(retry.main, /value="update"[^>]*disabled/);
      assert.doesNotMatch(retry.main, /1\.3\.0/);
      await submit(action("update"));
      assert.deepEqual(await second, { status: "changed" });
      assert.equal(replacements, 1);
      assert.deepEqual(await library.get(entry.id), current);
    });
  });
}

test("a queued presentation rechecks the original after a dismissal", async () => {
  await withTempLibrary(async ({ library, entry, offer }) => {
    const lifecycle = createUpdateOfferPageLifecycle({
      offer,
      belt: originalBelt,
      library,
      savePrompt: () => null,
    });
    const first = lifecycle.presentUpdate();
    const second = lifecycle.presentUpdate();
    await waitForOffer(lifecycle);
    const newer = JSON.stringify({ ...originalBelt, version: "4.0.0" });
    await library.put(newer, entry.origin, { replace: true });
    const submit = lifecycle.actions[UPDATE_BELT_ACTION];
    await submit(action("not-now"));
    assert.equal((await first).status, "not-saved");
    await waitForOffer(lifecycle);
    const page = await lifecycle.page();
    assert.match(page, /value="update"[^>]*disabled/);
    assert.doesNotMatch(page, /1\.3\.0/);
    await submit(action("save-as-new", "copy"));
    assert.equal((await second).status, "saved");
    assert.equal((await library.get(entry.id)).text, newer);
  });
});
