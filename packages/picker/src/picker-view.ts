export type ViewNode = string | ViewElement;
export type ViewElement = {
  tag: string;
  attrs: Readonly<Record<string, string | true>>;
  children: readonly ViewNode[];
};
export type PickerView = {
  title: string;
  body: readonly ViewNode[];
  announcement: string | null;
};
export type PickerUpdate = {
  title: string;
  main: string;
  announcement: string | null;
};
export type ActionValues = Readonly<Record<string, readonly string[]>>;

export const PICKER_MAIN_ID = "main";
export const PICKER_ANNOUNCEMENT_ID = "announcement";

export function el(
  tag: string,
  attrs: Readonly<Record<string, string | true>>,
  ...children: ViewNode[]
): ViewElement {
  return { tag, attrs, children };
}

export function actionForm(
  action: string,
  hidden: Readonly<Record<string, string>>,
  ...children: ViewNode[]
): ViewElement {
  if (Object.hasOwn(hidden, "action")) {
    throw new TypeError('Hidden form values cannot use the "action" key');
  }
  return {
    tag: "form",
    attrs: {},
    children: [
      el("input", { type: "hidden", name: "action", value: action }),
      ...Object.entries(hidden).map(([name, value]) =>
        el("input", { type: "hidden", name, value }),
      ),
      ...children,
    ],
  };
}

const allowedTags = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "strong",
  "em",
  "b",
  "i",
  "small",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "a",
  "form",
  "fieldset",
  "legend",
  "label",
  "input",
  "select",
  "option",
  "button",
  "section",
  "div",
  "span",
]);
const voidTags = new Set(["br", "hr", "input"]);
const forbiddenAttributes = new Set(["style", "src", "action", "formaction"]);
const noChildSpanTags = new Set(["option"]);
const RTL_CHAR_CLASS =
  "\\u0590-\\u05ff\\u0600-\\u06ff\\u0700-\\u074f\\u0750-\\u077f\\u0780-\\u07bf\\u07c0-\\u07ff\\u0800-\\u083f\\u0840-\\u085f\\u0860-\\u086f\\u0870-\\u089f\\u08a0-\\u08ff\\ufb1d-\\ufb4f\\ufb50-\\ufdff\\ufe70-\\ufeff";
const HAS_RTL = new RegExp(`[${RTL_CHAR_CLASS}]`);
function hasRtl(value: string): boolean {
  return HAS_RTL.test(value);
}

function renderIsolatedText(value: string): string {
  if (!hasRtl(value)) return escapeHtml(value);
  return `<span dir="auto">${escapeHtml(value)}</span>`;
}

function nodeHasRtl(node: ViewNode): boolean {
  if (typeof node === "string") return hasRtl(node);
  return node.children.some(nodeHasRtl);
}

function escapeHtml(value: string): string {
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

// HTML normalizes literal CR and CRLF to LF before decoding references.
function escapeAttribute(value: string): string {
  return escapeHtml(value).replaceAll("\r", "&#13;");
}

function checkedHref(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("Links must use an absolute HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new TypeError("Links must use HTTPS without user information");
  }
}

function renderElement(node: ViewElement): string {
  const tag = node.tag.toLowerCase();
  if (!allowedTags.has(tag))
    throw new TypeError(`Unsupported HTML tag: ${node.tag}`);

  const attributes: Array<[string, string | true]> = [];
  const hasHref = Object.keys(node.attrs).some(
    (name) => name.toLowerCase() === "href",
  );
  const hasDir = Object.keys(node.attrs).some(
    (name) => name.toLowerCase() === "dir",
  );
  for (const [name, value] of Object.entries(node.attrs)) {
    const lowerName = name.toLowerCase();
    if (
      !/^[a-z][a-z0-9:_-]*$/.test(name) ||
      lowerName.startsWith("on") ||
      forbiddenAttributes.has(lowerName)
    ) {
      throw new TypeError(`Unsupported HTML attribute: ${name}`);
    }
    if (lowerName === "href") {
      if (typeof value !== "string")
        throw new TypeError("Link href must be a string");
      checkedHref(value);
    }
    if (tag === "form" && (lowerName === "method" || lowerName === "target"))
      continue;
    if (hasHref && (lowerName === "rel" || lowerName === "target")) continue;
    attributes.push([name, value]);
  }

  if (tag === "form")
    attributes.push(["method", "post"], ["action", "/action"]);
  if (hasHref)
    attributes.push(["rel", "noopener noreferrer"], ["target", "_blank"]);
  if (tag === "option" && !hasDir && node.children.some(nodeHasRtl))
    attributes.push(["dir", "auto"]);

  const renderedAttributes = attributes
    .map(([name, value]) =>
      value === true ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`,
    )
    .join("");
  const opening = `<${tag}${renderedAttributes}>`;
  if (voidTags.has(tag)) {
    if (node.children.length > 0)
      throw new TypeError(`${tag} cannot have children`);
    return opening;
  }
  const children = noChildSpanTags.has(tag)
    ? node.children
        .map((node) =>
          typeof node === "string" ? escapeHtml(node) : renderElement(node),
        )
        .join("")
    : renderNodes(node.children);
  return `${opening}${children}</${tag}>`;
}

export function renderNodes(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) =>
      typeof node === "string" ? renderIsolatedText(node) : renderElement(node),
    )
    .join("");
}

export function renderUpdate(view: PickerView): PickerUpdate {
  return {
    title: view.title,
    main: renderNodes(view.body),
    announcement: view.announcement,
  };
}

export function renderPage(view: PickerView): string {
  const title = escapeHtml(view.title);
  const titleDir = hasRtl(view.title) ? ' dir="auto"' : "";
  const announcement =
    view.announcement === null ? "" : renderIsolatedText(view.announcement);
  const announcementDir =
    view.announcement !== null && hasRtl(view.announcement)
      ? ' dir="auto"'
      : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/picker.css"></head><body><h1 tabindex="-1"${titleDir}>${title}</h1><main id="${PICKER_MAIN_ID}">${renderNodes(view.body)}</main><div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true"${announcementDir}>${announcement}</div><noscript>JavaScript is required to use the picker. Reopen it from the agent.</noscript><script src="/picker.js" defer></script></body></html>`;
}

export const PICKER_COLOURS = [
  { name: "text", foreground: "#1b1b1b", background: "#ffffff", use: "text" },
  { name: "muted", foreground: "#555555", background: "#ffffff", use: "text" },
  { name: "link", foreground: "#0b4fa8", background: "#ffffff", use: "text" },
  { name: "error", foreground: "#a11616", background: "#ffffff", use: "text" },
  {
    name: "control border",
    foreground: "#767676",
    background: "#ffffff",
    use: "control",
  },
  {
    name: "button",
    foreground: "#ffffff",
    background: "#0b4fa8",
    use: "control",
  },
] as const;

export const PICKER_SCRIPT = `let latestRequest = 0;
// Only a document with a browsing context can announce a live-region change.
const announcementWindow = document.defaultView;
let announcementTimer = null;
function cancelAnnouncementTimer() {
  if (announcementTimer === null) return;
  announcementWindow.clearTimeout?.(announcementTimer);
  announcementTimer = null;
}
function scheduleAnnouncement(announcement, message, requestId) {
  if (!announcement) return;
  cancelAnnouncementTimer();
  const text = typeof message === "string" ? message : "";
  announcement.dir = "auto";
  if (text === "") {
    announcement.textContent = "";
    return;
  }
  if (announcement.textContent === text && typeof announcementWindow?.setTimeout === "function") {
    announcement.textContent = "";
    announcementTimer = announcementWindow.setTimeout(() => {
      if (requestId !== latestRequest) return;
      announcementTimer = null;
      announcement.textContent = text;
      announcement.dir = "auto";
    }, 0);
    return;
  }
  announcement.textContent = text;
}
function updateSaveAttribution(form) {
  if (!(form instanceof HTMLFormElement)) return;
  const controls = JSON.parse(form.getAttribute?.("data-save-attribution") ?? "[]");
  const selected = new Map();
  const folders = new Set();
  for (const input of form.querySelectorAll('input[name="selected"]:checked')) {
    const { folder, indexes, name } = controls[input.value] ?? { indexes: [input.value] };
    if (folder !== undefined) {
      if (folders.has(folder)) continue;
      folders.add(folder);
    }
    for (const index of indexes) selected.set(String(index), name);
  }
  for (const item of form.querySelectorAll("[data-save-attribution-item]")) {
    const index = item.getAttribute("data-save-attribution-item");
    item.hidden = !selected.has(index);
    const name = selected.get(index);
    if (name !== undefined) item.querySelector("[data-save-attribution-name]").textContent = name;
  }
  for (const group of form.querySelectorAll("[data-save-attribution-group]")) {
    group.hidden = group.querySelector('[data-save-attribution-item]:not([hidden])') === null;
  }
}
function updateSaveReview(form, review, selectionChanged) {
  const checked = new Set(Array.from(form.querySelectorAll('input[name="selected"]:checked'), (input) => Number(input.value)));
  const name = form.querySelector('input[name="name"]').value;
  const groups = new Map();
  const selectedRefs = new Map();
  for (const [index, row] of review.rows.entries()) {
    const group = groups.get(row.group) ?? { selected: 0, total: 0, unchecked: 0 };
    group.total++;
    if (checked.has(index)) {
      group.selected++;
      if (!selectedRefs.has(row.ref)) selectedRefs.set(row.ref, []);
      selectedRefs.get(row.ref).push(row);
    } else if (row.used) group.unchecked++;
    groups.set(row.group, group);
  }
  const overall = checked.size + " of " + review.rows.length + " items selected overall.";
  const summary = form.querySelector('[aria-label="Current group selection"]');
  summary.querySelector("p").textContent = overall;
  const lines = summary.querySelectorAll("li");
  let index = 0;
  for (const [label, group] of groups) {
    lines[index++].textContent = label + ": " + group.selected + " of " + group.total +
      " selected; " + group.unchecked + " used " + (group.unchecked === 1 ? "member is" : "members are") + " unchecked.";
  }

  // Save expands compatible references, then counts each folder, server and tool once.
  const local = new Map();
  const entries = new Map();
  const problems = new Set();
  let ambiguous;
  let bytes = review.baseBytes + JSON.stringify(name).length - 2;
  for (const row of [...selectedRefs.values()].flat()) {
    ambiguous ??= row.ambiguous;
    if (row.local) {
      const tools = local.get(row.server) ?? [];
      tools.push(...row.tools.map((tool) => tool.name));
      local.set(row.server, tools);
    }
    if (!entries.has(row.key)) {
      entries.set(row.key, {row, tools: new Map()});
      bytes += row.bytes;
    }
    const entry = entries.get(row.key);
    if (entry.row.version !== row.version) {
      problems.add(row.tools ? "Origin conflict for " + row.server + ". Choose one origin per server."
        : "Revision conflict for " + row.label + ". Choose one revision per item.");
      continue;
    }
    for (const tool of row.tools ?? []) {
      if (!entry.tools.has(tool.name)) {
        entry.tools.set(tool.name, tool);
        bytes += tool.bytes;
      } else if (entry.tools.get(tool.name).pin !== tool.pin) {
        problems.add("Revision conflict for " + row.server + "/" + tool.name + ". Choose one revision per item.");
      }
    }
  }
  let itemIndex = 0;
  for (const {row, tools} of entries.values()) {
    const field = "items[" + itemIndex++ + "]";
    for (const problem of row.problems) problems.add(problem.replaceAll("items[0]", field));
    if (!row.tools) continue;
    if (tools.size < 1 || tools.size > 50) problems.add(row.server + " must have between 1 and 50 tools.");
    if (tools.size) bytes += 6;
    let toolIndex = 0;
    for (const tool of tools.values()) {
      const path = field + ".tools[" + toolIndex++ + "].";
      for (const problem of tool.problems ?? []) problems.add("Invalid belt field " + path + problem);
    }
  }
  if (!checked.size) problems.add("Select at least one item to save.");
  if (entries.size > 50) problems.add("The belt can contain at most 50 entries.");
  if (bytes > 256 * 1024) problems.add("Belt exceeds the maximum size. Keep the file at or below 256 KiB.");
  const hint = form.querySelector("[data-save-origin-hint]");
  if (hint) hint.hidden = !!ambiguous;
  if (ambiguous) {
    problems.clear();
    problems.add(ambiguous);
  }

  const missing = local.size ? " No address for " + [...local.keys()].join(", ") + "." : "";
  const status = problems.size ? [...problems].join(" ") + missing :
    local.size ? "Local only." + missing : "The selection is portable.";
  const feedback = overall + " " + status;
  form.querySelector("[data-save-feedback]").textContent = feedback;
  const impact = form.querySelector('[aria-label="Portability impact"]');
  impact.replaceChildren();
  impact.hidden = problems.size !== 0;
  if (!problems.size) {
    const add = (parent, tag, text) => {
      const element = document.createElement(tag);
      element.dir = "auto";
      element.textContent = text;
      parent.append(element);
      return element;
    };
    add(impact, "h3", "Portability impact");
    if (local.size) {
      add(impact, "p", local.size + " addressless local " + (local.size === 1 ? "server is" : "servers are") +
        " selected. A recipient may need the listed server already configured.");
      const list = add(impact, "ul", "");
      for (const [server, tools] of local) {
        const item = add(list, "li", server + ": " + tools.join(", "));
        add(item, "p", "A recipient may need the " + server + " server already configured because this belt has no address for it.");
      }
    } else add(impact, "p", "The selected tools do not require any addressless local servers.");
    add(impact, "p", "You can still save this selection locally.");
  }
  const error = form.querySelector('[role="status"]');
  if (error) {
    const notice = !selectionChanged && review.notice && error.textContent.includes(review.notice) ? review.notice : "";
    const applies = review.namePattern
      ? !new RegExp(review.namePattern).test(name)
      : review.rejectedName === undefined || name === review.rejectedName;
    const message = applies ? review.error : "";
    error.textContent = [message, notice].filter(Boolean).join(" ");
    error.hidden = !error.textContent;
  }
  scheduleAnnouncement(document.getElementById("announcement"),
    [error?.textContent, feedback].filter(Boolean).join(" "), latestRequest);
}
document.addEventListener("change", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (input.name === "selected") {
    const link = input.getAttribute?.("data-save-linked");
    if (link != null && input.form) {
      for (const sibling of input.form.querySelectorAll("[data-save-linked]")) {
        if (sibling.getAttribute("data-save-linked") === link) sibling.checked = input.checked;
      }
    }
    updateSaveAttribution(input.form);
  } else if (input.name !== "name") return;
  const review = input.form?.getAttribute?.("data-save-review");
  if (review) updateSaveReview(input.form, JSON.parse(review), input.name === "selected");
});
async function requestPickerUpdate(form, submitter, data) {
  const locked = [];
  try {
    // Group responses replace the whole draft. Capture its fields before
    // disabling them, and keep newer edits out of the pending replacement.
    if (submitter?.name === "save-selection-group") {
      for (const control of form.elements) {
        if (control.disabled) continue;
        locked.push(control);
        control.disabled = true;
      }
    }
    const response = await fetch("/action", {
      method: "POST",
      body: new URLSearchParams(data),
      headers: { "Accept": "application/json" }
    });
    if (!response.ok) throw new Error("Picker request failed");
    return await response.json();
  } finally {
    for (const control of locked) control.disabled = false;
  }
}
function isFocusableControl(node, HTMLElementCtor) {
  if (!(node instanceof HTMLElementCtor) || typeof node.focus !== "function") return false;
  if (node.isConnected === false || node.disabled || node.hidden) return false;
  if (typeof node.hasAttribute === "function" && (node.hasAttribute("disabled") || node.hasAttribute("hidden") || node.hasAttribute("inert"))) return false;
  if (typeof node.getAttribute === "function" && node.getAttribute("aria-hidden") === "true") return false;
  if (typeof node.closest === "function" && node.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  if (typeof node.matches === "function") {
    try {
      if (node.matches(":disabled")) return false;
    } catch {}
  }
  return true;
}
function readControlAttr(node, name) {
  if (!node) return null;
  if (typeof node.getAttribute === "function") {
    const value = node.getAttribute(name);
    if (typeof value === "string") return value;
  }
  const prop = node[name];
  return typeof prop === "string" ? prop : null;
}
function readControlForm(node, doc) {
  if (!node) return null;
  const formAttr = typeof node.getAttribute === "function" ? node.getAttribute("form") : null;
  if (typeof formAttr === "string" && formAttr !== "") {
    if (typeof doc.getElementById === "function") {
      return doc.getElementById(formAttr) ?? null;
    }
    return null;
  }
  if (node.form && typeof node.form === "object") return node.form;
  if (typeof node.closest === "function") {
    try {
      return node.closest("form") ?? null;
    } catch {
      return null;
    }
  }
  return null;
}
function readFormFields(form) {
  if (!form) return null;
  if (typeof form.querySelectorAll === "function") {
    try {
      return Array.from(form.querySelectorAll("input"));
    } catch {}
  }
  if (form.elements && typeof form.elements[Symbol.iterator] === "function") {
    return Array.from(form.elements);
  }
  return null;
}
function readHiddenContext(form) {
  const fields = readFormFields(form);
  if (!fields) return null;
  const pairs = [];
  for (const field of fields) {
    const type = (readControlAttr(field, "type") ?? "").toLowerCase();
    const name = readControlAttr(field, "name");
    if (type !== "hidden" || !name) continue;
    pairs.push([name, readControlAttr(field, "value") ?? ""]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return pairs;
}
function hasIdentityValue(tag, type) {
  if (tag === "button") return true;
  return type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "reset" || type === "image";
}
function readFocusTarget(node, doc) {
  if (!node || typeof node.id !== "string" || node.id === "") return null;
  const rawTag = typeof node.tagName === "string" ? node.tagName : "";
  const tag = rawTag ? rawTag.toLowerCase() : null;
  const rawType = readControlAttr(node, "type");
  const type = rawType ? rawType.toLowerCase() : null;
  const name = readControlAttr(node, "name");
  const value = hasIdentityValue(tag, type) ? readControlAttr(node, "value") : null;
  const formAttr = typeof node.getAttribute === "function" ? node.getAttribute("form") : null;
  const form = readControlForm(node, doc);
  const formId =
    typeof formAttr === "string" && formAttr !== ""
      ? formAttr
      : form && typeof form.id === "string" && form.id !== ""
        ? form.id
        : null;
  const hidden = readHiddenContext(form);
  return { id: node.id, tag, type, name, value, formId, hidden };
}
function hiddenContextMatches(before, after) {
  if (before === null && after === null) return true;
  const a = before ?? [];
  const b = after ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  }
  return true;
}
function matchesFocusTarget(before, after) {
  if (!before || !after || before.id !== after.id) return false;
  if (before.tag !== null && after.tag !== null && before.tag !== after.tag) return false;
  if ((before.type ?? "") !== (after.type ?? "")) return false;
  if ((before.name ?? "") !== (after.name ?? "")) return false;
  if ((before.value ?? "") !== (after.value ?? "")) return false;
  if ((before.formId ?? "") !== (after.formId ?? "")) return false;
  return hiddenContextMatches(before.hidden, after.hidden);
}
function focusElement(node, doc) {
  if (!node || typeof node.focus !== "function") return false;
  try {
    node.focus();
    return doc.activeElement === node;
  } catch {
    return false;
  }
}
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  const requestId = ++latestRequest;
  cancelAnnouncementTimer();
  const focusedTarget =
    document.activeElement instanceof HTMLElement
      ? readFocusTarget(document.activeElement, document)
      : null;
  const announcement = document.getElementById("announcement");
  try {
    const data = new FormData(form, event.submitter);
    const update = await requestPickerUpdate(form, event.submitter, data);
    if (requestId !== latestRequest) return;
    const main = document.getElementById("main");
    if (!main || typeof update.title !== "string" || typeof update.main !== "string") throw new Error("Invalid picker response");
    document.title = update.title;
    const heading = document.querySelector("h1");
    if (heading) {
      heading.textContent = update.title;
      heading.dir = "auto";
    }
    main.innerHTML = update.main;
    scheduleAnnouncement(announcement, update.announcement, requestId);
    const candidate = focusedTarget ? document.getElementById(focusedTarget.id) : null;
    const candidateTarget = isFocusableControl(candidate, HTMLElement)
      ? readFocusTarget(candidate, document)
      : null;
    if (
      !candidateTarget ||
      !matchesFocusTarget(focusedTarget, candidateTarget) ||
      !focusElement(candidate, document)
    ) {
      if (heading && typeof heading.focus === "function") {
        try { heading.focus(); } catch {}
      }
    }
  } catch {
    if (requestId === latestRequest) {
      scheduleAnnouncement(announcement, "The request failed. Reopen the picker from the agent.", requestId);
    }
  }
});`;

export const PICKER_STYLE = `:root { color: #1b1b1b; background: #ffffff; font-family: system-ui, sans-serif; }
body { max-width: 64rem; margin: 0 auto; padding: 1rem; overflow-wrap: anywhere; }
pre { white-space: pre-wrap; }
fieldset { min-width: 0; }
legend { box-sizing: border-box; max-width: 100%; }
a { color: #0b4fa8; }
button, input, select {
  color: #1b1b1b; background: #ffffff; border: 1px solid #767676; padding: 0.45rem 0.7rem;
  box-sizing: border-box; min-width: 0;
  /* Reserve the 3px outline and its 2px offset on each side. */
  margin: 5px; max-width: calc(100% - 10px);
}
button { color: #ffffff; background: #0b4fa8; cursor: pointer; white-space: normal; overflow-wrap: anywhere; }
[aria-live] { color: #555555; }
[dir="auto"] { unicode-bidi: isolate; }
#announcement { unicode-bidi: isolate; }
h1, h2, h3, h4, h5, h6, li, dt, dd, th, td, code { unicode-bidi: isolate; }
.error { color: #a11616; }
:focus-visible { outline: 3px solid #0b4fa8; outline-offset: 2px; scroll-margin: 5px; }`;
