/**
 * The one place the WYSIWYG editor is configured.
 *
 * `WysiwygEditor` and the editor tests both build Crepe through this factory,
 * so round-trip tests exercise exactly the configuration users get — including
 * the Obsidian syntax plugins, which must be registered before `create()`.
 */

import { Crepe, CrepeFeature } from '@milkdown/crepe';
import { obsidianEditorPlugins } from './obsidian-milkdown';

export function createMindosCrepe(root: HTMLElement, defaultValue: string): Crepe {
  const crepe = new Crepe({
    root,
    defaultValue,
    featureConfigs: {
      [CrepeFeature.CodeMirror]: {
        onCopy: (code: string) => {
          navigator.clipboard?.writeText(code).catch(() => {});
        },
      },
    },
  });
  crepe.editor.use(obsidianEditorPlugins);
  return crepe;
}
