import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary, type BeltOrigin } from "./belt-library.ts";
import { readBelt } from "./belt-reader.ts";

export type LibraryStorageOriginMeasurement = {
  origin: BeltOrigin;
  persistedBytes: number;
  textUtf8Bytes: number;
  characterCount: number;
  overheadBytes: number;
};

export type LibraryStorageMeasurementSample = {
  stage:
    "created" | "replaced" | "replaced-again" | "stale-refused" | "reopened";
  fileCount: number;
  persistedBytes: number;
  submittedTextUtf8Bytes: number;
  sharedOverheadBytes: number;
  files: LibraryStorageOriginMeasurement[];
  staleAttemptTextUtf8Bytes?: number;
};

export type LibraryOriginStorageAmplificationReport = {
  samples: LibraryStorageMeasurementSample[];
  staleReplacementStatus: "changed";
  retainedEntries: {
    origin: BeltOrigin;
    name: string;
    version: string;
    readableAfterReopen: boolean;
  }[];
};

const NAME = "storage-twin";
const VERSION = "1.0.0";
const ORIGINS: readonly BeltOrigin[] = ["saved", "imported"];

function entryId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function makeText(description: string): string {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: example",
    "    repo: github.com/example/skills",
    "    path: skills/example",
    `    commit: ${"a".repeat(40)}`,
    "",
  ].join("\n");
}

const INITIAL_TEXT = makeText(
  "初期の説明 🌱 with enough text to measure both copies",
);
const SHRUNK_TEXT = makeText("短い説明 🪶");
const FINAL_TEXT = makeText(
  "終わりの説明 🧭 grows beyond the short replacement",
);
const STALE_TEXT = makeText("拒否される古い更新内容".repeat(8));

function makeLibrary(root: string) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function measure(
  root: string,
  stage: LibraryStorageMeasurementSample["stage"],
  staleAttemptText?: string,
): Promise<LibraryStorageMeasurementSample> {
  const names = (await readdir(root)).filter((name) => name.endsWith(".json"));
  const files: LibraryStorageOriginMeasurement[] = [];
  for (const origin of ORIGINS) {
    const id = entryId(origin, NAME);
    const filename = `${id}.json`;
    if (!names.includes(filename))
      throw new Error(`Missing ${origin} entry file`);
    const path = join(root, filename);
    const [recordText, info] = await Promise.all([
      readFile(path, "utf8"),
      stat(path),
    ]);
    const record: unknown = JSON.parse(recordText);
    if (!record || typeof record !== "object")
      throw new Error(`Invalid ${origin} record`);
    const value = record as { origin?: unknown; text?: unknown };
    if (value.origin !== origin || typeof value.text !== "string") {
      throw new Error(`Entry attribution mismatch for ${origin}`);
    }
    const textUtf8Bytes = Buffer.byteLength(value.text, "utf8");
    files.push({
      origin,
      persistedBytes: info.size,
      textUtf8Bytes,
      characterCount: value.text.length,
      overheadBytes: info.size - textUtf8Bytes,
    });
  }
  const persistedBytes = files.reduce(
    (sum, file) => sum + file.persistedBytes,
    0,
  );
  const submittedTextUtf8Bytes = files.reduce(
    (sum, file) => sum + file.textUtf8Bytes,
    0,
  );
  return {
    stage,
    fileCount: names.length,
    persistedBytes,
    submittedTextUtf8Bytes,
    sharedOverheadBytes: persistedBytes - submittedTextUtf8Bytes,
    files,
    ...(staleAttemptText === undefined
      ? {}
      : {
          staleAttemptTextUtf8Bytes: Buffer.byteLength(
            staleAttemptText,
            "utf8",
          ),
        }),
  };
}

/** Measures retained library file bytes for same-named saved and imported copies in an isolated library. */
export async function measureLibraryOriginStorageAmplification(): Promise<LibraryOriginStorageAmplificationReport> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-origin-storage-")),
  );
  try {
    const library = makeLibrary(root);
    for (const origin of ORIGINS) {
      const result = await library.put(INITIAL_TEXT, origin);
      if (result.status !== "stored")
        throw new Error(`Could not create ${origin} entry`);
    }
    const samples = [await measure(root, "created")];

    const previous = new Map<BeltOrigin, string>(
      ORIGINS.map((origin) => [origin, INITIAL_TEXT]),
    );
    for (const origin of ORIGINS) {
      const result = await library.replaceIfUnchanged(
        entryId(origin, NAME),
        previous.get(origin)!,
        SHRUNK_TEXT,
        origin,
      );
      if (result.status !== "stored")
        throw new Error(`Could not shrink ${origin} entry`);
      previous.set(origin, SHRUNK_TEXT);
    }
    samples.push(await measure(root, "replaced"));

    for (const origin of ORIGINS) {
      const result = await library.replaceIfUnchanged(
        entryId(origin, NAME),
        previous.get(origin)!,
        FINAL_TEXT,
        origin,
      );
      if (result.status !== "stored")
        throw new Error(`Could not replace ${origin} entry`);
      previous.set(origin, FINAL_TEXT);
    }
    samples.push(await measure(root, "replaced-again"));

    const stale = await library.replaceIfUnchanged(
      entryId("saved", NAME),
      INITIAL_TEXT,
      STALE_TEXT,
      "saved",
    );
    if (stale.status !== "changed")
      throw new Error("Stale replacement was not refused");
    samples.push(await measure(root, "stale-refused", STALE_TEXT));

    const reopened = makeLibrary(root);
    const retainedEntries = [];
    for (const origin of ORIGINS) {
      const entry = await reopened.get(entryId(origin, NAME));
      retainedEntries.push({
        origin,
        name: entry?.name ?? "",
        version: entry?.version ?? "",
        readableAfterReopen: entry?.text === FINAL_TEXT,
      });
    }
    samples.push(await measure(root, "reopened"));
    if (retainedEntries.some((entry) => !entry.readableAfterReopen)) {
      throw new Error(
        "A retained origin entry did not reopen with its final text",
      );
    }
    return { samples, staleReplacementStatus: stale.status, retainedEntries };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
