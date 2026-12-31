import { createHash } from "node:crypto";
import type {
  BeltOrigin,
  LibraryEntry,
  PutResult,
} from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  type BeltUpdateLibrary,
  type BeltUpdateOffer,
  type BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import { taskText } from "../../core/src/index-entry.ts";
import { readLibrarySearchSnapshot } from "../../core/src/library-search-snapshot.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type DiscoveryBelt = Pick<LibraryEntry, "name" | "origin" | "version"> & {
  tasks: readonly string[];
  category: string | null;
  taskFilters: readonly string[];
  categoryFilter: string | null;
};

type DiscoveryChoice = {
  status: BeltUpdateResult["status"] | "unavailable";
  problem: string | null;
  result: DiscoveryBelt | null;
  /** The current original if this choice leaves it available separately. */
  original: DiscoveryBelt | null;
};

export type BeltUpdateDiscoveryImpact = {
  reviewed: Pick<LibraryEntry, "name" | "origin" | "version">;
  proposedName: string;
  baseChanged: boolean;
  update: DiscoveryChoice;
  saveAsNew: DiscoveryChoice;
};

function parse(text: string, origin: BeltOrigin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function matchesReview(
  current: LibraryEntry | undefined,
  reviewed: LibraryEntry,
): boolean {
  return (
    current !== undefined &&
    current.origin === reviewed.origin &&
    current.name === reviewed.name &&
    current.version === reviewed.version &&
    current.text === reviewed.text
  );
}

type DiscoveryListing = {
  entries: readonly LibraryEntry[];
  /** Pass the filenames from list() to confirm a new name is available. */
  unreadable?: readonly string[];
  /** Omit if the library directory's filename comparison rules are unknown. */
  caseSensitiveFilenames?: boolean;
};

class DestinationUnavailable extends Error {}

function checkDestination(
  file: string,
  { unreadable, caseSensitiveFilenames }: DiscoveryListing,
): void {
  if (!unreadable) {
    throw new DestinationUnavailable(
      "The saved destination could not be checked. Refresh the library listing.",
    );
  }
  // Only the generated filename is canonical lowercase. Belt names retain case.
  const match = unreadable.some((name) =>
    caseSensitiveFilenames ? name === file : name.toLowerCase() === file,
  );
  if (!match) return;
  if (caseSensitiveFilenames === undefined && !unreadable.includes(file)) {
    throw new DestinationUnavailable(
      "The saved destination could not be confirmed. An unreadable filename differs only in case.",
    );
  }
  throw new DestinationUnavailable(
    "The saved destination is unreadable. No copy would be added.",
  );
}

// Each answer gets its own store. Compare the exact reviewed text, including
// formatting edits, and reserve new names only within the destination origin.
function projectionLibrary(
  listing: DiscoveryListing,
  reviewed: LibraryEntry,
): BeltUpdateLibrary {
  const store = new Map(
    listing.entries.map((entry) => [entry.id, { ...entry }]),
  );

  function prepare(
    text: string,
    origin: BeltOrigin,
  ): LibraryEntry | { status: "invalid"; problems: string[] } {
    const parsed = parse(text, origin);
    if (!parsed.ok)
      return {
        status: "invalid",
        problems: parsed.problems.map((problem) => problem.message),
      };
    const { name, version } = parsed.belt;
    return {
      id: createHash("sha256").update(`${origin}\0${name}`).digest("hex"),
      origin,
      name,
      version,
      text,
      storedAt: reviewed.storedAt,
    };
  }

  function write(entry: LibraryEntry): PutResult {
    store.set(entry.id, entry);
    return { status: "stored", entry };
  }

  return {
    async get(id) {
      return store.get(id);
    },
    async put(text, origin) {
      const next = prepare(text, origin);
      if ("status" in next) return next;
      for (const existing of store.values()) {
        if (
          existing.id === next.id ||
          (existing.origin === origin && existing.name === next.name)
        ) {
          return { status: "exists", entry: existing };
        }
      }
      checkDestination(`${next.id}.json`, listing);
      return write(next);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      if (!/^[a-f0-9]{64}$/.test(id)) return { status: "changed" };
      const next = prepare(text, origin);
      if ("status" in next) return next;
      if (
        next.id !== id ||
        !matchesReview(store.get(id), reviewed) ||
        origin !== reviewed.origin ||
        expectedText !== reviewed.text
      ) {
        return { status: "changed" };
      }
      return write(next);
    },
  };
}

// Keep the literal declarations even when the local index cannot turn a
// label into a structured task or a recognized category.
async function discoveryBelt(
  entry: LibraryEntry | undefined,
): Promise<DiscoveryBelt | null> {
  if (!entry) return null;
  const parsed = parse(entry.text, entry.origin);
  if (!parsed.ok) return null;
  const { candidates } = await readLibrarySearchSnapshot({
    async list() {
      return { entries: [entry], unreadable: [] };
    },
  });
  const indexed = candidates[0]?.entry;
  if (!indexed) return null;
  return {
    name: entry.name,
    origin: entry.origin,
    version: entry.version,
    tasks: parsed.belt.tasks ?? [],
    category: parsed.belt.category ?? null,
    taskFilters: indexed.tasks?.value.map(taskText) ?? [],
    categoryFilter: indexed.category?.value ?? null,
  };
}

/** Compare both answers against the same library listing, without a writable handle. */
export async function previewBeltUpdateDiscovery(
  input: DiscoveryListing & {
    offer: BeltUpdateOffer;
    proposedName: string;
  },
): Promise<BeltUpdateDiscoveryImpact> {
  const { offer, entries, proposedName } = input;
  const { name, version, origin, id, text } = offer.entry;
  const reviewed = parse(text, origin);
  const current = entries.find((entry) => entry.id === id);
  const baseChanged = !matchesReview(current, offer.entry);

  async function project(
    choice: "update" | "save-as-new",
  ): Promise<DiscoveryChoice> {
    const library = projectionLibrary(input, offer.entry);
    const answer =
      choice === "update" ? { choice } : { choice, name: proposedName };
    const outcome:
      BeltUpdateResult | { status: "unavailable"; problems: string[] } =
      reviewed.ok &&
      reviewed.belt.name === name &&
      reviewed.belt.version === version
        ? await answerBeltUpdate({
            offer,
            belt: reviewed.belt,
            answer,
            library,
          }).catch((error: unknown) => {
            if (!(error instanceof DestinationUnavailable)) throw error;
            return {
              status: "unavailable" as const,
              problems: [error.message],
            };
          })
        : {
            status: "invalid",
            problems: ["The reviewed belt could not be verified."],
          };
    return {
      status: outcome.status,
      problem:
        "problems" in outcome && typeof outcome.problems[0] === "string"
          ? outcome.problems[0]
          : null,
      result: "entry" in outcome ? await discoveryBelt(outcome.entry) : null,
      original:
        outcome.status === "updated"
          ? null
          : await discoveryBelt(await library.get(id)),
    };
  }

  const [update, saveAsNew] = await Promise.all([
    project("update"),
    project("save-as-new"),
  ]);
  return {
    reviewed: { name, version, origin },
    proposedName,
    baseChanged,
    update,
    saveAsNew,
  };
}

function identity(belt: BeltUpdateDiscoveryImpact["reviewed"]): string {
  return `${belt.name} · ${belt.version} (${belt.origin})`;
}

function labels(values: readonly string[], empty: string): ViewNode {
  return values.length
    ? el("ul", {}, ...values.map((label) => el("li", {}, label)))
    : empty;
}

function beltDetails(belt: DiscoveryBelt): ViewNode[] {
  const { tasks, category, taskFilters, categoryFilter } = belt;
  const sameTasks =
    tasks.length === taskFilters.length &&
    tasks.every((task, i) => task === taskFilters[i]);
  return [
    el("h4", {}, identity(belt)),
    el(
      "dl",
      {},
      el("dt", {}, "Stated tasks"),
      el("dd", {}, labels(tasks, "No stated tasks")),
      ...(!sameTasks
        ? [
            el("dt", {}, "Local task filters"),
            el("dd", {}, labels(taskFilters, "No task filters")),
          ]
        : []),
      el("dt", {}, "Stated category"),
      el("dd", {}, category ?? "No stated category"),
      ...(category && !categoryFilter
        ? [el("dd", {}, "No category filter")]
        : []),
    ),
  ];
}

function choiceDetails(
  choice: DiscoveryChoice,
  impact: BeltUpdateDiscoveryImpact,
): ViewNode[] {
  const nodes: ViewNode[] = [];
  if (choice.result) {
    nodes.push(...beltDetails(choice.result));
    if (choice.status === "updated") {
      nodes.push(
        el(
          "p",
          {},
          `This version replaces ${identity(impact.reviewed)} in local search.`,
        ),
      );
      return nodes;
    }
    if (impact.baseChanged) {
      nodes.push(
        el(
          "p",
          {},
          "The copy uses the reviewed version and its stated tasks, excluding later edits.",
        ),
      );
    }
  } else if (choice.status === "changed") {
    nodes.push(
      el(
        "p",
        {},
        "The original changed or is missing. Request a fresh offer before updating.",
      ),
    );
  } else if (choice.status === "name-taken") {
    nodes.push(
      el(
        "p",
        {},
        `The saved name ${impact.proposedName} is already taken. No copy would be added.`,
      ),
    );
  } else {
    nodes.push(el("p", {}, choice.problem ?? "This choice is unavailable."));
  }
  if (choice.original) {
    nodes.push(
      el("p", {}, "The current original remains available unchanged."),
      ...beltDetails(choice.original),
    );
  } else {
    nodes.push(el("p", {}, "The original is unavailable in local search."));
  }
  return nodes;
}

/** Informational picker content only. No submission controls or library actions. */
export function beltUpdateDiscoveryView(
  impact: BeltUpdateDiscoveryImpact,
): PickerView {
  return {
    title: "How the belt would appear in local search",
    body: [
      el("h2", {}, `Preview for ${identity(impact.reviewed)}`),
      el(
        "p",
        {},
        "This preview leaves your library unchanged. Adding tools does not automatically add stated tasks. Local filters match the stated fields unless shown separately.",
      ),
      el(
        "section",
        {},
        el("h3", {}, "Update"),
        ...choiceDetails(impact.update, impact),
      ),
      el(
        "section",
        {},
        el("h3", {}, "Save as new"),
        ...choiceDetails(impact.saveAsNew, impact),
      ),
    ],
    announcement: null,
  };
}
