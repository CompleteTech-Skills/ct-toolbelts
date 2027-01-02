import assert from "node:assert/strict";
import test from "node:test";
import {
  accessibilityProblems,
  contrastRatio,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";
import {
  el,
  PICKER_COLOURS,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  mayShowReminder,
  readReminderAnswer,
  repoPage,
  starReminderView,
} from "../packages/picker/src/star-reminder-view.ts";

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function appendValue(values, name, value) {
  values[name] = [...(values[name] ?? []), value];
}

function readFormValues(
  view,
  form,
  { overrides = {}, includeCheckboxValues = [] } = {},
) {
  const values = {};
  const formId = typeof form.attrs.id === "string" ? form.attrs.id : undefined;

  const controls = [
    ...findElements(form.children, (node) =>
      ["input", "select"].includes(node.tag.toLowerCase()),
    ),
    ...(formId === undefined
      ? []
      : findElements(
          view.body,
          (node) =>
            ["input", "select"].includes(node.tag.toLowerCase()) &&
            node.attrs.form === formId,
        )),
  ];

  const seen = new Set();
  for (const control of controls) {
    if (seen.has(control)) continue;
    seen.add(control);
    const name = control.attrs.name;
    if (typeof name !== "string" || name === "") continue;

    if (Object.hasOwn(overrides, name)) {
      continue;
    }

    const tag = control.tag.toLowerCase();
    if (tag === "select") {
      const options = findElements(
        control.children,
        (node) => node.tag.toLowerCase() === "option",
      );
      const selected =
        options.find((option) => option.attrs.selected === true) ?? options[0];
      if (selected && typeof selected.attrs.value === "string") {
        appendValue(values, name, selected.attrs.value);
      }
      continue;
    }

    const type =
      typeof control.attrs.type === "string"
        ? control.attrs.type.toLowerCase()
        : "text";
    const value =
      typeof control.attrs.value === "string" ? control.attrs.value : "";

    if (type === "checkbox" || type === "radio") {
      if (
        control.attrs.checked === true ||
        includeCheckboxValues.includes(value)
      ) {
        appendValue(values, name, value);
      }
      continue;
    }

    appendValue(values, name, value);
  }

  for (const [name, list] of Object.entries(overrides)) {
    if (list !== undefined) {
      values[name] = [...list];
    }
  }

  return values;
}

function findFormByButtonText(view, text) {
  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag.toLowerCase() === "button" && textOf(node) === text,
      ).length > 0,
  );
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function assertAccessibleReminderView(view, message, step) {
  const problems = accessibilityProblems(view);
  assert.deepEqual(problems, [], `${step}: expected no accessibility problems`);
  assert.equal(
    view.announcement,
    null,
    `${step}: nonblocking reminder must not hijack the live region`,
  );

  const ids = new Set();
  for (const node of findElements(
    view.body,
    (element) => typeof element.attrs.id === "string",
  )) {
    const id = node.attrs.id;
    assert.equal(ids.has(id), false, `${step}: duplicate id ${id}`);
    ids.add(id);
  }

  const page = renderPage(view);
  assert.match(page, /<h1 tabindex="-1"[^>]*>Star on GitHub<\/h1>/);
  assert.match(
    page,
    /<div id="announcement" aria-live="polite" aria-atomic="true">/,
  );

  const update = renderUpdate(view);
  assert.equal(update.title, "Star on GitHub");
  assert.equal(update.announcement, null);
  assert.doesNotMatch(
    update.main,
    /\sstyle=/i,
    `${step}: reminder must not rely on inline styles`,
  );

  // Reading order in the DOM tree: text paragraph, disclosure paragraph, repo link, Not now form, Don't ask again form.
  assert.equal(view.body.length, 5, `${step}: expected 5 top-level nodes`);
  const [textNode, disclosureNode, linkNode, notNowForm, neverForm] = view.body;

  assert.equal(textNode.tag, "p");
  assert.equal(textOf(textNode), message.text);

  assert.equal(disclosureNode.tag, "p");
  assert.ok(
    textOf(disclosureNode).includes(`Repository: ${message.repo}.`),
    `${step}: disclosure must name the repository`,
  );
  assert.match(textOf(disclosureNode), /Opens separately in a new tab\./);

  // Accessible name and safe link attributes (never followed).
  const expectedHref = repoPage(message.repo);
  assert.equal(linkNode.tag, "a");
  assert.equal(linkNode.attrs.href, expectedHref);
  assert.equal(textOf(linkNode), `Star ${message.repo} on GitHub`);
  assert.equal(
    linkNode.attrs["aria-label"],
    `Star ${message.repo} on GitHub (opens in a new tab)`,
  );

  const linkIndex = update.main.indexOf(`href="${escapeHtml(expectedHref)}"`);
  const notNowIndex = update.main.indexOf("Not now");
  const neverIndex = update.main.indexOf("Don&#39;t ask again");
  const textIndex = update.main.indexOf(escapeHtml(message.text));
  const disclosureIndex = update.main.indexOf(
    `<code>${escapeHtml(message.repo)}</code>`,
  );

  assert.ok(
    textIndex > -1 &&
      textIndex < disclosureIndex &&
      disclosureIndex < linkIndex &&
      linkIndex < notNowIndex &&
      notNowIndex < neverIndex,
    `${step}: rendered reading order must follow text -> disclosure -> link -> Not now -> Don't ask again`,
  );
  assert.match(update.main, /rel="noopener noreferrer"/);
  assert.match(update.main, /target="_blank"/);

  // Both dismissal forms must be native submit forms with clear button names and no positive/negative tabindex.
  for (const [label, form, expectedAction, expectedAnswer] of [
    ["Not now", notNowForm, "reminder-not-now", "not-now"],
    ["Don't ask again", neverForm, "reminder-never", "never"],
  ]) {
    assert.equal(form.tag, "form", `${step}: ${label} must be a form`);
    assert.equal(
      findFormByButtonText(view, label),
      form,
      `${step}: ${label} form must be reachable by button text`,
    );
    const buttons = findElements(
      form.children,
      (node) => node.tag.toLowerCase() === "button",
    );
    assert.equal(buttons.length, 1, `${step}: ${label} must have one button`);
    assert.equal(buttons[0].attrs.type, "submit");
    assert.equal(textOf(buttons[0]), label);
    assert.equal(
      buttons[0].attrs.tabindex,
      undefined,
      `${step}: ${label} button should stay in natural tab order`,
    );

    const values = readFormValues(view, form);
    assert.deepEqual(values, {
      action: [expectedAction],
      message: [message.id],
      answer: [expectedAnswer],
    });
  }

  return { update, linkNode, notNowForm, neverForm };
}

function createScriptHarness({
  initialTitle,
  initialMain,
  initialAnnouncement = "",
  handleSubmit,
}) {
  const focusCalls = [];
  const fetchCalls = [];
  const followCalls = [];

  class FakeHTMLElement {
    constructor(props = {}) {
      this.id = props.id ?? "";
      this.disabled = Boolean(props.disabled);
      this.hidden = Boolean(props.hidden);
      this.isConnected = props.isConnected ?? true;
      this.attributes = new Map(Object.entries(props.attributes ?? {}));
      this._values = props.values ?? {};
      this.focused = false;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    matches(selector) {
      if (selector === ":disabled") {
        return this.disabled || this.attributes.has("disabled");
      }
      return false;
    }
    closest(selector) {
      if (
        this.hidden &&
        selector.includes("[hidden]") &&
        selector.includes("[inert]")
      ) {
        return {};
      }
      return null;
    }
    focus() {
      focusCalls.push(this.id || "element");
      this.focused = true;
      document.activeElement = this;
    }
  }

  class FakeHTMLFormElement extends FakeHTMLElement {}

  class FakeFormData {
    constructor(form) {
      this.entriesList = [];
      for (const [name, list] of Object.entries(form._values)) {
        for (const value of list) {
          this.entriesList.push([name, value]);
        }
      }
    }
    [Symbol.iterator]() {
      return this.entriesList[Symbol.iterator]();
    }
  }

  const heading = new FakeHTMLElement({
    id: "page-heading",
    attributes: { tabindex: "-1" },
  });
  heading.textContent = initialTitle;
  const main = { innerHTML: initialMain };
  const announcement = { textContent: initialAnnouncement, dir: "auto" };
  let byId = {};

  const document = {
    title: initialTitle,
    activeElement: null,
    listeners: new Map(),
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return Object.hasOwn(byId, id) ? byId[id] : null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };

  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init });
    const params = new URLSearchParams(init.body);
    const values = {};
    for (const [name, value] of params.entries()) {
      appendValue(values, name, value);
    }
    const next = await handleSubmit(values);
    byId = next.elementsById ?? {};
    return {
      ok: true,
      json: async () => next.update,
    };
  };

  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, FakeHTMLFormElement, FakeHTMLElement, FakeFormData, fetchImpl);

  const submitForm = async (formValues, { buttonId = "" } = {}) => {
    const activeButton = new FakeHTMLElement({ id: buttonId });
    document.activeElement = activeButton;
    const form = new FakeHTMLFormElement({
      id: "reminder-form",
      values: formValues,
    });
    const submitListener = document.listeners.get("submit");
    assert.equal(typeof submitListener, "function");
    await submitListener({
      target: form,
      submitter: activeButton,
      preventDefault() {},
    });
  };

  return {
    FakeHTMLElement,
    document,
    heading,
    main,
    announcement,
    focusCalls,
    fetchCalls,
    followCalls,
    submitForm,
  };
}

function createFakeAdapter() {
  const listeners = new Set();
  const adapter = {
    agent: "codex",
    openPicker: {
      supported: true,
      async use() {
        return "opened";
      },
    },
    contextSize: { supported: false, reason: "unused" },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    pinning: { supported: false, reason: "unused" },
    reload: { supported: false, reason: "unused" },
    presence: {
      supported: true,
      use() {
        return "present";
      },
    },
  };
  return {
    adapter,
    emitRoundEnd(sessionId) {
      for (const listener of listeners) {
        listener({ sessionId });
      }
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeUnderlyingView(title, announcement) {
  return {
    title,
    body: [
      el("p", {}, "Saved synthetic search results remain available."),
      el(
        "form",
        {},
        el("button", { type: "submit", id: "resume-search" }, "Resume search"),
      ),
    ],
    announcement,
  };
}

function extractCssProperty(selector, property) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = PICKER_STYLE.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(rule, `expected CSS rule for ${selector}`);
  const declaration = rule[1].match(
    new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`),
  );
  assert.ok(declaration, `expected ${property} in ${selector}`);
  return declaration[1].trim();
}

test("reminder palette and actual picker stylesheet controls meet WCAG 2.2 AA contrast", () => {
  const palette = new Map(PICKER_COLOURS.map((entry) => [entry.name, entry]));
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      `colour token ${colour.name} must meet ${colour.use} contrast`,
    );
  }

  const rootBg = extractCssProperty(":root", "background");
  const rootFg = extractCssProperty(":root", "color");
  const linkFg = extractCssProperty("a", "color");
  const buttonFg = extractCssProperty("button", "color");
  const buttonBg = extractCssProperty("button", "background");
  const focusOutline = extractCssProperty(":focus-visible", "outline");
  const focusHex = focusOutline.match(/#[0-9a-f]{6}/i)?.[0];

  assert.equal(rootFg, palette.get("text").foreground);
  assert.equal(rootBg, palette.get("text").background);
  assert.equal(linkFg, palette.get("link").foreground);
  assert.equal(buttonFg, palette.get("button").foreground);
  assert.equal(buttonBg, palette.get("button").background);
  assert.ok(focusHex, "focus-visible outline must specify a hex colour");

  assert.ok(contrastRatio(rootFg, rootBg) >= 4.5);
  assert.ok(contrastRatio(linkFg, rootBg) >= 4.5);
  assert.ok(contrastRatio(buttonFg, buttonBg) >= 4.5);
  assert.ok(contrastRatio(focusHex, rootBg) >= 3);
  assert.doesNotMatch(PICKER_STYLE, /outline\s*:\s*none\b/i);
});

test("keyboard dismissal journey preserves reading order, message identity, and focus recovery", async () => {
  const longAuthor = `synthetic-author-organization-${"a".repeat(28)}.team_1`;
  const longRepo = `very-long-toolkit-repository-${"b".repeat(40)}-v2.0`;
  const firstMessage = {
    id: `reminder-first-"quoted"&<tag>'id'`,
    text: `Thank you for trying ${longAuthor}'s work! Questions, fixes, or feedback? Consider starring—no pressure.`,
    repo: `${longAuthor}/${longRepo}`,
  };
  const laterMessage = {
    id: "reminder-later-2:punct(ok)",
    text: "Different reminder: Tool Belts is maintained separately; you can star the project repo if helpful.",
    repo: "CompleteTech-Skills/ct-toolbelts",
  };

  assert.equal(
    mayShowReminder(firstMessage, {
      agentWorking: false,
      presence: "present",
      turnedOff: false,
    }),
    true,
  );
  assert.equal(
    mayShowReminder(laterMessage, {
      agentWorking: false,
      presence: "present",
      turnedOff: false,
    }),
    true,
  );

  // Set up offline picker return flow with two distinct reminders in sequence.
  const queue = [firstMessage, laterMessage];
  let currentIndex = 0;
  const notNowCalls = [];
  const neverCalls = [];
  const viewChanges = [];

  const { adapter, emitRoundEnd } = createFakeAdapter();
  const underlyingView = makeUnderlyingView(
    "Search belts",
    "Returned to search belts.",
  );

  const flow = startIdleReminderPickerReturn({
    adapter,
    sessionId: "synthetic-session-1",
    initialView: underlyingView,
    getMessage: () => queue[currentIndex] ?? null,
    isTurnedOff: () => neverCalls.length > 0,
    onViewChange(view, reason) {
      viewChanges.push({ title: view.title, reason });
    },
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
    },
  });

  try {
    assert.equal(flow.subscribed, true);

    // 1. Show first reminder (long author name + punctuation).
    emitRoundEnd("synthetic-session-1");
    await flushMicrotasks();
    assert.equal(flow.isReminderVisible(), true);

    const firstView = flow.currentView();
    const firstInspected = assertAccessibleReminderView(
      firstView,
      firstMessage,
      "first reminder",
    );

    // Stale/wrong message identity must be refused with no side effect.
    const wrongMessageValues = readFormValues(
      firstView,
      firstInspected.notNowForm,
      { overrides: { message: [laterMessage.id] } },
    );
    assert.equal(readReminderAnswer(wrongMessageValues, firstMessage), null);
    assert.equal(await flow.handleAnswer(wrongMessageValues), null);
    assert.equal(flow.isReminderVisible(), true);
    assert.deepEqual(notNowCalls, []);
    assert.deepEqual(neverCalls, []);

    // Exercise keyboard submit for "Not now" through PICKER_SCRIPT harness.
    const firstNotNowValues = readFormValues(
      firstView,
      firstInspected.notNowForm,
    );
    assert.equal(
      readReminderAnswer(firstNotNowValues, firstMessage),
      "not-now",
    );

    const firstHarness = createScriptHarness({
      initialTitle: firstView.title,
      initialMain: firstInspected.update.main,
      initialAnnouncement: "",
      async handleSubmit(submittedValues) {
        assert.equal(
          readReminderAnswer(submittedValues, firstMessage),
          "not-now",
        );
        const dismissal = await flow.handleAnswer(submittedValues);
        assert.ok(dismissal);
        assert.equal(dismissal.answer, "not-now");
        const resumed = renderUpdate(dismissal.view);
        return {
          update: resumed,
          elementsById: {
            "resume-search": new firstHarness.FakeHTMLElement({
              id: "resume-search",
            }),
          },
        };
      },
    });

    await firstHarness.submitForm(firstNotNowValues, {
      buttonId: "reminder-not-now-button",
    });

    // Reminder disappeared, focus recovered to h1, no link navigation occurred.
    assert.equal(flow.isReminderVisible(), false);
    assert.deepEqual(notNowCalls, [firstMessage.id]);
    assert.deepEqual(neverCalls, []);
    assert.equal(firstHarness.followCalls.length, 0);
    assert.equal(firstHarness.fetchCalls.length, 1);
    assert.equal(firstHarness.document.title, "Search belts");
    assert.equal(firstHarness.heading.textContent, "Search belts");
    assert.equal(firstHarness.document.activeElement, firstHarness.heading);
    assert.deepEqual(firstHarness.focusCalls, ["page-heading"]);
    assert.equal(
      firstHarness.announcement.textContent,
      "Returned to search belts.",
    );

    // 2. Show later reminder with different id, text, and repository.
    currentIndex = 1;
    emitRoundEnd("synthetic-session-1");
    await flushMicrotasks();
    assert.equal(flow.isReminderVisible(), true);

    const laterView = flow.currentView();
    const laterInspected = assertAccessibleReminderView(
      laterView,
      laterMessage,
      "later reminder",
    );
    assert.notEqual(
      firstInspected.update.main,
      laterInspected.update.main,
      "later reminder must render different content",
    );

    // Previous message's dismissal payload must be refused for the later reminder.
    assert.equal(readReminderAnswer(firstNotNowValues, laterMessage), null);
    assert.equal(await flow.handleAnswer(firstNotNowValues), null);
    assert.equal(flow.isReminderVisible(), true);
    assert.deepEqual(neverCalls, []);

    // Exercise keyboard submit for "Don't ask again" through PICKER_SCRIPT harness
    // (no button id, matching the real starReminderView markup).
    const laterNeverValues = readFormValues(
      laterView,
      laterInspected.neverForm,
    );
    assert.equal(readReminderAnswer(laterNeverValues, laterMessage), "never");

    const laterHarness = createScriptHarness({
      initialTitle: laterView.title,
      initialMain: laterInspected.update.main,
      initialAnnouncement: "",
      async handleSubmit(submittedValues) {
        assert.equal(
          readReminderAnswer(submittedValues, laterMessage),
          "never",
        );
        const dismissal = await flow.handleAnswer(submittedValues);
        assert.ok(dismissal);
        assert.equal(dismissal.answer, "never");
        const resumed = renderUpdate(dismissal.view);
        return {
          update: resumed,
          elementsById: {
            "resume-search": new laterHarness.FakeHTMLElement({
              id: "resume-search",
            }),
          },
        };
      },
    });

    await laterHarness.submitForm(laterNeverValues);

    assert.equal(flow.isReminderVisible(), false);
    assert.deepEqual(notNowCalls, [firstMessage.id]);
    assert.deepEqual(neverCalls, [laterMessage.id]);
    assert.equal(laterHarness.followCalls.length, 0);
    assert.equal(laterHarness.fetchCalls.length, 1);
    assert.equal(laterHarness.document.title, "Search belts");
    assert.equal(laterHarness.heading.textContent, "Search belts");
    assert.equal(laterHarness.document.activeElement, laterHarness.heading);
    assert.deepEqual(laterHarness.focusCalls, ["page-heading"]);
    assert.equal(
      laterHarness.announcement.textContent,
      "Returned to search belts.",
    );

    // Ensure the view change sequence stayed balanced.
    assert.deepEqual(viewChanges, [
      { title: "Star on GitHub", reason: "reminder-shown" },
      { title: "Search belts", reason: "reminder-dismissed" },
      { title: "Star on GitHub", reason: "reminder-shown" },
      { title: "Search belts", reason: "reminder-dismissed" },
    ]);
  } finally {
    await flow.dispose();
  }
});
