/**
 * Halo OS window history stack — pure state transitions.
 *
 * The stack is an ordered list of opened app ids plus a cursor. Opening an
 * app truncates any forward history (browser semantics), back moves the
 * cursor, close removes the current entry, minimise keeps the stack and
 * moves the cursor to -1 so the window can be restored.
 */
export type WindowState = { stack: string[]; index: number };

export const EMPTY_WINDOW_STATE: WindowState = { stack: [], index: -1 };

export function openWindow(state: WindowState, id: string): WindowState {
  if (state.index >= 0 && state.stack[state.index] === id) return state;
  const stack = [...state.stack.slice(0, state.index + 1), id];
  return { stack, index: stack.length - 1 };
}

export function backWindow(state: WindowState): WindowState {
  return state.index > 0 ? { ...state, index: state.index - 1 } : state;
}

export function closeWindow(state: WindowState): WindowState {
  if (state.index < 0) return state;
  const stack = state.stack.filter((_, i) => i !== state.index);
  return { stack, index: Math.min(state.index - 1, stack.length - 1) };
}

export function minimiseWindow(state: WindowState): WindowState {
  return { ...state, index: -1 };
}

export function restoreWindow(state: WindowState): WindowState {
  return state.stack.length ? { ...state, index: state.stack.length - 1 } : state;
}

export function activeWindow(state: WindowState): string | null {
  return state.index >= 0 ? state.stack[state.index] ?? null : null;
}

export function canGoBack(state: WindowState): boolean {
  return state.index > 0;
}

export function serialiseWindowState(state: WindowState): string {
  return JSON.stringify(state);
}

export function parseWindowState(raw: string | null, isKnown: (id: string) => boolean): WindowState {
  if (!raw) return EMPTY_WINDOW_STATE;
  try {
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    const stack = (Array.isArray(parsed.stack) ? parsed.stack : []).filter((id): id is string => typeof id === 'string' && isKnown(id));
    const rawIndex = Number(parsed.index);
    const index = Number.isFinite(rawIndex) ? Math.min(Math.max(-1, rawIndex), stack.length - 1) : stack.length - 1;
    return { stack, index };
  } catch {
    return EMPTY_WINDOW_STATE;
  }
}
