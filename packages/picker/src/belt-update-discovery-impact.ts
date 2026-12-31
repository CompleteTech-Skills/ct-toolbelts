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
import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LibraryIndividualReader } from "../../core/src/library-individual-read-reconciliation.ts";
import {
  readLibrarySearchSnapshot,
  type BeltLibraryReader,
} from "../../core/src/library-search-snapshot.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type DiscoveryBelt = Pick<LibraryEntry, "name" | "origin" | "version"> & {
  tasks: readonly string[];
  category: string | null;
  taskFilters: readonly string[];
  taskFilterOrigin: FieldOrigin | null;
  categoryFilter: string | null;
  categoryFilterOrigin: FieldOrigin | null;
};

type DiscoveryChoice = {
  status: BeltUpdateResult["status"] | "unavailable";
  problem: string | null;
  result: DiscoveryBelt | null;
  /** Whether the projected search listing includes the write. */
  resultListed: boolean;
  /** Details of the original retained separately, subject to searchBasis. */
  original: DiscoveryBelt | null;
  /** Projected outcome of refreshing the picker from the whole library. */
  pickerRefresh: "refreshed" | "preserved" | "unconfirmed";
};

export type BeltUpdateDiscoveryImpact = {
  reviewed: Pick<LibraryEntry, "name" | "origin" | "version">;
  proposedName: string;
  /** Null when the reviewed text could not be checked. */
  baseChanged: boolean | null;
  /** ID reads without a matching live listing cannot establish visibility. */
  searchBasis: "live" | "supplied" | "unconfirmed";
  update: DiscoveryChoice;
  saveAsNew: DiscoveryChoice;
};

function parse(text: string, origin: BeltOrigin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function matchesReview(
  current: LibraryEntry | undefined | null,
  reviewed: LibraryEntry,
): boolean {
  return (
    current?.id === reviewed.id &&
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
  /** Canonical reads and, when available, a fresh listing of the same library. */
  reader?: Pick<BeltUpdateLibrary, "get"> &
    LibraryIndividualReader &
    Partial<BeltLibraryReader>;
};

class DestinationUnavailable extends Error {}

const validId = /^[a-f0-9]{64}$/;

async function refreshListing(reader: DiscoveryListing["reader"]) {
  try {
    return await reader?.list?.();
  } catch {
    // A failed directory read need not prevent either canonical ID check.
    return undefined;
  }
}

// list() only considers the literal ".json" suffix. A negative listing
// cannot rule out aliases such as ".JSON" on case-insensitive storage.
async function readOriginal(
  id: string,
  { reader, entries, unreadable, caseSensitiveFilenames }: DiscoveryListing,
): Promise<LibraryEntry | undefined | null> {
  if (!validId.test(id)) return undefined;
  if (reader) {
    try {
      return await reader.get(id);
    } catch {
      return null;
    }
  }
  const listed = entries.find((entry) => entry.id === id);
  if (listed) return listed;
  if (
    caseSensitiveFilenames &&
    unreadable &&
    !unreadable.includes(`${id}.json`)
  )
    return undefined;
  return null;
}

function matchesDestinationFile(
  file: string,
  id: string,
  includeAliases: boolean,
): boolean {
  return (includeAliases ? file.toLowerCase() : file) === `${id}.json`;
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
  if (
    unreadable.some((file) =>
      matchesDestinationFile(file, next.id, caseSensitiveFilenames === false),
    )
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

// Canonical reads can see files absent from search. Apply writes to the
// listing separately so replacing a hidden original doesn't add it to search.
function projectionLibrary(
  listing: DiscoveryListing,
  reviewed: LibraryEntry,
  current: LibraryEntry | undefined | null,
): BeltUpdateLibrary & BeltLibraryReader {
  const entries = [...listing.entries];
  let unreadable = listing.unreadable ?? [];
  let original = current ?? undefined;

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
    const replacingOriginal = entry.id === reviewed.id;
    if (replacingOriginal) original = entry;
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index !== -1) entries[index] = entry;
    else if (!replacingOriginal) entries.push(entry);
    // A new file claims its canonical name. An in-place replacement can
    // retain the old spelling that made an alias unreadable to list().
    const includeAliases =
      !replacingOriginal && listing.caseSensitiveFilenames === false;
    unreadable = unreadable.filter(
      (file) => !matchesDestinationFile(file, entry.id, includeAliases),
    );
    return { status: "stored", entry };
  }

  return {
    async list() {
      return { entries, unreadable };
    },
    async get(id) {
      return id === reviewed.id
        ? original
        : entries.find((entry) => entry.id === id);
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
      if (!matchesReview(original, reviewed)) return { status: "changed" };
      return write(next);
    },
  };
}

// Keep the literal declarations even when the local index cannot turn a
// label into a structured task or a recognized category.
async function discoveryBelt(
  entry: LibraryEntry | undefined,
  indexed?: IndexEntry,
): Promise<DiscoveryBelt | null> {
  if (!entry) return null;
  const parsed = parse(entry.text, entry.origin);
  if (!parsed.ok) return null;
  // A hidden write or a newer ID read still has potential filter labels.
  // This lookup describes the belt only, never visibility or refresh status.
  if (!indexed) {
    const { candidates } = await readLibrarySearchSnapshot({
      async list() {
        return { entries: [entry], unreadable: [] };
      },
    });
    indexed = candidates[0]?.entry;
    if (!indexed) return null;
  }
  // Filtered navigation infers missing fields on the projected name and
  // description. The stored index and the belt declarations stay unchanged.
  const filters = inferFields(indexed);
  return {
    name: entry.name,
    origin: entry.origin,
    version: entry.version,
    tasks: parsed.belt.tasks ?? [],
    category: parsed.belt.category ?? null,
    taskFilters: filters.tasks?.value.map(taskText) ?? [],
    taskFilterOrigin: filters.tasks?.origin ?? null,
    categoryFilter: filters.category?.value ?? null,
    categoryFilterOrigin: filters.category?.origin ?? null,
  };
}

/** Compare both answers against the same library listing, without a writable handle. */
export async function previewBeltUpdateDiscovery(
  input: DiscoveryListing & {
    offer: BeltUpdateOffer;
    proposedName: string;
  },
): Promise<BeltUpdateDiscoveryImpact> {
  const { offer, proposedName } = input;
  const { name, version, origin, id, text } = offer.entry;
  const reviewed = parse(text, origin);
  const first = await refreshListing(input.reader);
  const current = await readOriginal(id, input);
  // Retry once if the exact file was unreadable or if case aliases cannot
  // explain a missing row. Both choices use the same resulting listing.
  const missingOriginal =
    first &&
    current &&
    (input.caseSensitiveFilenames || first.unreadable.includes(`${id}.json`)) &&
    !first.entries.some((entry) => entry.id === id);
  const fresh = missingOriginal ? await refreshListing(input.reader) : first;
  const listing = fresh ? { ...input, ...fresh } : input;
  const listed = listing.entries.find((entry) => entry.id === id);
  const consistent = listed ? matchesReview(current, listed) : !missingOriginal;
  const searchBasis = !input.reader
    ? "supplied"
    : fresh && consistent
      ? "live"
      : "unconfirmed";
  const baseChanged =
    current === null ? null : !matchesReview(current, offer.entry);

  async function project(
    choice: "update" | "save-as-new",
  ): Promise<DiscoveryChoice> {
    const library = projectionLibrary(listing, offer.entry, current);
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
    const snapshot = await readLibrarySearchSnapshot(library);
    const indexed = (entryId: string) =>
      snapshot.candidates.find(({ entry }) => entry.id === entryId)?.entry;
    const written = "entry" in outcome ? outcome.entry : undefined;
    const resultIndex = written && indexed(written.id);
    const originalIndex =
      outcome.status === "updated" ? undefined : indexed(id);
    const original = originalIndex ? await library.get(id) : undefined;
    let pickerRefresh: DiscoveryChoice["pickerRefresh"] = "unconfirmed";
    if (searchBasis !== "unconfirmed") {
      if (snapshot.unreadable.length) pickerRefresh = "preserved";
      else if (listing.unreadable) pickerRefresh = "refreshed";
    }
    return {
      status: outcome.status,
      problem:
        "problems" in outcome && typeof outcome.problems[0] === "string"
          ? outcome.problems[0]
          : null,
      result: await discoveryBelt(written, resultIndex),
      resultListed: resultIndex !== undefined,
      original: await discoveryBelt(
        original,
        listed && matchesReview(original, listed) ? originalIndex : undefined,
      ),
      pickerRefresh,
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
    searchBasis,
    update,
    saveAsNew,
  };
}

function identity(belt: BeltUpdateDiscoveryImpact["reviewed"]): string {
  return `${belt.name} · ${belt.version} (${belt.origin})`;
}

function labels(
  values: readonly string[],
  empty: string,
  origin: FieldOrigin | null = null,
): ViewNode {
  return values.length
    ? el(
        "ul",
        {},
        ...values.map((label) => el("li", {}, filterLabel(label, origin))),
      )
    : empty;
}

function filterLabel(label: string, origin: FieldOrigin | null): string {
  return origin === "worked-out"
    ? `${label} (worked out by Tool Belts)`
    : label;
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
            el(
              "dd",
              {},
              labels(taskFilters, "No task filters", belt.taskFilterOrigin),
            ),
          ]
        : []),
      el("dt", {}, "Stated category"),
      el("dd", {}, category ?? "No stated category"),
      ...(category !== categoryFilter
        ? [
            el("dt", {}, "Local category filter"),
            el(
              "dd",
              {},
              categoryFilter
                ? filterLabel(categoryFilter, belt.categoryFilterOrigin)
                : "No category filter",
            ),
          ]
        : []),
    ),
  ];
}

function choiceDetails(
  choice: DiscoveryChoice,
  impact: BeltUpdateDiscoveryImpact,
): ViewNode[] {
  const nodes: ViewNode[] = [];
  const search =
    impact.searchBasis === "supplied"
      ? "the supplied listing"
      : "direct library search";
  if (choice.pickerRefresh === "preserved") {
    nodes.push(
      el(
        "p",
        {},
        "The listing contains unreadable files or records. Direct library search can still find readable belts. Picker filters will keep showing the previous results until a complete refresh.",
      ),
    );
  } else if (choice.pickerRefresh === "unconfirmed") {
    nodes.push(
      el("p", {}, "A complete picker refresh could not be confirmed."),
    );
  }
  if (choice.result) {
    nodes.push(...beltDetails(choice.result));
    if (choice.status === "updated") {
      nodes.push(
        el(
          "p",
          {},
          impact.searchBasis !== "unconfirmed" && choice.resultListed
            ? `This version replaces ${identity(impact.reviewed)} in ${search}.`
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
  if (impact.searchBasis === "unconfirmed" || impact.baseChanged === null) {
    nodes.push(
      el(
        "p",
        {},
        "The original's visibility in local search could not be confirmed.",
      ),
    );
  } else if (choice.original) {
    nodes.push(
      el("p", {}, `The original remains available unchanged in ${search}.`),
    );
  } else {
    nodes.push(el("p", {}, `The original is unavailable in ${search}.`));
  }
  if (choice.original) nodes.push(...beltDetails(choice.original));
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
        "This preview leaves your library unchanged. Adding tools does not automatically add stated tasks. After a complete refresh, the picker can work out filters from each belt’s name and description.",
      ),
      ...(impact.searchBasis === "live"
        ? []
        : [
            el(
              "p",
              {},
              "The supplied listing may be out of date. Current search results and picker filters may differ.",
            ),
          ]),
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
