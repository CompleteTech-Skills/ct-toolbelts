import { sortBySize, type LoadedSnapshot } from "./loaded-items.ts";

/** Describe the actual available rows after an unload, including retained text. */
export function unloadRemainingSizeRank(
  previous: LoadedSnapshot,
  refreshed: LoadedSnapshot,
  removedId: string,
): string {
  const previousById = new Map(
    [...previous.loaded, ...previous.staying].map((row) => [row.id, row]),
  );
  const removed = previousById.get(removedId);
  const refreshedLoadedById = new Map(
    refreshed.loaded.map((row) => [row.id, row]),
  );
  const refreshedStayingById = new Map(
    refreshed.staying.map((row) => [row.id, row]),
  );
  const removedName = removed?.name ?? "The item";
  const remainsInContext =
    refreshedLoadedById.has(removedId) || refreshedStayingById.has(removedId);
  const contextStatus = remainsInContext
    ? `${removedName} remains in context.`
    : `${removedName} does not remain in context.`;

  const ranked = sortBySize(refreshed.loaded);
  if (ranked.length === 0) {
    return refreshed.staying.length === 0
      ? `No loaded items remain and the context is empty. ${contextStatus}`
      : `No loaded items remain; unloaded text still remains in context. ${contextStatus}`;
  }

  const largestTokens = ranked[0].tokens;
  const tied = ranked.filter((row) => row.tokens === largestTokens);
  const labels = tied.map((row) => `${row.kind} ${row.name}`);
  const largest =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  const tieNote =
    tied.length > 1
      ? ` All ${tied.length} items tied at that size are named.`
      : "";
  const removedIsLoaded = refreshedLoadedById.has(removedId);
  const transitionNote =
    previousById.has(removedId) && removedIsLoaded
      ? ` ${removedName} is still loaded after refresh.`
      : "";

  return `Next largest available: ${largest}, about ${largestTokens} tokens. ${contextStatus}${tieNote}${transitionNote}`;
}
