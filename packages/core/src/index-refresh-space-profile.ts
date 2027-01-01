import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type IndexFile,
} from "./local-index.ts";

export type RefreshSpaceStep = {
  name: string;
  completed: boolean;
  previousCommittedBytes: number;
  stagedReplacementBytes: number;
  finalCommittedBytes: number;
  /** Sum of old and staged UTF-8 file lengths; not allocated disk blocks. */
  computedLogicalPeakUpperBoundBytes: number;
  finalEntryCount: number;
  reopenEntryCount: number;
  queryableVerified: boolean;
};

export type IndexRefreshSpaceProfile = {
  initialEntries: number;
  steps: RefreshSpaceStep[];
};

function generatedEntries(count: number, revision: string): IndexEntry[] {
  return Array.from({ length: count }, (_, index) =>
    checkIndexEntry({
      id: `skill:space-profile:${String(index).padStart(5, "0")}`,
      name: `Generated profile entry ${index}`,
      description: `Synthetic ${revision} entry ${index} — café data for UTF-8 sizing`,
      version: revision,
      kind: { value: "skill", origin: "stated" },
      category: { value: "data-and-analysis", origin: "stated" },
      sources: { value: ["https://example.test/generated"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    }),
  );
}

function instrument(file: IndexFile, filename: string) {
  let interruptNextReplacement = false;
  let lastMeasurement = {
    previousCommittedBytes: 0,
    stagedReplacementBytes: 0,
  };
  const measured: IndexFile = {
    read: () => file.read(),
    async replace(text) {
      const previousText = await file.read();
      const previousCommittedBytes = Buffer.byteLength(
        previousText ?? "",
        "utf8",
      );
      const stagedReplacementBytes = Buffer.byteLength(text, "utf8");
      lastMeasurement = { previousCommittedBytes, stagedReplacementBytes };
      if (interruptNextReplacement) {
        interruptNextReplacement = false;
        const stagedPath = `${filename}.profile-interrupted.tmp`;
        try {
          await writeFile(stagedPath, text, { encoding: "utf8", flag: "wx" });
          throw new Error("synthetic interruption after stage write");
        } finally {
          await rm(stagedPath, { force: true });
        }
      }
      await file.replace(text);
    },
  };
  if (file.withLock)
    measured.withLock = (operation) => file.withLock!(operation);
  return {
    file: measured,
    interruptNext() {
      interruptNextReplacement = true;
    },
    measurement() {
      return { ...lastMeasurement };
    },
  };
}

async function committedBytes(filename: string): Promise<number> {
  try {
    return (await stat(filename)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

function verifyContents(
  index: Awaited<ReturnType<typeof openLocalIndex>>,
  count: number,
) {
  const entries = index.all();
  if (entries.length !== count) return false;
  for (const position of new Set([0, Math.floor(count / 2), count - 1])) {
    if (
      position >= 0 &&
      !index.get(`skill:space-profile:${String(position).padStart(5, "0")}`)
    )
      return false;
  }
  return true;
}

export async function runIndexRefreshSpaceProfile(): Promise<IndexRefreshSpaceProfile> {
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "ct-index-refresh-space-"),
  );
  const filename = path.join(root, "index.json");
  const baseFile = nodeIndexFile(filename);
  const measuredFile = instrument(baseFile, filename);
  const index = await openLocalIndex(measuredFile.file);
  const initial = generatedEntries(10_000, "1.0.0");
  const steps: RefreshSpaceStep[] = [];

  const publish = async (
    name: string,
    entries: IndexEntry[],
    interrupt = false,
  ) => {
    if (interrupt) measuredFile.interruptNext();
    try {
      await index.replaceScope("skill:space-profile", entries);
    } catch (error) {
      if (
        !interrupt ||
        !(error instanceof Error) ||
        !error.message.includes("synthetic interruption")
      )
        throw error;
      const { previousCommittedBytes, stagedReplacementBytes } =
        measuredFile.measurement();
      const reopened = await openLocalIndex(baseFile);
      const reopenEntryCount = reopened.all().length;
      steps.push({
        name,
        completed: false,
        previousCommittedBytes,
        stagedReplacementBytes,
        finalCommittedBytes: await committedBytes(filename),
        computedLogicalPeakUpperBoundBytes:
          previousCommittedBytes + stagedReplacementBytes,
        finalEntryCount: reopenEntryCount,
        reopenEntryCount,
        queryableVerified: verifyContents(reopened, reopenEntryCount),
      });
      return;
    }
    const { previousCommittedBytes, stagedReplacementBytes } =
      measuredFile.measurement();
    const reopened = await openLocalIndex(baseFile);
    const reopenEntryCount = reopened.all().length;
    const finalCommittedBytes = await committedBytes(filename);
    const queryableVerified = verifyContents(reopened, entries.length);
    if (!queryableVerified)
      throw new Error(`Reopened index query verification failed after ${name}`);
    steps.push({
      name,
      completed: true,
      previousCommittedBytes,
      stagedReplacementBytes,
      finalCommittedBytes,
      computedLogicalPeakUpperBoundBytes:
        previousCommittedBytes + stagedReplacementBytes,
      finalEntryCount: entries.length,
      reopenEntryCount,
      queryableVerified,
    });
  };

  try {
    await publish("seed", initial);
    await publish("growth", generatedEntries(12_000, "2.0.0"));
    await publish("shrinkage", generatedEntries(6_000, "3.0.0"));
    await publish(
      "interrupted replacement",
      generatedEntries(7_000, "4.0.0"),
      true,
    );
    await publish("successful retry", generatedEntries(10_000, "5.0.0"));
    return {
      initialEntries: initial.length,
      steps: steps.filter((step) => step.name !== "seed"),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
