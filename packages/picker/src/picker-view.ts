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

  const renderedAttributes = attributes
    .map(([name, value]) =>
      value === true ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`,
    )
    .join("");
  const opening = `<${tag}${renderedAttributes}>`;
  if (voidTags.has(tag)) {
    if (node.children.length > 0)
      throw new TypeError(`${tag} cannot have children`);
    return opening;
  }
  return `${opening}${renderNodes(node.children)}</${tag}>`;
}

export function renderNodes(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) =>
      typeof node === "string" ? escapeHtml(node) : renderElement(node),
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
  const announcement =
    view.announcement === null ? "" : escapeHtml(view.announcement);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/picker.css"></head><body><h1 tabindex="-1">${title}</h1><main id="${PICKER_MAIN_ID}">${renderNodes(view.body)}</main><div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">${announcement}</div><noscript>JavaScript is required to use the picker. Reopen it from the agent.</noscript><script src="/picker.js" defer></script></body></html>`;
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
  const focusedId = document.activeElement instanceof HTMLElement ? document.activeElement.id : "";
  const announcement = document.getElementById("announcement");
  try {
    const data = new FormData(form, event.submitter);
    const response = await fetch("/action", {
      method: "POST",
      body: new URLSearchParams(data),
      headers: { "Accept": "application/json" }
    });
    if (!response.ok) throw new Error("Picker request failed");
    const update = await response.json();
    if (requestId !== latestRequest) return;
    const main = document.getElementById("main");
    if (!main || typeof update.title !== "string" || typeof update.main !== "string") throw new Error("Invalid picker response");
    document.title = update.title;
    const heading = document.querySelector("h1");
    if (heading) heading.textContent = update.title;
    main.innerHTML = update.main;
    if (announcement) announcement.textContent = typeof update.announcement === "string" ? update.announcement : "";
    const candidate = focusedId ? document.getElementById(focusedId) : null;
    if (!isFocusableControl(candidate, HTMLElement) || !focusElement(candidate, document)) {
      if (heading && typeof heading.focus === "function") {
        try { heading.focus(); } catch {}
      }
    }
  } catch {
    if (requestId === latestRequest && announcement) announcement.textContent = "The request failed. Reopen the picker from the agent.";
  }
});`;

export const PICKER_STYLE = `:root { color: #1b1b1b; background: #ffffff; font-family: system-ui, sans-serif; }
body { max-width: 64rem; margin: 0 auto; padding: 1rem; }
a { color: #0b4fa8; }
button, input, select { color: #1b1b1b; background: #ffffff; border: 1px solid #767676; padding: 0.45rem 0.7rem; }
button { color: #ffffff; background: #0b4fa8; cursor: pointer; }
[aria-live] { color: #555555; }
.error { color: #a11616; }
:focus-visible { outline: 3px solid #0b4fa8; outline-offset: 2px; }`;
