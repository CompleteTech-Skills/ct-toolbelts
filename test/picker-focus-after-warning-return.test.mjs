import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";
import {
  PICKER_SCRIPT,
  actionForm,
  el,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const selectedIds = ["tool-a", "skill-b"];
const itemDetails = {
  "tool-a": { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0" },
  "skill-b": { id: "skill-b", kind: "skill", name: "Beta", version: "2.0" },
};

function scoreFor(count) {
  return calculateLoadScore({
    items: Array.from({ length: count }, () => ({
      kind: "tool",
      tokens: 12_400,
      loaded: true,
    })),
    totalContext: 100_000,
    multiplier: 6,
  });
}

function selectionView(ids, announcement = null) {
  return {
    title: "Choose items",
    body: [
      el(
        "form",
        {},
        ...ids.flatMap((id) => [
          el(
            "label",
            {},
            itemDetails[id].name,
            el("input", {
              type: "checkbox",
              name: "item",
              value: id,
              checked: true,
              "aria-label": itemDetails[id].name,
            }),
          ),
        ]),
        el(
          "button",
          { id: "preview-selected", type: "submit" },
          "Preview selected items",
        ),
      ),
    ],
    announcement,
  };
}

function warningInput(ids) {
  return {
    proposal: {
      proposalId: "proposal-1",
      items: ids.map((id) => itemDetails[id]),
    },
    score: scoreFor(ids.length),
    options: { estimate: false, personPresent: true },
  };
}

function controlsFrom(html) {
  const controls = [];
  const labels = [...html.matchAll(/<label>([^<]*)<input\b([^>]*)><\/label>/g)];
  for (const [, label, attributes] of labels) {
    controls.push({
      tagName: "INPUT",
      isHTMLElement: true,
      id: "",
      label: label.trim(),
      type: "checkbox",
      value: /\bvalue="([^"]*)"/.exec(attributes)?.[1] ?? "",
      checked: /(?:^|\s)checked(?:\s|$)/.test(attributes),
      disabled: /(?:^|\s)disabled(?:\s|$)/.test(attributes),
      hidden: /(?:^|\s)hidden(?:\s|$)/.test(attributes),
      ariaHidden: /\baria-hidden="true"/.test(attributes),
      tabIndex: /\btabindex="(-?\d+)"/.exec(attributes)?.[1] ?? null,
      focus() {
        document.activeElement = this;
      },
    });
  }
  for (const [, attributes, label] of html.matchAll(
    /<button\b([^>]*)>([^<]*)<\/button>/g,
  )) {
    controls.push({
      tagName: "BUTTON",
      isHTMLElement: true,
      id: /\bid="([^"]*)"/.exec(attributes)?.[1] ?? "",
      label: label.trim(),
      type: "submit",
      disabled: /(?:^|\s)disabled(?:\s|$)/.test(attributes),
      hidden: /(?:^|\s)hidden(?:\s|$)/.test(attributes),
      ariaHidden: /\baria-hidden="true"/.test(attributes),
      tabIndex: /\btabindex="(-?\d+)"/.exec(attributes)?.[1] ?? null,
      focus() {
        document.activeElement = this;
      },
    });
  }
  return controls;
}

function focusableControls(controls) {
  return controls.filter(
    (control) =>
      !control.disabled &&
      !control.hidden &&
      !control.ariaHidden &&
      control.tabIndex !== "-1",
  );
}

function tabFrom(picker, control) {
  const focusable = focusableControls(picker.main.controls);
  const next = focusable[focusable.indexOf(control) + 1] ?? focusable[0];
  picker.document.activeElement = next ?? null;
  return next;
}

function makePicker(initialView, handle) {
  const heading = {
    tagName: "H1",
    isHTMLElement: true,
    id: "picker-heading",
    textContent: initialView.title,
    focus() {
      document.activeElement = this;
    },
  };
  const main = {
    controls: [],
    set innerHTML(value) {
      this.html = value;
      this.controls = controlsFrom(value);
    },
  };
  const announcement = { textContent: "" };
  const document = {
    title: initialView.title,
    activeElement: null,
    addEventListener(_type, listener) {
      this.submit = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      return main.controls.find((control) => control.id === id) ?? null;
    },
    querySelector(selector) {
      return selector === "h1" ? heading : null;
    },
  };
  class HTMLFormElement {}
  class HTMLElement {
    static [Symbol.hasInstance](value) {
      return value?.isHTMLElement === true;
    }
  }
  class FormData {
    constructor(form) {
      this.entries = Object.entries(form.values).flatMap(([key, values]) =>
        values.map((value) => [key, value]),
      );
    }
    [Symbol.iterator]() {
      return this.entries[Symbol.iterator]();
    }
  }
  const fetch = async (_url, request) => {
    const entries = [...request.body.entries()];
    const values = {};
    for (const [key, value] of entries) (values[key] ??= []).push(value);
    return {
      ok: true,
      async json() {
        return renderUpdate(await handle(values));
      },
    };
  };
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, HTMLFormElement, HTMLElement, FormData, fetch);
  main.innerHTML = renderUpdate(initialView).main;
  return {
    document,
    main,
    heading,
    announcement,
    createForm(values = {}) {
      const form = new HTMLFormElement();
      form.values = {
        ...values,
        item: main.controls
          .filter((control) => control.tagName === "INPUT" && control.checked)
          .map((control) => control.value),
      };
      return form;
    },
  };
}

async function submit(picker, control, values) {
  picker.document.activeElement = control;
  await picker.document.submit({
    target: picker.createForm(values),
    preventDefault() {},
    submitter: control,
  });
}

test("returning from strong warning restores keyboard selection and submits only checked items", async () => {
  const selection = selectionView(selectedIds);
  let currentInput = warningInput(selectedIds);
  let picker = makePicker(selection, async (values) => {
    if (values.action?.[0] === "pick-items") {
      currentInput = warningInput(values.item ?? []);
      return createWarningConfirmationReview(currentInput).view;
    }
    if (values.action?.[0] === RETURN_TO_SELECTION_ACTION) {
      const returned = readWarningConfirmationResponse(values, currentInput);
      assert.equal(returned.status, "return-to-selection");
      return selectionView(selectedIds, returned.view.announcement);
    }
    if (values.action?.[0] === CONFIRM_LOAD_WARNING_ACTION) {
      return createWarningConfirmationReview(currentInput).view;
    }
    return selectionView(values.item ?? []);
  });

  const preview = picker.main.controls.find(
    (control) => control.id === "preview-selected",
  );
  await submit(picker, preview, { action: ["pick-items"], item: selectedIds });
  assert.equal(picker.heading.textContent, "Load score review");
  assert.equal(picker.document.activeElement, picker.heading);
  assert.ok(
    picker.main.controls.some(
      (control) => control.label === "Confirm proposed load",
    ),
  );
  assert.ok(
    picker.main.controls.some(
      (control) => control.label === "Return to item selection",
    ),
  );

  const back = picker.main.controls.find(
    (control) => control.label === "Return to item selection",
  );
  await submit(picker, back, {
    action: [RETURN_TO_SELECTION_ACTION],
    proposalId: ["proposal-1"],
    proposalToken: [
      createWarningConfirmationReview(currentInput).proposalToken,
    ],
  });
  assert.equal(picker.heading.textContent, "Choose items");
  assert.equal(picker.document.activeElement, picker.heading);
  const restoredChoices = picker.main.controls.filter(
    (control) => control.tagName === "INPUT",
  );
  assert.deepEqual(
    restoredChoices.map((control) => control.label),
    ["Alpha", "Beta"],
  );
  assert.ok(
    restoredChoices.every(
      (control) =>
        control.checked &&
        !control.disabled &&
        !control.hidden &&
        !control.ariaHidden &&
        control.tabIndex !== "-1",
    ),
  );
  assert.equal(tabFrom(picker, picker.heading), restoredChoices[0]);
  assert.equal(picker.document.activeElement, restoredChoices[0]);
  assert.equal(tabFrom(picker, restoredChoices[0]), restoredChoices[1]);
  assert.equal(tabFrom(picker, restoredChoices[1]).id, "preview-selected");
  assert.equal(picker.document.activeElement.id, "preview-selected");
  assert.ok(
    picker.announcement.textContent.includes(
      createWarningConfirmationReview(currentInput).view.announcement,
    ),
  );
  restoredChoices[1].checked = false;
  const revisedPreview = picker.main.controls.find(
    (control) => control.id === "preview-selected",
  );
  await submit(picker, revisedPreview, {
    action: ["pick-items"],
  });
  currentInput = warningInput(["tool-a"]);
  assert.equal(
    picker.main.controls.some(
      (control) => control.label === "Confirm proposed load",
    ),
    false,
  );
  assert.ok(
    picker.main.controls.some(
      (control) => control.label === "Return to item selection",
    ),
  );
  assert.equal(picker.document.activeElement, picker.heading);
  assert.equal(picker.document.getElementById("preview-selected"), null);
  assert.match(picker.announcement.textContent, /No confirmation required/);
});
