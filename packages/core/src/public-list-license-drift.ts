import type { BeltList } from "./belt-list.ts";

export type PublicListLicenseDeclaration = {
  version: string;
  license?: string;
};

export type PublicListLicenseDrift =
  | {
      beltName: string;
      change: "added";
      current: PublicListLicenseDeclaration;
    }
  | {
      beltName: string;
      change: "removed";
      previous: PublicListLicenseDeclaration;
    }
  | {
      beltName: string;
      change: "changed";
      previous: PublicListLicenseDeclaration;
      current: PublicListLicenseDeclaration;
    };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function declaration(
  entry: BeltList["belts"][number],
): PublicListLicenseDeclaration {
  return {
    version: entry.belt.version,
    ...(entry.belt.license !== undefined
      ? { license: entry.belt.license }
      : {}),
  };
}

/** Compare validated public belt list snapshots by belt name and exact license text. */
export function comparePublicListLicenseDrift(
  previous: BeltList,
  current: BeltList,
): PublicListLicenseDrift[] {
  const previousByName = new Map(
    previous.belts.map((entry) => [entry.belt.name, entry] as const),
  );
  const currentByName = new Map(
    current.belts.map((entry) => [entry.belt.name, entry] as const),
  );
  const names = [
    ...new Set([...previousByName.keys(), ...currentByName.keys()]),
  ].sort(compareCodeUnits);
  const changes: PublicListLicenseDrift[] = [];

  for (const beltName of names) {
    const before = previousByName.get(beltName);
    const after = currentByName.get(beltName);
    if (before === undefined && after !== undefined) {
      changes.push({
        beltName,
        change: "added",
        current: declaration(after),
      });
    } else if (before !== undefined && after === undefined) {
      changes.push({
        beltName,
        change: "removed",
        previous: declaration(before),
      });
    } else if (
      before !== undefined &&
      after !== undefined &&
      before.belt.license !== after.belt.license
    ) {
      changes.push({
        beltName,
        change: "changed",
        previous: declaration(before),
        current: declaration(after),
      });
    }
  }

  return changes;
}
