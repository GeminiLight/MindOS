'use client';

import { useState, useTransition, useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Edit3, Save, X, Loader2, LayoutTemplate, ArrowLeft, Share2, FileText, Code, MoreHorizontal, Copy, Pencil, Trash2, Star, Download, Eye, PanelLeft, PanelRightOpen, Puzzle, ChevronDown, History, ListChecks, Wand2 } from 'lucide-react';
import { lazy } from 'react';
import MarkdownView from '@/components/MarkdownView';
import JsonView from '@/components/JsonView';
import CsvView from '@/components/CsvView';
import Backlinks from '@/components/Backlinks';
import { useRendererState } from '@/lib/renderers/useRendererState';
import '@/lib/renderers/index';
import Breadcrumb from '@/components/Breadcrumb';
import MarkdownEditor, { MdViewMode } from '@/components/MarkdownEditor';
import LinterFixReviewPanel from '@/components/obsidian/LinterFixReviewPanel';
import ObsidianLinterProfileMenu from '@/components/obsidian/ObsidianLinterProfileMenu';
import EditorWrapper from '@/components/EditorWrapper';
import TableOfContents, {
  parseTableOfContentsHeadings,
  readTableOfContentsCollapsed,
  subscribeTableOfContentsCollapsed,
} from '@/components/TableOfContents';
import FindInPage from '@/components/FindInPage';
import { resolveRenderer, isRendererEnabled } from '@/lib/renderers/registry';
import { encodePath } from '@/lib/utils';
import { useLocale } from '@/lib/stores/locale-store';
import DirPicker from '@/components/DirPicker';
import { renameFileAction, deleteFileAction, undoDeleteAction } from '@/lib/actions';
import { toast } from '@/lib/toast';
import { ConfirmDialog } from '@/components/agents/AgentsPrimitives';
import { buildLineDiff } from '@/components/changes/line-diff';
import { usePinnedFiles } from '@/lib/hooks/usePinnedFiles';
import ExportModal from '@/components/ExportModal';
import { useEditorTheme } from '@/lib/stores/editor-theme-store';
import { twemojiToNative } from '@/lib/twemoji';
import { hasMarkdownFrontmatterFence, splitMarkdownFrontmatter } from '@geminilight/mindos/foundation/markdown';
import { isPathAffected, notifyFilesChanged, subscribeFilesChanged } from '@/lib/files-changed';
import { closeByKey, keepTab, openTab } from '@/lib/workspace-tabs';
import { fetchPluginViewSurfacesForExtension, pluginViewSurfaceHref } from '@/lib/plugins/client';
import { agentReviewHref } from '@/lib/agent-review-links';
import { useAgentChangeReview } from '@/hooks/useAgentChangeReview';
import { refreshPreservingDocumentScroll } from '@/lib/scroll-preservation';
import {
  buildObsidianLinterSandboxContributions,
  previewObsidianLinterFixes,
} from '@/lib/obsidian-compat/linter-adapter';
import { useObsidianLinterProfile } from '@/lib/stores/obsidian-linter-profile-store';
import type { PluginSurface } from '@/lib/plugins/surfaces';
import type { BrowserEditorSandboxContribution } from '@/lib/obsidian-compat/browser-editor-sandbox';

// Stable empty default so the CodeMirror sandbox compartment is not
// reconfigured on every keystroke when the linter preview is off.
const EMPTY_CONTRIBUTIONS: BrowserEditorSandboxContribution[] = [];

import { useNoteDraft } from '@/lib/hooks/useNoteDraft';

interface ViewPageClientProps {
  filePath: string;
  content: string;
  extension: string;
  saveAction: (content: string) => Promise<void>;
  appendRowAction?: (newRow: string[]) => Promise<{ newContent: string }>;
  initialEditing?: boolean;
  isDraft?: boolean;
  draftScope?: string;
  draftDirectories?: string[];
  createDraftAction?: (targetPath: string, content: string) => Promise<void>;
}

function useDeferredFileBodyReady(filePath: string): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    let cancelled = false;
    let firstFrame: number | null = null;
    let secondFrame: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (!cancelled) setReady(true);
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      firstFrame = window.requestAnimationFrame(() => {
        secondFrame = window.requestAnimationFrame(finish);
      });
    } else {
      fallbackTimer = setTimeout(finish, 0);
    }

    return () => {
      cancelled = true;
      if (firstFrame !== null) window.cancelAnimationFrame(firstFrame);
      if (secondFrame !== null) window.cancelAnimationFrame(secondFrame);
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [filePath]);

  return ready;
}

function FileBodyWarmup({ isMarkdown, editing }: { isMarkdown: boolean; editing: boolean }) {
  return (
    <div className="content-width" aria-busy="true" data-file-body-warmup>
      <div className="space-y-5 animate-pulse">
        <div className="h-4 w-44 rounded bg-muted/80" />
        {isMarkdown && editing ? (
          <div className="h-[52vh] rounded-xl border border-border bg-muted/35" />
        ) : (
          <div className="space-y-3">
            <div className="h-3.5 w-full rounded bg-muted/70" />
            <div className="h-3.5 w-11/12 rounded bg-muted/70" />
            <div className="h-3.5 w-3/4 rounded bg-muted/70" />
            <div className="mt-5 h-28 rounded-lg border border-border/60 bg-muted/35" />
          </div>
        )}
      </div>
    </div>
  );
}

function CsvRawSource({ content }: { content: string }) {
  return (
    <div data-testid="csv-raw-source" className="rounded-lg border border-border bg-card">
      <div className="flex h-9 items-center justify-between border-b border-border px-3">
        <span className="text-xs font-medium text-muted-foreground">CSV source</span>
        <span className="text-2xs font-mono uppercase tracking-[0.08em] text-muted-foreground/60">raw</span>
      </div>
      <pre className="max-h-[70vh] overflow-auto px-4 py-3 text-xs leading-relaxed text-foreground">
        <code className="font-mono whitespace-pre">{content || ''}</code>
      </pre>
    </div>
  );
}

const MARKDOWN_VIEW_MODE_STORAGE_KEY = 'md-view-mode';

function normalizeMarkdownModePreference(value: string | null): MdViewMode {
  if (value === 'preview' || value === 'source' || value === 'wysiwyg') return value;
  return 'wysiwyg';
}

function readMarkdownModePreference(): MdViewMode {
  if (typeof window === 'undefined') return 'wysiwyg';
  try {
    return normalizeMarkdownModePreference(window.localStorage.getItem(MARKDOWN_VIEW_MODE_STORAGE_KEY));
  } catch {
    // Storage blocked (e.g. Safari "block all cookies"); use the default mode.
    return 'wysiwyg';
  }
}

function hasUnsafeMarkdownFrontmatterFence(content: string): boolean {
  return hasMarkdownFrontmatterFence(content) && splitMarkdownFrontmatter(content).frontmatter === null;
}

/**
 * Initial editing/mode state for a file. `preferredMode` is passed in rather
 * than read here: the first render must use the server-stable default
 * (`'wysiwyg'`) so SSR HTML and the hydration render agree; the stored
 * preference is applied afterwards (see the layout effect in the component).
 */
function resolveMarkdownStartState(
  isBinaryFile: boolean,
  isMarkdown: boolean,
  initialEditing: boolean,
  content: string,
  preferredMode: MdViewMode,
): { editing: boolean; mode: MdViewMode } {
  if (isBinaryFile || !isMarkdown) {
    return { editing: !isBinaryFile && (initialEditing || content === ''), mode: 'wysiwyg' };
  }

  const hasUnsafeFrontmatter = hasUnsafeMarkdownFrontmatterFence(content);
  const mustEdit = initialEditing || content === '';

  if (mustEdit) {
    return { editing: true, mode: preferredMode === 'source' || hasUnsafeFrontmatter ? 'source' : 'wysiwyg' };
  }

  const safeMode = preferredMode === 'wysiwyg' && hasUnsafeFrontmatter ? 'source' : preferredMode;
  return { editing: safeMode !== 'preview', mode: safeMode };
}

function scheduleViewIdleWork(callback: () => void): () => void {
  const idleWindow = typeof window !== 'undefined'
    ? window as Window & typeof globalThis & {
      requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    }
    : null;

  if (idleWindow?.requestIdleCallback) {
    const handle = idleWindow.requestIdleCallback(() => callback(), { timeout: 800 });
    return () => idleWindow.cancelIdleCallback?.(handle);
  }

  const handle = setTimeout(callback, 0);
  return () => clearTimeout(handle);
}

export default function ViewPageClient({
  filePath,
  content,
  extension,
  saveAction,
  appendRowAction,
  initialEditing = false,
  isDraft = false,
  draftScope,
  draftDirectories = [],
  createDraftAction,
}: ViewPageClientProps) {
  const { t } = useLocale();
  const { isPinned, togglePin } = usePinnedFiles();
  const pinned = isPinned(filePath);
  const agentReview = useAgentChangeReview({ path: filePath, enabled: !isDraft, limit: 40 });
  const hasPendingAgentReview = agentReview.unreadAgentCount > 0;
  const [exportOpen, setExportOpen] = useState(false);
  const editorTheme = useEditorTheme(s => s.theme);
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const [useRaw, setUseRaw] = useRendererState<boolean>('_raw', filePath, false);
  // Graph mode — per-view, resets when navigating to a different file
  const [graphMode, setGraphMode] = useState(false);
  const router = useRouter();
  const isBinaryFile = [
    'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico',
    'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac',
    'mp4', 'webm', 'mov', 'mkv',
  ].includes(extension);
  const isMarkdown = extension === 'md';
  const isCsv = extension === 'csv';
  const isCsvLiveSurface = isCsv && !isDraft;
  const fileBodyReady = useDeferredFileBodyReady(filePath);
  const [editing, setEditing] = useState(() => {
    if (isCsvLiveSurface) return false;
    return resolveMarkdownStartState(isBinaryFile, isMarkdown, initialEditing, content, 'wysiwyg').editing;
  });
  const [editContent, setEditContent] = useState(content);
  const [savedContent, setSavedContent] = useState(content);
  const normalizedSavedMarkdown = useMemo(
    () => isMarkdown && fileBodyReady ? twemojiToNative(savedContent) : savedContent,
    [isMarkdown, fileBodyReady, savedContent],
  );
  const keepCurrentTab = useCallback(() => {
    keepTab(`doc:${filePath}`);
  }, [filePath]);
  const keepDocTab = useCallback((targetPath: string) => {
    openTab('doc', targetPath, targetPath.split('/').pop() || targetPath);
  }, []);
  const retargetKeptDocTab = useCallback((oldPath: string, newPath: string) => {
    closeByKey('doc', oldPath);
    keepDocTab(newPath);
  }, [keepDocTab]);
  const selfSavedPathsRef = useRef<Set<string>>(new Set());
  const notifySelfSavedFile = useCallback((targetPath = filePath) => {
    selfSavedPathsRef.current.add(targetPath);
    notifyFilesChanged([targetPath]);
  }, [filePath]);
  const refreshCurrentView = useCallback((options: { preserveScroll?: boolean } = {}) => {
    if (options.preserveScroll) {
      refreshPreservingDocumentScroll(() => router.refresh());
      return;
    }
    router.refresh();
  }, [router]);

  // Sync savedContent when server re-renders with new content (e.g. after router.refresh)
  const serverContentRef = useRef(content);
  useEffect(() => {
    if (content !== serverContentRef.current) {
      serverContentRef.current = content;
      if (!editing) {
        setSavedContent(content);
      }
    }
  }, [content, editing]);
  const [isPending, startTransition] = useTransition();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Auto-save for Markdown files — debounce 1s after each change
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSavingRef = useRef(false);
  const mountedRef = useRef(true);
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  // Latest values for the unmount flush (effects capture stale closures).
  const autoSaveSnapshotRef = useRef({ editContent, savedContent, editing, isMarkdown, isDraft, saveAction });
  useEffect(() => {
    autoSaveSnapshotRef.current = { editContent, savedContent, editing, isMarkdown, isDraft, saveAction };
  }, [editContent, savedContent, editing, isMarkdown, isDraft, saveAction]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Navigating away with a pending debounce would silently drop the last
      // edit; fire a final fire-and-forget save with the latest content.
      const latest = autoSaveSnapshotRef.current;
      if (latest.isMarkdown && latest.editing && !latest.isDraft && latest.editContent !== latest.savedContent) {
        void latest.saveAction(twemojiToNative(latest.editContent)).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (!isMarkdown || !editing || isDraft || editContent === savedContent) {
      return;
    }
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    const run = async () => {
      if (autoSavingRef.current) {
        // A save is still in flight; try again shortly instead of dropping this edit.
        autoSaveTimerRef.current = setTimeout(run, 1000);
        return;
      }
      autoSavingRef.current = true;
      try {
        if (!mountedRef.current) return;
        setAutoSaveStatus('saving');
        const cleanContent = twemojiToNative(editContent);
        keepCurrentTab();
        await saveAction(cleanContent);
        if (!mountedRef.current) return;
        setSavedContent(cleanContent);
        setSaveError(null);
        notifySelfSavedFile();
        setAutoSaveStatus('saved');
        setTimeout(() => {
          if (mountedRef.current) setAutoSaveStatus('idle');
        }, 1500);
      } catch (err) {
        if (mountedRef.current) {
          setAutoSaveStatus('idle');
          setSaveError(err instanceof Error ? err.message : 'Failed to save');
        }
      } finally {
        autoSavingRef.current = false;
      }
    };
    autoSaveTimerRef.current = setTimeout(run, 1000);
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, [editContent, savedContent, editing, isMarkdown, isDraft, saveAction, keepCurrentTab, notifySelfSavedFile]);
  const [mdViewMode, setMdViewModeState] = useState<MdViewMode>(() => {
    return resolveMarkdownStartState(isBinaryFile, isMarkdown, initialEditing, content, 'wysiwyg').mode;
  });
  // Apply the stored mode preference once, after mount. A layout effect runs
  // before paint, so a "preview" user never sees the editor flash, while the
  // SSR HTML and the hydration render stay identical (no localStorage in render).
  const storedPreferenceAppliedRef = useRef(false);
  useLayoutEffect(() => {
    if (storedPreferenceAppliedRef.current) return;
    storedPreferenceAppliedRef.current = true;
    const preferredMode = readMarkdownModePreference();
    if (preferredMode === 'wysiwyg') return;
    const next = resolveMarkdownStartState(isBinaryFile, isMarkdown, initialEditing, content, preferredMode);
    setMdViewModeState(next.mode);
    if (!isCsvLiveSurface) setEditing(next.editing);
  }, [content, initialEditing, isBinaryFile, isCsvLiveSurface, isMarkdown]);
  const setMdViewMode = useCallback((mode: MdViewMode) => {
    setMdViewModeState(mode);
    try {
      localStorage.setItem(MARKDOWN_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Persisting the preference is best-effort.
    }
  }, []);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeButtonRef = useRef<HTMLButtonElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const obsidianLinterProfile = useObsidianLinterProfile();
  const [linterPreviewEnabled, setLinterPreviewEnabled] = useState(false);
  const [linterFixReviewOpen, setLinterFixReviewOpen] = useState(false);
  const previousFilePathRef = useRef(filePath);
  useEffect(() => {
    if (previousFilePathRef.current === filePath) return;
    previousFilePathRef.current = filePath;
    serverContentRef.current = content;
    setEditContent(content);
    setSavedContent(content);
    setSaveError(null);
    setSaveSuccess(false);
    setAutoSaveStatus('idle');
    setGraphMode(false);
    setModeMenuOpen(false);
    setLinterPreviewEnabled(false);
    setLinterFixReviewOpen(false);
    const nextMarkdownState = resolveMarkdownStartState(isBinaryFile, isMarkdown, initialEditing, content, readMarkdownModePreference());
    setMdViewModeState(nextMarkdownState.mode);
    setEditing(isCsvLiveSurface ? false : nextMarkdownState.editing);
  }, [content, filePath, initialEditing, isBinaryFile, isCsvLiveSurface, isMarkdown]);
  const [findOpen, setFindOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [, startRenameTransition] = useTransition();

  const inferredName = filePath.split('/').pop() || 'Untitled.md';
  const [showSaveAs, setShowSaveAs] = useState(isDraft);
  const [saveDir, setSaveDir] = useState('');
  const [saveName, setSaveName] = useState(inferredName);
  const noteDraft = useNoteDraft(isDraft, draftScope, { content: editContent, name: saveName, directory: saveDir }, draft => {
    setEditContent(draft.content); setSaveName(draft.name); setSaveDir(draft.directory);
  });

  // Close more menu on outside click
  useEffect(() => {
    if (!moreOpen) return;
    const handler = (e: MouseEvent) => {
      if (
        moreRef.current && !moreRef.current.contains(e.target as Node) &&
        moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)
      ) setMoreOpen(false);
    };
    const keyHandler = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => { document.removeEventListener('mousedown', handler); document.removeEventListener('keydown', keyHandler); };
  }, [moreOpen]);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (
        modeButtonRef.current && !modeButtonRef.current.contains(e.target as Node) &&
        modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)
      ) setModeMenuOpen(false);
    };
    const keyHandler = (e: KeyboardEvent) => { if (e.key === 'Escape') setModeMenuOpen(false); };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => { document.removeEventListener('mousedown', handler); document.removeEventListener('keydown', keyHandler); };
  }, [modeMenuOpen]);

  const handleCopyPath = useCallback(() => {
    navigator.clipboard.writeText(filePath).catch(() => {});
    setMoreOpen(false);
  }, [filePath]);

  const handleStartRename = useCallback(() => {
    setMoreOpen(false);
    const name = filePath.split('/').pop() ?? '';
    setRenameValue(name);
    setRenaming(true);
  }, [filePath]);

  const handleCommitRename = useCallback(() => {
    const newName = renameValue.trim();
    if (!newName || newName === filePath.split('/').pop()) { setRenaming(false); return; }
    startRenameTransition(async () => {
      const result = await renameFileAction(filePath, newName);
      setRenaming(false);
      if (result.success && result.newPath) {
        retargetKeptDocTab(filePath, result.newPath);
        router.push(`/view/${encodePath(result.newPath)}`);
        refreshCurrentView();
        notifyFilesChanged([filePath, result.newPath]);
      } else if (!result.success) {
        toast.error(result.error ?? 'Rename failed');
      }
    });
  }, [renameValue, filePath, router, retargetKeptDocTab, refreshCurrentView]);

  const handleConfirmDelete = useCallback(() => {
    setShowDeleteConfirm(false);
    const fileName = filePath.split('/').pop() ?? filePath;
    startTransition(async () => {
      const result = await deleteFileAction(filePath);
      if (result.success) {
        if (result.trashId) {
          const trashId = result.trashId;
          toast.undo(`${t.trash?.movedToTrash ?? 'Deleted'} ${fileName}`, async () => {
            const undo = await undoDeleteAction(trashId);
            if (undo.success) {
              refreshCurrentView();
              notifyFilesChanged([filePath]);
            } else {
              toast.error(undo.error ?? 'Undo failed');
            }
          }, { label: t.trash?.undo ?? 'Undo' });
        }
        router.push('/');
        refreshCurrentView();
        notifyFilesChanged([filePath]);
      } else {
        toast.error(result.error ?? 'Delete failed');
      }
    });
  }, [filePath, router, t, refreshCurrentView]);

  // Keep first paint deterministic between server and client to avoid hydration mismatch.
  const effectiveUseRaw = hydrated ? useRaw : false;

  const handleToggleRaw = useCallback(() => {
    setUseRaw(prev => !prev);
  }, [setUseRaw]);

  const handleToggleGraph = useCallback(() => {
    setGraphMode(prev => !prev);
  }, [setGraphMode]);

  const effectiveGraphMode = graphMode;

  // Resolve renderer: for md files, graph mode overrides normal resolution
  const registryRenderer = resolveRenderer(filePath, extension);
  const graphRenderer = extension === 'md' && effectiveGraphMode
    ? resolveRenderer(filePath, extension, 'graph')
    : undefined;
  const renderer = graphRenderer || registryRenderer;
  // Graph mode overrides Raw — when graph is active, always show the renderer
  const showRenderer = !editing && !!renderer && (!effectiveUseRaw || !!graphRenderer);
  const showCsvRawSource = isCsvLiveSurface && effectiveUseRaw && !editing;
  const [pluginViewSurfaces, setPluginViewSurfaces] = useState<PluginSurface[]>([]);
  const shouldShowPluginViewEntry = !editing && !isDraft && pluginViewSurfaces.length > 0;
  const fileExtensionLabel = extension ? `.${extension.trim().replace(/^\.+/, '').toLowerCase()}` : 'this file';
  const visiblePluginViewSurfaces = pluginViewSurfaces.slice(0, 2);
  const pluginViewOverflowCount = Math.max(0, pluginViewSurfaces.length - visiblePluginViewSurfaces.length);

  useEffect(() => {
    if (!extension || isBinaryFile || isDraft || editing) {
      setPluginViewSurfaces([]);
      return;
    }

    let cancelled = false;
    const cancelIdleWork = scheduleViewIdleWork(() => {
      if (cancelled) return;
      fetchPluginViewSurfacesForExtension(extension)
        .then((surfaces) => {
          if (!cancelled) setPluginViewSurfaces(surfaces);
        })
        .catch(() => {
          if (!cancelled) setPluginViewSurfaces([]);
        });
    });

    return () => {
      cancelled = true;
      cancelIdleWork();
    };
  }, [editing, extension, isBinaryFile, isDraft]);

  // Lazily resolve the renderer component for code-splitting
  const LazyComponent = useMemo(() => {
    if (!renderer) return null;
    if (renderer.component) return renderer.component;
    if (renderer.load) return lazy(renderer.load);
    return null;
  }, [renderer]);

  const handleEdit = useCallback(() => {
    keepCurrentTab();
    setEditContent(savedContent);
    if (isMarkdown && hasUnsafeMarkdownFrontmatterFence(savedContent)) {
      setMdViewMode('source');
    }
    setEditing(true);
    setSaveError(null);
    setSaveSuccess(false);
  }, [isMarkdown, savedContent, setMdViewMode, keepCurrentTab]);

  const handleCancel = useCallback(() => {
    if (isDraft) {
      closeByKey('doc', filePath);
      router.push('/');
      return;
    }
    setEditing(false);
    setSaveError(null);
  }, [isDraft, filePath, router]);

  const draftSavingRef = useRef(false);
  const handleConfirmDraftSave = useCallback(() => {
    if (draftSavingRef.current) return;
    const trimmed = saveName.trim();
    if (!trimmed) {
      setSaveError('Please enter a file name');
      return;
    }
    // Reject path traversal and illegal filename characters
    if (/[/\\:*?"<>|]/.test(trimmed) || trimmed.split(/[\\/]+/).includes('..')) {
      setSaveError('File name contains invalid characters');
      return;
    }
    if (!createDraftAction) {
      setSaveError('Draft save is not available');
      return;
    }

    const finalName = trimmed.endsWith('.md') || trimmed.endsWith('.csv') ? trimmed : `${trimmed}.md`;
    const targetPath = saveDir ? `${saveDir}/${finalName}` : finalName;
    draftSavingRef.current = true;

    setSaveError(null);
    startTransition(async () => {
      try {
        await createDraftAction(targetPath, editContent);
        noteDraft.clear();
        retargetKeptDocTab(filePath, targetPath);
        setSavedContent(editContent);
        setEditing(false);
        setShowSaveAs(false);
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 2500);
        router.push(`/view/${encodePath(targetPath)}`);
        refreshCurrentView();
        notifyFilesChanged([targetPath]);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save');
      } finally { draftSavingRef.current = false; }
    });
  }, [saveName, createDraftAction, saveDir, editContent, filePath, router, retargetKeptDocTab, refreshCurrentView, noteDraft.clear]);

  const handleSave = useCallback(() => {
    if (isCsvLiveSurface) {
      setEditing(false);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2500);
      return;
    }

    if (isDraft) {
      setShowSaveAs(true);
      return;
    }

    setSaveError(null);
    startTransition(async () => {
      try {
        const cleanContent = twemojiToNative(editContent);
        keepCurrentTab();
        await saveAction(cleanContent);
        setSavedContent(cleanContent);
        notifySelfSavedFile();
        // Markdown auto-save: Ctrl+S saves but stays in edit mode
        if (!isMarkdown) {
          setEditing(false);
        }
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 2500);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save');
      }
    });
  }, [isCsvLiveSurface, isDraft, isMarkdown, saveAction, editContent, keepCurrentTab, notifySelfSavedFile]);

  // Renderer's inline save — updates local savedContent without entering edit mode
  const handleRendererSave = useCallback(async (newContent: string) => {
    setSaveError(null);
    try {
      keepCurrentTab();
      await saveAction(newContent);
      setSavedContent(newContent);
      notifySelfSavedFile();
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2500);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save');
      throw err;
    }
  }, [saveAction, keepCurrentTab, notifySelfSavedFile]);

  const handleMarkdownModeSelect = useCallback((mode: 'wysiwyg' | 'preview' | 'source') => {
    setModeMenuOpen(false);
    startTransition(() => {
      if (mode === 'preview') {
        setMdViewMode('preview');
        if (editing) {
          const clean = twemojiToNative(editContent);
          const previousSaved = savedContent;
          setSavedContent(clean);
          if (clean !== savedContent) {
            keepCurrentTab();
            setSaveError(null);
            saveAction(clean)
              .then(() => notifySelfSavedFile())
              .catch((err) => {
                if (!mountedRef.current) return;
                // The optimistic content never reached disk; show what is really saved.
                setSavedContent(previousSaved);
                setSaveError(err instanceof Error ? err.message : 'Failed to save');
              });
          }
          setEditing(false);
        }
        return;
      }

      const source = editing ? editContent : savedContent;
      const nextMode = mode === 'wysiwyg' && hasUnsafeMarkdownFrontmatterFence(source)
        ? 'source'
        : mode;
      setMdViewMode(nextMode);
      if (!editing) {
        keepCurrentTab();
        setEditContent(savedContent);
        setEditing(true);
      }
    });
  }, [editContent, editing, keepCurrentTab, notifySelfSavedFile, saveAction, savedContent, setMdViewMode]);

  const markdownModeOptions = useMemo(() => ([
    { id: 'wysiwyg' as const, icon: <Pencil size={13} />, label: 'Edit' },
    { id: 'preview' as const, icon: <Eye size={13} />, label: 'View' },
    { id: 'source' as const, icon: <PanelLeft size={13} />, label: 'Source' },
  ]), []);
  const activeMarkdownMode = !editing
    ? 'preview'
    : (mdViewMode === 'source' ? 'source' : 'wysiwyg');
  const activeMarkdownModeOption = markdownModeOptions.find(option => option.id === activeMarkdownMode) ?? markdownModeOptions[0];
  const canShowLinterPreview = isMarkdown && editing && mdViewMode === 'source' && !isDraft;
  useEffect(() => {
    if (!canShowLinterPreview && linterPreviewEnabled) {
      setLinterPreviewEnabled(false);
    }
  }, [canShowLinterPreview, linterPreviewEnabled]);
  const linterPreview = useMemo(() => {
    if (!canShowLinterPreview || !linterPreviewEnabled) return null;
    return buildObsidianLinterSandboxContributions(editContent, {
      profile: obsidianLinterProfile,
    });
  }, [canShowLinterPreview, editContent, linterPreviewEnabled, obsidianLinterProfile]);
  const linterSandboxContributions = linterPreview?.contributions ?? EMPTY_CONTRIBUTIONS;
  const linterIssueCountLabel = linterPreview
    ? `${linterPreview.issues.length}${linterPreview.skipped.length > 0 ? '+' : ''}`
    : '';
  const hasFixableLinterIssues = Boolean(
    linterPreview
    && linterPreview.skipped.length === 0
    && linterPreview.issues.some(issue => issue.fixable),
  );
  const linterFixPreview = useMemo(() => {
    if (!canShowLinterPreview || !linterPreviewEnabled || !hasFixableLinterIssues) return null;
    const preview = previewObsidianLinterFixes(editContent, {
      profile: obsidianLinterProfile,
    });
    return preview.changed ? preview : null;
  }, [canShowLinterPreview, editContent, hasFixableLinterIssues, linterPreviewEnabled, obsidianLinterProfile]);
  const canReviewLinterFixes = Boolean(linterFixPreview);
  useEffect(() => {
    if (!canReviewLinterFixes && linterFixReviewOpen) {
      setLinterFixReviewOpen(false);
    }
  }, [canReviewLinterFixes, linterFixReviewOpen]);
  const handleApplyReviewedLinterFixes = useCallback(() => {
    if (!linterFixPreview) return;
    const previousMarkdown = editContent;
    const nextMarkdown = linterFixPreview.markdown;
    if (nextMarkdown === previousMarkdown) return;
    keepCurrentTab();
    setSaveError(null);
    setEditContent(nextMarkdown);
    setAutoSaveStatus('idle');
    setLinterFixReviewOpen(false);
    const fixCount = linterFixPreview.fixCount;
    toast.undo(`Applied ${fixCount} Linter fix${fixCount === 1 ? '' : 'es'}`, () => {
      keepCurrentTab();
      setSaveError(null);
      setEditContent(previousMarkdown);
      setAutoSaveStatus('idle');
      setLinterPreviewEnabled(true);
    }, { label: 'Undo' });
  }, [editContent, keepCurrentTab, linterFixPreview]);
  const tocCollapsed = useSyncExternalStore(
    subscribeTableOfContentsCollapsed,
    readTableOfContentsCollapsed,
    () => false,
  );
  const markdownTocHeadings = useMemo(() => {
    if (!fileBodyReady || !isMarkdown || showRenderer) return [];
    if (editing) {
      if (mdViewMode === 'source') return [];
      return parseTableOfContentsHeadings(editContent);
    }
    return parseTableOfContentsHeadings(normalizedSavedMarkdown);
  }, [editContent, editing, fileBodyReady, isMarkdown, mdViewMode, normalizedSavedMarkdown, showRenderer]);
  const hasMarkdownToc = markdownTocHeadings.length >= 2;
  const markdownFrameClassName = hasMarkdownToc
    ? tocCollapsed
      ? 'content-width markdown-view-frame markdown-view-frame--toc-collapsed'
      : 'content-width markdown-view-frame markdown-view-frame--with-toc'
    : 'content-width markdown-view-frame';
  const shouldRenderToc = hasMarkdownToc;
  const shouldRenderEditingToc = shouldRenderToc && mdViewMode !== 'source';
  const markdownBodyClassName = 'markdown-view-body';

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === 's') {
        e.preventDefault();
        if (editing) handleSave();
      }
      if ((e.metaKey || e.ctrlKey) && key === 'f' && !editing) {
        e.preventDefault();
        setFindOpen(true);
      }
      if (key === 'e' && !editing && !isBinaryFile && !isCsvLiveSurface && document.activeElement?.tagName === 'BODY') {
        handleEdit();
      }
      if (e.key === 'Escape' && editing && !isMarkdown) handleCancel();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editing, handleSave, handleEdit, handleCancel, isCsvLiveSurface, isBinaryFile, isMarkdown]);

  // Auto-refresh when AI agent modifies files + compute changed lines for highlight
  const [fileUpdated, setFileUpdated] = useState(false);
  const [changedLines, setChangedLines] = useState<number[]>([]);
  const prevContentRef = useRef(content);
  const aiTriggeredRef = useRef(false);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updatedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // When content prop changes after an AI-triggered refresh, compute diff highlights
  useEffect(() => {
    if (!editing && aiTriggeredRef.current && content !== prevContentRef.current && prevContentRef.current !== '') {
      aiTriggeredRef.current = false;
      const diff = buildLineDiff(prevContentRef.current, content);
      const lines: number[] = [];
      let lineNum = 1;
      for (const row of diff) {
        if (row.type === 'insert') {
          lines.push(lineNum);
          lineNum++;
        } else if (row.type === 'equal') {
          lineNum++;
        }
      }
      if (lines.length > 0) {
        setChangedLines(lines);
        // Clear previous timer if any
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => setChangedLines([]), 6000);
        // Auto-scroll to change banner
        setTimeout(() => {
          const el = document.querySelector('[data-highlight-line]');
          if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 100);
      }
    }
    prevContentRef.current = content;
  }, [content, editing]);

  useEffect(() => {
    // Coalesced (300ms) files-changed subscription: AI may write multiple
    // files in sequence. Skips the router.refresh() entirely when the event
    // declares paths and none of them are the file being viewed.
    return subscribeFilesChanged((paths) => {
      if (paths && isPathAffected(paths, filePath) && selfSavedPathsRef.current.delete(filePath)) return;
      if (editing) return;
      aiTriggeredRef.current = true;
      refreshCurrentView({ preserveScroll: paths === undefined });
      setFileUpdated(true);
      if (updatedTimerRef.current) clearTimeout(updatedTimerRef.current);
      updatedTimerRef.current = setTimeout(() => setFileUpdated(false), 3000);
    }, { isRelevant: (paths) => isPathAffected(paths, filePath) });
  }, [editing, refreshCurrentView, filePath]);

  return (
    <div className="flex flex-col min-h-[calc(100vh-var(--app-titlebar-h))]">
      {/* Top bar */}
      <div
        className="view-page-topbar sticky top-[52px] md:top-0 z-20 border-b border-border px-4 md:px-6 h-[var(--workspace-header-h)] flex items-center"
        style={{ background: 'var(--background)' }}
      >
        <div className="view-header-row w-full min-w-0 flex items-center justify-between gap-3 h-full">
          <div className="view-header-breadcrumb min-w-0 flex-1 flex items-center gap-1.5">
            <button
              onClick={() => router.back()}
              className="-ml-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors duration-75 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation md:hidden"
              aria-label="Go back"
            >
              <ArrowLeft size={16} />
            </button>
            <Breadcrumb filePath={filePath} />
            {hasPendingAgentReview && (
              <Link
                href={agentReviewHref(filePath)}
                className="ml-1 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--amber)]/25 bg-[var(--amber-subtle)] px-2 text-[0.68rem] font-medium text-[var(--amber-text)] transition-colors duration-75 hover:bg-[var(--amber)]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={t.changes.reviewFileAgentChanges}
              >
                <History size={12} />
                <span className="hidden sm:inline">{t.changes.agentEditedChip}</span>
                <span className="sm:hidden">{t.changes.reviewAgentShort}</span>
              </Link>
            )}
          </div>

          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            {fileUpdated && !editing && (
              <span className="text-xs flex items-center gap-1.5 text-[var(--amber)] animate-in fade-in-0 duration-200">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber)]" />
                <span className="hidden sm:inline">updated</span>
              </span>
            )}
            {/* Auto-save status for Markdown */}
            {isMarkdown && editing && autoSaveStatus === 'saving' && (
              <span className="text-xs flex items-center gap-1.5 text-muted-foreground animate-in fade-in-0 duration-200">
                <Loader2 size={12} className="animate-spin" />
                <span className="hidden sm:inline">saving...</span>
              </span>
            )}
            {isMarkdown && editing && autoSaveStatus === 'saved' && (
              <span className="text-xs flex items-center gap-1.5 animate-in fade-in-0 duration-200" style={{ color: 'var(--success)' }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />
                <span className="hidden sm:inline">saved</span>
              </span>
            )}
            {saveSuccess && !isMarkdown && (
              <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--success)' }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />
                <span className="hidden sm:inline">saved</span>
              </span>
            )}

            <div className="view-header-actions flex items-center gap-1.5 md:gap-2 shrink-0">
              {/* Renderer toggle — only shown when a custom renderer exists (excludes graph-mode override and binary files) */}
              {registryRenderer && !editing && !isDraft && !graphRenderer && !isBinaryFile && (
                <button
                  onClick={handleToggleRaw}
                  className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-75 hover:bg-card/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                  style={{
                    background: effectiveUseRaw ? `${'var(--amber)'}22` : 'var(--muted)',
                    color: effectiveUseRaw ? 'var(--amber)' : 'var(--muted-foreground)',
                  }}
                  title={effectiveUseRaw ? `Switch to ${registryRenderer?.name}` : (isCsv ? 'View CSV source' : 'View raw')}
                >
                  {effectiveUseRaw ? <LayoutTemplate size={13} /> : <Code size={13} />}
                  <span className="hidden sm:inline">{effectiveUseRaw ? registryRenderer.name : (isCsv ? 'Source' : 'Raw')}</span>
                </button>
              )}

              {/* Markdown editing: mode switcher in header */}
              {isMarkdown && !isDraft && (
                <div className="relative">
                  <button
                    ref={modeButtonRef}
                    type="button"
                    aria-label="Markdown mode"
                    aria-haspopup="menu"
                    aria-expanded={modeMenuOpen}
                    title="Markdown mode"
                    onClick={() => setModeMenuOpen(value => !value)}
                    className="inline-flex h-8 min-w-[5.5rem] items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-sm transition-colors duration-75 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                  >
                    {activeMarkdownModeOption.icon}
                    <span>{activeMarkdownModeOption.label}</span>
                    <ChevronDown size={12} className={`text-muted-foreground transition-transform duration-150 ${modeMenuOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {modeMenuOpen && (
                    <div
                      ref={modeMenuRef}
                      role="menu"
                      className="absolute right-0 top-full z-50 mt-1 w-36 rounded-lg border border-border bg-card py-1 shadow-lg"
                    >
                      {markdownModeOptions.map(option => {
                        const active = option.id === activeMarkdownMode;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => handleMarkdownModeSelect(option.id)}
                            className="flex min-h-8 w-full items-center gap-2 px-2.5 text-left text-xs text-foreground transition-colors duration-75 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground">
                              {option.icon}
                            </span>
                            <span className="flex-1">{option.label}</span>
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-[var(--amber)]' : 'bg-transparent'}`}
                              aria-hidden="true"
                            />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {canShowLinterPreview && (
                <button
                  type="button"
                  aria-label="Toggle Linter preview"
                  aria-pressed={linterPreviewEnabled}
                  title={linterPreviewEnabled
                    ? `Hide Linter preview${linterIssueCountLabel ? ` (${linterIssueCountLabel})` : ''}`
                    : 'Show Linter preview'}
                  onClick={() => setLinterPreviewEnabled(value => !value)}
                  className={`inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md border px-2.5 text-xs font-medium shadow-sm transition-colors duration-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation ${
                    linterPreviewEnabled
                      ? 'border-[var(--amber)] bg-[var(--amber-subtle)] text-[var(--amber)]'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  <ListChecks size={13} />
                  <span className="hidden sm:inline">Lint</span>
                  {linterPreviewEnabled && linterIssueCountLabel && (
                    <span className="ml-0.5 inline-flex min-w-4 justify-center rounded-full bg-background/80 px-1 text-2xs font-semibold text-foreground">
                      {linterIssueCountLabel}
                    </span>
                  )}
                </button>
              )}

              {canShowLinterPreview && (
                <ObsidianLinterProfileMenu />
              )}

              {canShowLinterPreview && canReviewLinterFixes && (
                <button
                  type="button"
                  aria-label="Review Linter fixes"
                  title={`Review ${linterFixPreview?.fixCount ?? 0} Linter fix${(linterFixPreview?.fixCount ?? 0) === 1 ? '' : 'es'}`}
                  onClick={() => setLinterFixReviewOpen(true)}
                  className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground shadow-sm transition-colors duration-75 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                >
                  <Wand2 size={13} />
                  <span className="hidden sm:inline">Review</span>
                </button>
              )}

              {/* Editor theme picker — hidden for now, may move to Settings later */}

              {/* Edit button — shown in view mode for non-markdown editable file types */}
              {!editing && !showRenderer && !showCsvRawSource && !isDraft && !isBinaryFile && !isMarkdown && !isCsvLiveSurface && (
                <button
                  onClick={handleEdit}
                  className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                  style={{ background: 'var(--muted)', color: 'var(--muted-foreground)' }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--foreground)'; e.currentTarget.style.background = 'var(--accent)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--muted-foreground)'; e.currentTarget.style.background = 'var(--muted)'; }}
                >
                  <Edit3 size={13} />
                  <span className="hidden sm:inline">Edit</span>
                </button>
              )}

              {/* Non-markdown editing: original Cancel + Save buttons */}
              {editing && !isMarkdown && (
                <>
                  <button
                    onClick={handleCancel}
                    aria-label={t.view.cancel ?? 'Cancel'}
                    disabled={isPending}
                    className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-75 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    style={{ background: 'var(--muted)', color: 'var(--muted-foreground)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--muted)'; }}
                  >
                    <X size={13} />
                    <span className="hidden sm:inline">{t.view.cancel ?? 'Cancel'}</span>
                  </button>
                  <button
                    onClick={isDraft && showSaveAs ? handleConfirmDraftSave : handleSave}
                    aria-label={t.view.save ?? 'Save'}
                    disabled={isPending}
                    className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    style={{ background: 'var(--amber)', color: 'var(--amber-foreground)' }}
                  >
                    {isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                    <span className="hidden sm:inline">{t.view.save ?? 'Save'}</span>
                  </button>
                </>
              )}
              {/* Draft markdown: keep Save/Cancel */}
              {editing && isMarkdown && isDraft && (
                <>
                  <button
                    onClick={handleCancel}
                    aria-label={t.view.cancel ?? 'Cancel'}
                    disabled={isPending}
                    className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-75 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    style={{ background: 'var(--muted)', color: 'var(--muted-foreground)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--muted)'; }}
                  >
                    <X size={13} />
                    <span className="hidden sm:inline">{t.view.cancel ?? 'Cancel'}</span>
                  </button>
                  <button
                    onClick={showSaveAs ? handleConfirmDraftSave : handleSave}
                    aria-label={t.view.save ?? 'Save'}
                    disabled={isPending}
                    className="inline-flex h-8 min-w-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    style={{ background: 'var(--amber)', color: 'var(--amber-foreground)' }}
                  >
                    {isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                    <span className="hidden sm:inline">{t.view.save ?? 'Save'}</span>
                  </button>
                </>
              )}

              {/* More menu (rename, copy path, delete) */}
              {!isDraft && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => togglePin(filePath)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-75 hover:bg-card/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    title={pinned ? t.fileTree.removeFromFavorites : t.fileTree.pinToFavorites}
                  >
                    <Star size={16} className={pinned ? 'fill-[var(--amber)] text-[var(--amber)]' : ''} />
                  </button>
                  <button
                    ref={moreRef}
                    type="button"
                    onClick={() => setMoreOpen(v => !v)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-75 hover:bg-card/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    title={t.view?.more ?? 'More'}
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {moreOpen && (
                    <div
                      ref={moreMenuRef}
                      className="absolute right-0 top-full mt-1 z-50 min-w-[160px] rounded-lg border border-border bg-card shadow-lg py-1"
                    >
                      {extension === 'md' && !editing && !isDraft && isRendererEnabled('graph') && (
                        <button className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors text-left" onClick={() => { setMoreOpen(false); handleToggleGraph(); }}>
                          {effectiveGraphMode ? <FileText size={14} className="shrink-0" /> : <Share2 size={14} className="shrink-0" />}
                          {effectiveGraphMode ? (t.view?.switchToDoc ?? 'Document view') : (t.view?.switchToGraph ?? 'Wiki Graph')}
                        </button>
                      )}
                      <button className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors text-left" onClick={() => { setMoreOpen(false); setExportOpen(true); }}>
                        <Download size={14} className="shrink-0" /> {t.fileTree?.export ?? 'Export'}
                      </button>
                      <button className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors text-left" onClick={handleCopyPath}>
                        <Copy size={14} className="shrink-0" /> {t.view?.copyPath ?? t.fileTree?.copyPath ?? 'Copy Path'}
                      </button>
                      <button className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors text-left" onClick={handleStartRename}>
                        <Pencil size={14} className="shrink-0" /> {t.view?.rename ?? 'Rename'}
                      </button>
                      <div className="my-1 border-t border-border/50" />
                      <button className="w-full flex items-center gap-2 px-3 py-2 text-sm text-error hover:bg-error/10 transition-colors text-left" onClick={() => { setMoreOpen(false); setShowDeleteConfirm(true); }}>
                        <Trash2 size={14} className="shrink-0" /> {t.view?.delete ?? 'Delete'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {saveError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-error/20 bg-error/5 px-4 py-3 md:px-6">
          <p className="min-w-0 break-words text-sm text-error">{saveError}</p>
          {editing && (
            <button type="button" disabled={isPending} onClick={isDraft ? handleConfirmDraftSave : handleSave}
              className="shrink-0 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
              {t.view?.retrySave ?? 'Retry save'}
            </button>
          )}
        </div>
      )}

      {shouldShowPluginViewEntry && (
        <div className="border-b border-border/70 bg-muted/20 px-4 py-2 md:px-6">
          <div
            className="content-width flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/80 px-3 py-2 shadow-sm"
            data-testid="plugin-view-extension-entry"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--amber-subtle)] text-[var(--amber)]">
                <Puzzle size={14} />
              </span>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-foreground">Plugin view available</div>
                <div className="truncate text-2xs text-muted-foreground">
                  {fileExtensionLabel} can open through an Obsidian-compatible view.
                </div>
              </div>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {visiblePluginViewSurfaces.map((surface) => {
                const href = pluginViewSurfaceHref(surface, filePath);
                if (!href) return null;
                return (
                  <a
                    key={surface.id}
                    href={href}
                    className="inline-flex h-8 max-w-[220px] items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-75 hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="plugin-view-extension-link"
                    title={`Open ${surface.pluginName}: ${surface.title}`}
                  >
                    <PanelRightOpen size={13} className="shrink-0 text-[var(--amber)]" />
                    <span className="truncate">{surface.pluginName}</span>
                  </a>
                );
              })}
              {pluginViewOverflowCount > 0 && (
                <span className="inline-flex h-8 items-center rounded-md border border-border/70 px-2 text-2xs font-medium text-muted-foreground">
                  +{pluginViewOverflowCount}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {isDraft && editing && (
        <p role={noteDraft.error ? 'alert' : 'status'} className={`px-4 pt-3 text-xs md:px-6 ${noteDraft.error ? 'text-error' : 'text-muted-foreground'}`}>
          {noteDraft.error ? t.view?.draftUnavailable : noteDraft.recovered ? t.view?.draftRecovered : t.view?.draftLocal}
        </p>
      )}
      {/* Content */}
      <div className="flex-1 py-6 md:py-8">
        {!fileBodyReady ? (
          <FileBodyWarmup isMarkdown={isMarkdown} editing={editing} />
        ) : isMarkdown && !showRenderer ? (
          <>
            {editing && (
              <div className={markdownFrameClassName} data-markdown-view-frame>
                <div className={markdownBodyClassName} inert={isDraft && isPending ? true : undefined} aria-busy={isDraft && isPending}>
                  {isDraft && showSaveAs && (
                    <div className="mb-3 rounded-lg border border-border bg-card p-3 flex flex-col gap-2">
                      <div>
                        <label className="text-xs text-muted-foreground">{t.view?.saveDirectory ?? 'Directory'}</label>
                        <div className="mt-1">
                          <DirPicker
                            dirPaths={draftDirectories}
                            value={saveDir}
                            onChange={setSaveDir}
                            rootLabel={t.home?.rootLevel ?? 'Root'}
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="note-draft-name" className="text-xs text-muted-foreground">{t.view?.saveFileName ?? 'File name'}</label>
                        <input
                          id="note-draft-name"
                          value={saveName}
                          onChange={(e) => { if (!draftSavingRef.current) setSaveName(e.target.value); }}
                          onKeyDown={(e) => { if (e.key === 'Enter') handleConfirmDraftSave(); }}
                          className="mt-1 w-full px-2.5 py-1.5 text-sm bg-background border border-border rounded-lg text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          placeholder="Untitled.md"
                        />
                      </div>
                    </div>
                  )}
                  {linterFixReviewOpen && linterFixPreview && (
                    <LinterFixReviewPanel
                      beforeMarkdown={editContent}
                      afterMarkdown={linterFixPreview.markdown}
                      applied={linterFixPreview.applied}
                      fixCount={linterFixPreview.fixCount}
                      onApply={handleApplyReviewedLinterFixes}
                      onClose={() => setLinterFixReviewOpen(false)}
                    />
                  )}
                  <MarkdownEditor
                    value={editContent}
                    onChange={value => { if (!isDraft || !draftSavingRef.current) setEditContent(value); }}
                    viewMode={mdViewMode}
                    editorKey={filePath}
                    sourcePath={filePath}
                    sandboxContributions={linterSandboxContributions}
                  />
                </div>
                {shouldRenderEditingToc && <TableOfContents headings={markdownTocHeadings} />}
              </div>
            )}
            {!editing && (
              <div ref={contentRef} className={markdownFrameClassName} data-markdown-view-frame>
                <div className={markdownBodyClassName} inert={isDraft && isPending ? true : undefined} aria-busy={isDraft && isPending}>
                  {findOpen && <FindInPage containerRef={contentRef} onClose={() => setFindOpen(false)} />}
                  <MarkdownView content={normalizedSavedMarkdown} sourcePath={filePath} highlightLines={changedLines} onDismissHighlight={() => setChangedLines([])} emptyPlaceholder={t.view?.emptyNote} />
                  <Backlinks filePath={filePath} />
                </div>
                {shouldRenderToc && <TableOfContents headings={markdownTocHeadings} />}
              </div>
            )}
          </>
        ) : showRenderer && LazyComponent ? (
          <div ref={contentRef} className="content-width">
            {findOpen && <FindInPage containerRef={contentRef} onClose={() => setFindOpen(false)} />}
            <Suspense fallback={<div className="flex items-center justify-center py-12"><Loader2 size={20} className="animate-spin text-muted-foreground" /></div>}>
              <LazyComponent
                filePath={filePath}
                content={savedContent}
                extension={extension}
                saveAction={handleRendererSave}
              />
            </Suspense>
            <Backlinks filePath={filePath} />
          </div>
        ) : showCsvRawSource ? (
          <div ref={contentRef} className="content-width">
            {findOpen && <FindInPage containerRef={contentRef} onClose={() => setFindOpen(false)} />}
            <CsvRawSource content={savedContent} />
            <Backlinks filePath={filePath} />
          </div>
        ) : editing ? (
          <div className="content-width">
            {isCsv ? (
              <CsvView
                content={editContent}
                filePath={filePath}
                appendAction={appendRowAction}
                saveAction={async (c) => {
                  keepCurrentTab();
                  await saveAction(c);
                  setEditContent(c);
                  setSavedContent(c);
                  notifySelfSavedFile();
                }}
              />
            ) : (
              <EditorWrapper value={editContent} onChange={value => { if (!isDraft || !draftSavingRef.current) setEditContent(value); }} language="plain" />
            )}
          </div>
        ) : (
          <div ref={contentRef} className="content-width">
            {findOpen && <FindInPage containerRef={contentRef} onClose={() => setFindOpen(false)} />}
            {extension === 'csv' ? (
              <CsvView
                content={savedContent}
                filePath={filePath}
              />
            ) : extension === 'json' ? (
              <JsonView content={savedContent} />
            ) : (
              <MarkdownView content={savedContent} sourcePath={filePath} highlightLines={changedLines} onDismissHighlight={() => setChangedLines([])} emptyPlaceholder={t.view?.emptyNote} />
            )}
            <Backlinks filePath={filePath} />
          </div>
        )}
      </div>

      {/* Inline rename dialog */}
      {renaming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/60 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-lg shadow-lg p-4 w-80">
            <h3 className="text-sm font-medium mb-2">Rename</h3>
            <input
              autoFocus
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleCommitRename();
                if (e.key === 'Escape') setRenaming(false);
              }}
              className="w-full bg-muted border border-border rounded-md px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <div className="flex justify-end gap-2 mt-3">
              <button onClick={() => setRenaming(false)} className="px-3 py-1.5 rounded-md text-xs bg-muted text-muted-foreground hover:bg-accent transition-colors">{t.view?.cancel ?? 'Cancel'}</button>
              <button onClick={handleCommitRename} className="px-3 py-1.5 rounded-md text-xs bg-[var(--amber)] text-[var(--amber-foreground)] transition-colors">{t.view?.rename ?? 'Rename'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirm */}
      <ConfirmDialog
        open={showDeleteConfirm}
        title={t.view?.delete ?? 'Delete'}
        message={t.view?.deleteConfirm?.(filePath.split('/').pop() ?? '') ?? `Delete "${filePath.split('/').pop()}"?`}
        confirmLabel={t.view?.delete ?? 'Delete'}
        cancelLabel={t.view?.cancel ?? 'Cancel'}
        variant="destructive"
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={handleConfirmDelete}
      />

      {/* Export modal */}
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        filePath={filePath}
        isDirectory={false}
        fileName={filePath.split('/').pop() ?? filePath}
      />
    </div>
  );
}
