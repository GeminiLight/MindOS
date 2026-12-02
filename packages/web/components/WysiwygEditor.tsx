'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type MutableRefObject } from 'react';
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react';
import '@milkdown/crepe/theme/common/style.css';
import '@/styles/milkdown-overrides.css';
import { shouldHandleSmoothNavigation, useSmoothRouterPush } from '@/hooks/useSmoothRouterPush';
import { resolveMarkdownInternalHref } from '@/lib/markdown-links';
import { useEditorTheme } from '@/lib/stores/editor-theme-store';
import { twemojiToNative } from '@/lib/twemoji';
import { useVaultIndex } from '@/components/markdown/VaultMarkdown';
import { createMindosCrepe } from '@/lib/editor/create-crepe';
import { setEditorVaultIndex } from '@/lib/editor/vault-index-store';
import { requestSearchQuery } from '@/lib/search-events';
import { restoreObsidianSyntax } from '@/lib/markdown/preserve-obsidian-syntax';

interface InnerEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  userInteractedRef: MutableRefObject<boolean>;
  editorReadyForPointerRef: MutableRefObject<boolean>;
}

function InnerEditor({
  value,
  onChange,
  userInteractedRef,
  editorReadyForPointerRef,
}: InnerEditorProps) {
  const onChangeRef = useRef(onChange);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEditor((root) => {
    // Registers the Obsidian syntax nodes, so links, tags, callouts and block
    // ids render here and are written back verbatim.
    const crepe = createMindosCrepe(root, value);

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => {
        // Obsidian syntax is parsed into nodes and written back verbatim. This
        // restore step is the safety net for text the input rules did not turn
        // into nodes (e.g. pasted plain text), which the writer would escape.
        // `value` is captured once at mount, so it is the note as loaded.
        const nextMarkdown = restoreObsidianSyntax(twemojiToNative(markdown), value);
        if (!userInteractedRef.current) {
          editorReadyForPointerRef.current = true;
          return;
        }
        onChangeRef.current(nextMarkdown);
      });
    });

    return crepe;
  }, []);

  return <Milkdown />;
}

interface WysiwygEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  sourcePath?: string;
}

export default function WysiwygEditor({ value, onChange, sourcePath = '' }: WysiwygEditorProps) {
  const theme = useEditorTheme(s => s.theme);
  const smoothPush = useSmoothRouterPush();
  const userInteractedRef = useRef(false);
  const editorReadyForPointerRef = useRef(false);

  // Editor node views live outside React; publish the vault index so wiki
  // links can resolve their targets and mark missing ones.
  const vaultIndex = useVaultIndex(value);
  useEffect(() => { setEditorVaultIndex(vaultIndex); }, [vaultIndex]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      editorReadyForPointerRef.current = true;
    }, 1500);
    return () => window.clearTimeout(handle);
  }, []);

  const markTextEditingIntent = useCallback(() => {
    userInteractedRef.current = true;
    editorReadyForPointerRef.current = true;
  }, []);

  const markPointerEditingIntent = useCallback(() => {
    if (editorReadyForPointerRef.current) {
      userInteractedRef.current = true;
    }
  }, []);

  const handleLinkClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!shouldHandleSmoothNavigation(event)) return;
    const target = event.target instanceof Element ? event.target : null;
    // A tag has no vault path: clicking it searches for the tag.
    const tag = target?.closest('[data-tag]')?.getAttribute('data-tag');
    if (tag) {
      event.preventDefault();
      requestSearchQuery(`#${tag}`);
      return;
    }
    const anchor = target?.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const href = anchor.getAttribute('href') ?? '';
    const resolvedHref = resolveMarkdownInternalHref(href, sourcePath);
    if (!resolvedHref?.startsWith('/view/')) return;
    event.preventDefault();
    smoothPush(resolvedHref);
  }, [smoothPush, sourcePath]);

  return (
    <div
      className="wysiwyg-wrapper min-h-[50vh] overflow-visible"
      data-editor-theme={theme}
      onBeforeInputCapture={markTextEditingIntent}
      onCompositionStartCapture={markTextEditingIntent}
      onDropCapture={markTextEditingIntent}
      onInputCapture={markTextEditingIntent}
      onKeyDownCapture={markTextEditingIntent}
      onPasteCapture={markTextEditingIntent}
      onPointerDownCapture={markPointerEditingIntent}
      onClickCapture={handleLinkClick}
    >
      <MilkdownProvider>
        <InnerEditor
          value={value}
          onChange={onChange}
          userInteractedRef={userInteractedRef}
          editorReadyForPointerRef={editorReadyForPointerRef}
        />
      </MilkdownProvider>
    </div>
  );
}
