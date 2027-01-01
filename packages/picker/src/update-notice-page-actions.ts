import type { NoticeUnreadChangeInput } from "./notice-unread-change-return.ts";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  refreshNoticeUnreadChanges,
  renderNoticeUnreadChangeReturnPage,
  renderNoticeUnreadChangeReturnUpdate,
  type NoticeUnreadChangeReturnState,
} from "./notice-unread-change-return.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderNodes,
  type ActionValues,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  inspectNoticeToolInputs,
  type NoticeToolDefinitionReader,
} from "./notice-input-inspection.ts";

export type UpdateNoticeSnapshotReader = () =>
  | readonly NoticeUnreadChangeInput[]
  | Promise<readonly NoticeUnreadChangeInput[]>;

/** Connect the unread update warning model to the local picker page. */
export function createUpdateNoticePageActions(
  readSnapshot: UpdateNoticeSnapshotReader,
  readToolDefinitions?: NoticeToolDefinitionReader,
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

  async function renderCurrentUpdate() {
    const update = renderNoticeUnreadChangeReturnUpdate(state);
    if (
      state.mode !== "detail" ||
      state.activeIndex === null ||
      state.entries[state.activeIndex]?.kind !== "tool"
    ) {
      return update;
    }
    const changeKey = state.entries[state.activeIndex].changeKey;
    const section = await inspectNoticeToolInputs(
      state.entries[state.activeIndex],
      readToolDefinitions,
    );
    await reconcile();
    if (
      state.mode !== "detail" ||
      state.activeIndex === null ||
      state.entries[state.activeIndex]?.changeKey !== changeKey
    ) {
      return renderNoticeUnreadChangeReturnUpdate(state);
    }
    const currentUpdate = renderNoticeUnreadChangeReturnUpdate(state);
    return section === null
      ? currentUpdate
      : {
          ...currentUpdate,
          main: `${currentUpdate.main}${renderNodes([section])}`,
        };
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
      "open-change-comparison": (values: ActionValues) =>
        serialized(async () => {
          await reconcile();
          state = applyNoticeUnreadChangeReturnAction(state, values);
          return renderCurrentUpdate();
        }),
      "return-to-change-list": (values: ActionValues) =>
        serialized(async () => {
          await reconcile();
          state = applyNoticeUnreadChangeReturnAction(state, values);
          return renderNoticeUnreadChangeReturnUpdate(state);
        }),
    },
  };
}
