import type { Belt } from "../../core/src/belt-reader.ts";
import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type LibraryCopyReader = {
  get(id: string): Promise<LibraryEntry | undefined>;
};

type CopySide = { origin: BeltOrigin; version: string; belt: Belt };
type CopyResult = { ok: true; side: CopySide } | { ok: false; label: string };
type ComparisonItem = {
  identity: string;
  pin: string;
  fields: readonly [string, string][];
};

function readSide(entry: LibraryEntry | undefined, label: string): CopyResult {
  if (!entry) return { ok: false, label };
  try {
    const parsed = readBelt(
      entry.text,
      entry.origin === "saved" ? "local" : "portable",
    );
    if (!parsed.ok) return { ok: false, label };
    return {
      ok: true,
      side: {
        origin: entry.origin,
        version: parsed.belt.version,
        belt: parsed.belt,
      },
    };
  } catch {
    return { ok: false, label };
  }
}

function itemMap(belt: Belt): Map<string, ComparisonItem> {
  const result = new Map<string, ComparisonItem>();
  for (const item of belt.items) {
    if (item.kind === "skill") {
      const value: ComparisonItem = {
        identity: `${item.repo}/${item.path}`,
        pin: item.commit,
        fields: [
          ["Name", item.name],
          [
            "Found on",
            (item.found_on ?? []).slice().sort().join(", ") || "Not listed",
          ],
        ],
      };
      result.set(JSON.stringify(["skill", item.repo, item.path]), value);
    } else {
      for (const tool of item.tools) {
        const value: ComparisonItem = {
          identity: `${item.server} / ${tool.name}`,
          pin: tool.fingerprint,
          fields: [
            ["Package", item.package ?? "Not provided"],
            ["URL", item.url ?? "Not provided"],
          ],
        };
        result.set(JSON.stringify(["tool", item.server, tool.name]), value);
      }
    }
  }
  return result;
}

function sideHeading(label: string, result: CopyResult): ViewNode {
  if (!result.ok)
    return el(
      "p",
      {},
      el("strong", {}, `${label}: `),
      "Could not read this library entry.",
    );
  return el(
    "p",
    {},
    el("strong", {}, `${label}: `),
    `${result.side.origin} belt, version `,
    el("code", {}, result.side.version),
  );
}

function renderChanges(before: CopyResult, after: CopyResult): ViewNode[] {
  if (!before.ok || !after.ok) {
    return [
      el(
        "p",
        {},
        "Contents cannot be compared until both library entries can be read.",
      ),
    ];
  }
  const left = itemMap(before.side.belt);
  const right = itemMap(after.side.belt);
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
  const additions: ViewNode[] = [];
  const removals: ViewNode[] = [];
  const pins: ViewNode[] = [];
  const details: ViewNode[] = [];
  for (const key of keys) {
    const a = left.get(key);
    const b = right.get(key);
    const identity = (b ?? a)!.identity;
    if (!a) {
      additions.push(el("li", {}, "Added: ", identity));
      continue;
    }
    if (!b) {
      removals.push(el("li", {}, "Removed: ", identity));
      continue;
    }
    if (a.pin !== b.pin)
      pins.push(el("li", {}, identity, ": ", a.pin, " → ", b.pin));
    const aFields = a.fields;
    const bFields = b.fields;
    for (let i = 0; i < aFields.length; i++) {
      if (aFields[i]![1] !== bFields[i]![1])
        details.push(
          el(
            "li",
            {},
            identity,
            " — ",
            aFields[i]![0],
            ": ",
            aFields[i]![1],
            " → ",
            bFields[i]![1],
          ),
        );
    }
  }
  const section = (title: string, rows: ViewNode[]) =>
    rows.length ? [el("h3", {}, title), el("ul", {}, ...rows)] : [];
  const all = [
    ...section("Pinned version changes", pins),
    ...section("Added", additions),
    ...section("Removed", removals),
    ...section("Descriptive field changes", details),
  ];
  return all.length ? all : [el("p", {}, "The belt contents are the same.")];
}

/** Read and compare two same-name library copies without changing either entry. */
export async function libraryCopyContentReview(
  library: LibraryCopyReader,
  savedId: string,
  importedId: string,
): Promise<ViewElement> {
  const [savedRead, importedRead] = await Promise.allSettled([
    library.get(savedId),
    library.get(importedId),
  ]);
  const saved = readSide(
    savedRead.status === "fulfilled" ? savedRead.value : undefined,
    "Saved copy",
  );
  const imported = readSide(
    importedRead.status === "fulfilled" ? importedRead.value : undefined,
    "Imported copy",
  );
  return el(
    "section",
    {},
    el("h2", {}, "Saved and imported belt contents"),
    sideHeading("Saved copy", saved),
    sideHeading("Imported copy", imported),
    ...renderChanges(saved, imported),
  );
}
