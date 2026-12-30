import { handleUnload, type UnloadDeps } from "./loaded-items.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type UnloadDoubleSubmissionHandler = (
  values: ActionValues,
) => Promise<PickerView>;

function displayedItemId(values: ActionValues): string | null {
  const items = Object.hasOwn(values, "item") ? values.item : undefined;
  if (
    !Array.isArray(items) ||
    items.length !== 1 ||
    typeof items[0] !== "string" ||
    items[0] === ""
  ) {
    return null;
  }
  const actions = Object.hasOwn(values, "action") ? values.action : undefined;
  if (
    actions !== undefined &&
    (actions.length !== 1 || actions[0] !== "unload")
  ) {
    return null;
  }
  return items[0];
}

/** Create one controller for each picker instance. */
export function createUnloadDoubleSubmissionController(
  deps: UnloadDeps,
): UnloadDoubleSubmissionHandler {
  const pending = new Map<string, Promise<PickerView>>();

  return (values) => {
    const id = displayedItemId(values);
    if (id === null) return handleUnload(values, deps);

    const existing = pending.get(id);
    if (existing !== undefined) return existing;

    const request = handleUnload(values, deps);
    pending.set(id, request);
    const clear = () => {
      if (pending.get(id) === request) pending.delete(id);
    };
    void request.then(clear, clear);
    return request;
  };
}
