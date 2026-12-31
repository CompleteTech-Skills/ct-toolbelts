import { isDeepStrictEqual } from "node:util";
import { readBelt, type BeltProblem } from "./belt-reader.ts";
import { projectImportRows, type ImportResult } from "./import-preview.ts";
import type { LibraryEntry, PutResult } from "./belt-library.ts";

export type ReviewedImportLibrary = {
  put(text: string, origin: "imported"): Promise<PutResult>;
};

export type StoreReviewedImportResult =
  | { status: "stored"; entry: LibraryEntry }
  | { status: "conflict"; entry: LibraryEntry }
  | {
      status: "unsuitable";
      preview: Extract<ImportResult, { status: "preview" }>;
      problems: BeltProblem[];
    }
  | { status: "invalid-preview" }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

export async function storeReviewedImport(o: {
  preview: ImportResult;
  choice: "save" | "cancel";
  library: ReviewedImportLibrary;
}): Promise<StoreReviewedImportResult> {
  if (o.choice === "cancel") return { status: "cancelled" };
  if (o.preview.status !== "preview") return { status: "invalid-preview" };

  const checked = readBelt(o.preview.text, "portable");
  if (!checked.ok) {
    return {
      status: "unsuitable",
      preview: o.preview,
      problems: checked.problems,
    };
  }
  if (JSON.stringify(checked.belt) !== JSON.stringify(o.preview.belt)) {
    return { status: "invalid-preview" };
  }
  if (!isDeepStrictEqual(projectImportRows(checked.belt), o.preview.rows)) {
    return { status: "invalid-preview" };
  }

  try {
    const result = await o.library.put(o.preview.text, "imported");
    if (result.status === "stored") return result;
    if (result.status === "exists")
      return { status: "conflict", entry: result.entry };
    return {
      status: "failed",
      message: "The reviewed belt could not be stored because it is invalid.",
    };
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "Unknown write error.";
    return {
      status: "failed",
      message: `Could not store the reviewed belt: ${detail}`,
    };
  }
}
