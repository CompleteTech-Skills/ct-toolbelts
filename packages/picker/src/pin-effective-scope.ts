import {
  openPinStore,
  type PinAgent,
  type SavedPin,
} from "../../core/src/pin-store.ts";

export type PinEffectiveScopeInput = {
  pins: readonly SavedPin[];
  agent: PinAgent;
  project: string | null;
  removing: SavedPin;
};

export type PinEffectiveScope = {
  belt: string;
  remainsPinned: boolean;
  remainingScopes: Array<
    | { kind: "every-session"; project: null }
    | { kind: "project"; project: string }
  >;
};

export type PinEffectiveScopePreview = {
  currentBelts: string[];
  nextSessionBelts: string[];
  belts: PinEffectiveScope[];
  unaffectedAgents: SavedPin[];
};

function memoryStore(pins: readonly SavedPin[]) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

/** Preview the next session after removing one saved pin, without changing the supplied records. */
export async function previewPinEffectiveScope(
  input: PinEffectiveScopeInput,
): Promise<PinEffectiveScopePreview> {
  const store = memoryStore(input.pins);
  const currentBelts = await store.forSession(input.agent, input.project);
  await store.unpin(input.removing);
  const nextSessionBelts = await store.forSession(input.agent, input.project);
  const remaining = await store.list();
  const effective = new Set(nextSessionBelts);

  const remainingScopes: SavedPin[] = [];
  for (const pin of remaining) {
    if (pin.agent !== input.agent || !effective.has(pin.belt)) continue;
    const scopeStore = memoryStore([pin]);
    if (
      (await scopeStore.forSession(input.agent, input.project)).includes(
        pin.belt,
      )
    ) {
      remainingScopes.push(pin);
    }
  }

  const belts = currentBelts.map((belt) => {
    const scopes = remainingScopes
      .filter((pin) => pin.belt === belt)
      .map((pin) =>
        pin.project === null
          ? ({ kind: "every-session", project: null } as const)
          : ({ kind: "project", project: pin.project } as const),
      );
    return { belt, remainsPinned: scopes.length > 0, remainingScopes: scopes };
  });

  return {
    currentBelts,
    nextSessionBelts,
    belts,
    unaffectedAgents: input.pins
      .filter((pin) => pin.agent !== input.agent)
      .map((pin) => ({ ...pin })),
  };
}
