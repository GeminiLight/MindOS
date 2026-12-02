/**
 * The vault index, as seen by WYSIWYG node views.
 *
 * Editor nodes are rendered by ProseMirror node views — plain DOM, outside
 * React — so they cannot read the `VaultIndexProvider` context. The editor
 * component publishes the index here; node views read it when they render and
 * re-render when it changes (it starts null and loads asynchronously), which
 * is how a wiki link learns whether its target exists.
 */

import type { VaultIndex } from '@/components/markdown/VaultMarkdown';

let current: VaultIndex = null;
const listeners = new Set<() => void>();

export function getEditorVaultIndex(): VaultIndex {
  return current;
}

export function setEditorVaultIndex(index: VaultIndex): void {
  if (index === current) return;
  current = index;
  for (const listener of [...listeners]) listener();
}

/** Returns an unsubscribe function. */
export function subscribeEditorVaultIndex(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
