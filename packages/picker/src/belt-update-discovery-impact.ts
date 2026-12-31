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
import type { LibraryIndividualReader } from "../../core/src/library-individual-read-reconciliation.ts";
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
  /** Null when the reviewed text could not be checked. */
  baseChanged: boolean | null;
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
    current.id === reviewed.id &&
    current.origin === reviewed.origin &&
    current.name === reviewed.name &&
    current.version === reviewed.version &&
    current.text === reviewed.text
  );
}

type DiscoveryListing = {
  entries: readonly LibraryEntry[];
  /** The unreadable filenames returned by list(). */
  unreadable?: readonly string[];
  /** Omit if the library directory's filename comparison rules are unknown. */
  caseSensitiveFilenames?: boolean;
  /** Canonical reads from the same library, including files omitted by list(). */
  reader?: Pick<BeltUpdateLibrary, "get"> & LibraryIndividualReader;
};

class DestinationUnavailable extends Error {}

const validId = /^[a-f0-9]{64}$/;

// list() only considers the literal ".json" suffix. A negative listing
// cannot rule out aliases such as ".JSON" on case-insensitive storage.
async function readOriginal(
  id: string,
  listed: LibraryEntry | undefined,
  { reader, unreadable, caseSensitiveFilenames }: DiscoveryListing,
): Promise<LibraryEntry | undefined | null> {
  if (!validId.test(id)) return undefined;
  if (reader) {
    try {
      return await reader.get(id);
    } catch {
      return null;
    }
  }
  if (listed) return listed;
  if (
    caseSensitiveFilenames &&
    unreadable &&
    !unreadable.includes(`${id}.json`)
  )
    return undefined;
  return null;
}

async function checkDestination(
  next: LibraryEntry,
  { reader, entries, unreadable, caseSensitiveFilenames }: DiscoveryListing,
): Promise<LibraryEntry | undefined> {
  if (reader) {
    // get() treats malformed files as missing, but they block create-only saves.
    try {
      return await reader.readOrThrow(next.id);
    } catch {
      throw new DestinationUnavailable(
        "The saved destination could not be confirmed because it could not be read.",
      );
    }
  }
  const existing = entries.find(
    (entry) =>
      entry.id === next.id ||
      (entry.origin === next.origin && entry.name === next.name),
  );
  if (existing) return existing;
  if (!unreadable) {
    throw new DestinationUnavailable(
      "The saved destination could not be checked.",
    );
  }
  const file = `${next.id}.json`;
  if (
    unreadable.includes(file) ||
    (caseSensitiveFilenames === false &&
      unreadable.some((name) => name.toLowerCase() === file))
  ) {
    throw new DestinationUnavailable(
      "The listing marks the saved destination as unreadable. No copy would be added.",
    );
  }
  if (!caseSensitiveFilenames) {
    throw new DestinationUnavailable(
      "The saved destination could not be confirmed. The listing may omit files with different capitalization.",
    );
  }
  return undefined;
}

// Each answer gets its own store seeded with the same canonical read.
function projectionLibrary(
  listing: DiscoveryListing,
  reviewed: LibraryEntry,
  current: LibraryEntry | undefined | null,
): BeltUpdateLibrary {
  const store = new Map<string, LibraryEntry>();
  if (current) store.set(current.id, current);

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
      const existing = await checkDestination(next, listing);
      if (existing) return { status: "exists", entry: existing };
      return write(next);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      if (!validId.test(id)) return { status: "changed" };
      const next = prepare(text, origin);
      if ("status" in next) return next;
      if (
        next.id !== id ||
        id !== reviewed.id ||
        origin !== reviewed.origin ||
        expectedText !== reviewed.text
      ) {
        return { status: "changed" };
      }
      if (current === null) {
        throw new DestinationUnavailable(
          "The original belt could not be confirmed for an update.",
        );
      }
      if (!matchesReview(store.get(id), reviewed)) return { status: "changed" };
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
  const listed = entries.find((entry) => entry.id === id);
  const current = await readOriginal(id, listed, input);
  const baseChanged =
    current === null ? null : !matchesReview(current, offer.entry);

  async function project(
    choice: "update" | "save-as-new",
  ): Promise<DiscoveryChoice> {
    const library = projectionLibrary(input, offer.entry, current);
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
      // A canonical read can verify an update without making a hidden file searchable.
      original:
        outcome.status === "updated" || !listed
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
          impact.saveAsNew.original
            ? `This version replaces ${identity(impact.reviewed)} in local search.`
            : "The original can be updated by ID. Visibility of the new version in local search could not be confirmed.",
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
  } else if (impact.baseChanged === null) {
    nodes.push(
      el(
        "p",
        {},
        "The original's availability in local search could not be confirmed.",
      ),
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
