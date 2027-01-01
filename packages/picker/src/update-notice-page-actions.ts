import type { NoticeUnreadChangeInput } from "./notice-unread-change-return.ts";
import {
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  refreshNoticeUnreadChanges,
  renderNoticeUnreadChangeReturnPage,
  renderNoticeUnreadChangeReturnUpdate,
  type NoticeUnreadChangeReturnState,
} from "./notice-unread-change-return.ts";
import type { ActionValues } from "./picker-view.ts";
import { PICKER_SCRIPT, PICKER_STYLE } from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";

export type UpdateNoticeSnapshotReader = () =>
  | readonly NoticeUnreadChangeInput[]
  | Promise<readonly NoticeUnreadChangeInput[]>;

function captureSubmission(values: ActionValues): ActionValues {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return {};
  }

  function copySingleField(key: string): readonly string[] {
    if (!Object.hasOwn(values, key)) return [];
    const field = values[key];
    return Array.isArray(field) && field.length === 1 ? [field[0]] : [];
  }

  const action = copySingleField("action");
  return action[0] === OPEN_CHANGE_COMPARISON_ACTION
    ? { action, change: copySingleField("change") }
    : { action };
}

/** Connect the unread update warning model to the local picker page. */
export function createUpdateNoticePageActions(
  readSnapshot: UpdateNoticeSnapshotReader,
): PickerHandlers {
  if (typeof readSnapshot !== "function") {
    throw new TypeError("Update notice snapshot reader must be a function");
  }

  let state: NoticeUnreadChangeReturnState = createNoticeUnreadChangeReturn([]);
  let pending: Promise<void> = Promise.resolve();

  async function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function reconcile(): Promise<void> {
    const snapshot = await readSnapshot();
    state = refreshNoticeUnreadChanges(state, snapshot);
  }

  function handleAction(values: ActionValues) {
    // The caller may reuse the form while earlier requests or this read are pending.
    const submitted = captureSubmission(values);
    return serialized(async () => {
      await reconcile();
      state = applyNoticeUnreadChangeReturnAction(state, submitted);
      return renderNoticeUnreadChangeReturnUpdate(state);
    });
  }

  return {
    page: () =>
      serialized(async () => {
        await reconcile();
        return renderNoticeUnreadChangeReturnPage(state);
      }),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [OPEN_CHANGE_COMPARISON_ACTION]: handleAction,
      [RETURN_TO_CHANGE_LIST_ACTION]: handleAction,
    },
  };
}
