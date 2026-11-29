/**
 * What the plugin view should show when it opens. Button handlers in index.js
 * set it before showing the view; the host keeps the JS runtime alive between
 * taps, so App may already be mounted (same pattern as send-to-mac's uiState).
 */
export type Mode = 'home' | 'fetch' | 'notice';

export interface ViewRequest {
  mode: Mode;
  notice: string | null;
  /** Bumped on every request so App reacts even when the mode repeats. */
  seq: number;
}

let current: ViewRequest = {mode: 'home', notice: null, seq: 0};
const listeners = new Set<(r: ViewRequest) => void>();

export function requestView(mode: Mode, notice: string | null = null): void {
  current = {mode, notice, seq: current.seq + 1};
  listeners.forEach(l => l(current));
}

export function currentView(): ViewRequest {
  return current;
}

export function onViewRequest(l: (r: ViewRequest) => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
