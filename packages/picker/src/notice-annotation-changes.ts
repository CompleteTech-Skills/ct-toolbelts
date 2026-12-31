import {
  toolFingerprint,
  type JsonValue,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement } from "./picker-view.ts";

type Annotations = Record<string, JsonValue>;

async function verifiedAnnotations(
  definition: ToolDefinition,
  notice: UpdateNotice,
  version: string,
): Promise<Annotations | null> {
  if (
    Object.getOwnPropertyDescriptor(definition, "name")?.value !==
      notice.name ||
    (Object.hasOwn(definition, "server") && definition.server !== notice.server)
  ) {
    return null;
  }

  const value: JsonValue | undefined = Object.getOwnPropertyDescriptor(
    definition,
    "annotations",
  )?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  // A computed value could differ between the snapshot and the fingerprint.
  if (
    Object.keys(value).some(
      (key) => Object.getOwnPropertyDescriptor(value, key)?.get,
    )
  )
    return null;

  // Capture both sides before yielding. Fingerprint the complete original
  // definition so that invalid JSON cannot become valid through cloning.
  const snapshot = structuredClone(value);
  return (await toolFingerprint(definition)) === version ? snapshot : null;
}

// Fingerprinted JSON ignores object key order and treats -0 and 0 alike.
function sameValue(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => sameValue(value, b[i]))
    );
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

function quoted(text: string): string {
  return JSON.stringify(text).replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function display(value: JsonValue): string {
  if (Array.isArray(value)) return "(array contents omitted)";
  if (value !== null && typeof value === "object")
    return "(object contents omitted)";
  if (typeof value === "string") {
    return value.length > 80 ? "(long string omitted)" : quoted(value);
  }
  return JSON.stringify(value);
}

function changeRows(before: Annotations, after: Annotations): ViewElement[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const rows: ViewElement[] = [];
  for (const key of [...keys].sort()) {
    const label = quoted(key);
    if (!Object.hasOwn(before, key)) {
      rows.push(
        el("li", {}, `Added ${label} with value ${display(after[key])}`),
      );
    } else if (!Object.hasOwn(after, key)) {
      rows.push(
        el("li", {}, `Removed ${label} with value ${display(before[key])}`),
      );
    } else if (!sameValue(before[key], after[key])) {
      const from = display(before[key]);
      const to = display(after[key]);
      const detail = from === to ? from : `from ${from} to ${to}`;
      rows.push(el("li", {}, `Changed ${label} ${detail}`));
    }
  }
  return rows;
}

/** Supplement an existing warning with verified, server-specific annotation details. */
export async function toolAnnotationChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  if (notice?.kind !== "tool") return null;

  const { name, server, previousVersion, currentVersion, changesUrl } = notice;
  const identity = server === null ? name : `${name} on server ${server}`;
  const details = [
    el("h3", {}, `Tool ${identity}`),
    el("p", {}, notice.text),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, previousVersion),
      ". Current version: ",
      el("code", {}, currentVersion),
      ".",
    ),
  ];
  if (changesUrl !== null) {
    const url = URL.parse(changesUrl);
    if (url?.protocol === "https:" && !url.username && !url.password) {
      details.push(
        el("p", {}, el("a", { href: changesUrl }, "Compare versions")),
      );
    }
  }

  const warning = el("section", {}, ...details);
  if (
    !before ||
    !after ||
    !server?.trim() ||
    !name.trim() ||
    previousVersion === currentVersion ||
    !notice.changedFields.includes("annotations")
  )
    return warning;

  const [prior, current] = await Promise.all([
    verifiedAnnotations(before, notice, previousVersion),
    verifiedAnnotations(after, notice, currentVersion),
  ]).catch(() => [null, null]);
  if (!prior || !current) return warning;

  const rows = changeRows(prior, current);
  if (!rows.length) return warning;
  return el(
    "section",
    {},
    ...details,
    el("h4", {}, "Annotation changes"),
    el("ul", {}, ...rows),
  );
}
