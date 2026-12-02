// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/lib/i18n/messages-en';
import { zh } from '@/lib/i18n/messages-zh';
import { OBSIDIAN_DIALECTS } from '@geminilight/mindos/foundation';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), locale: { current: 'en' as 'en' | 'zh' } }));
vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('@/lib/stores/locale-store', () => ({
  useLocale: () => ({ locale: mocks.locale.current, t: mocks.locale.current === 'zh' ? zh : en }),
}));

import { ObsidianMigrationCheck } from '@/components/settings/ObsidianMigrationCheck';

const REPORT = {
  vault: { isObsidianVault: true, notes: 42, canvases: 2, skipped: 1, truncated: false },
  dialects: [
    { id: 'wikilink', plugin: 'core', mode: 'native', status: 'supported', occurrences: 120, files: 30, examples: ['A.md'] },
    { id: 'canvas', plugin: 'core', mode: 'format', status: 'supported', occurrences: 2, files: 2, examples: ['B.canvas'] },
    { id: 'tasks-metadata', plugin: 'obsidian-tasks-plugin', mode: 'native', status: 'readable', occurrences: 80, files: 12, examples: ['Todo.md', 'Week.md'] },
    { id: 'dataview-query', plugin: 'dataview', mode: 'native', status: 'not-yet', occurrences: 5, files: 3, examples: ['Dash.md'] },
  ],
  plugins: [
    { id: 'dataview', name: 'Dataview', version: '0.5.70', enabled: true, mode: 'native', status: 'readable', usedDialects: ['dataview-query'] },
    { id: 'table-editor-obsidian', name: 'Advanced Tables', enabled: false, mode: 'obsidian', status: 'obsidian-only', usedDialects: [] },
  ],
  summary: { pluginOccurrences: 85, pluginUnderstood: 0 },
};

describe('ObsidianMigrationCheck', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.locale.current = 'en';
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.removeChild(host);
  });

  async function renderAndRun() {
    await act(async () => { root.render(<ObsidianMigrationCheck />); });
    const button = host.querySelector('button') as HTMLButtonElement;
    await act(async () => { button.click(); for (let i = 0; i < 4; i += 1) await Promise.resolve(); });
  }

  it('does not scan until asked', async () => {
    await act(async () => { root.render(<ObsidianMigrationCheck />); });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Check this knowledge base');
  });

  it('fetches the read-only report on demand', async () => {
    mocks.apiFetch.mockResolvedValue(REPORT);
    await renderAndRun();
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/obsidian/migration-report', { cache: 'no-store' });
    expect(host.textContent).toContain('Check again');
  });

  it('summarises scope and how much plugin syntax is understood', async () => {
    mocks.apiFetch.mockResolvedValue(REPORT);
    await renderAndRun();
    expect(host.textContent).toContain('42 notes and 2 canvases checked');
    expect(host.textContent).toContain('MindOS understands 0 of 85 pieces of plugin syntax');
    expect(host.textContent).toContain('1 files skipped');
  });

  it('separates core syntax from plugin dialects', async () => {
    mocks.apiFetch.mockResolvedValue(REPORT);
    await renderAndRun();
    const coreChips = host.querySelectorAll('li[data-dialect="wikilink"], li[data-dialect="canvas"]');
    expect(coreChips).toHaveLength(2);
    const tasks = host.querySelector('li[data-dialect="tasks-metadata"]');
    expect(tasks?.textContent).toContain('Task dates and recurrence');
    expect(tasks?.textContent).toContain('Shown as text');
    expect(tasks?.textContent).toContain('80 in 12 notes');
    expect(tasks?.textContent).toContain('Todo.md');
  });

  it('lists installed plugins with their route', async () => {
    mocks.apiFetch.mockResolvedValue(REPORT);
    await renderAndRun();
    const tables = host.querySelector('li[data-plugin="table-editor-obsidian"]');
    expect(tables?.textContent).toContain('Stays in Obsidian');
    expect(tables?.textContent).toContain('disabled');
    expect(host.querySelector('li[data-plugin="dataview"]')?.textContent).toContain('Dataview queries');
  });

  it('explains when the vault has no .obsidian folder', async () => {
    mocks.apiFetch.mockResolvedValue({ ...REPORT, vault: { ...REPORT.vault, isObsidianVault: false }, plugins: [] });
    await renderAndRun();
    expect(host.textContent).toContain('No .obsidian folder was found');
  });

  it('shows an empty state for a vault with no Obsidian syntax', async () => {
    mocks.apiFetch.mockResolvedValue({
      vault: { isObsidianVault: false, notes: 3, canvases: 0, skipped: 0, truncated: false },
      dialects: [], plugins: [], summary: { pluginOccurrences: 0, pluginUnderstood: 0 },
    });
    await renderAndRun();
    expect(host.textContent).toContain('No Obsidian syntax was found');
  });

  it('reports a failed check without crashing', async () => {
    mocks.apiFetch.mockRejectedValue(new Error('500'));
    await renderAndRun();
    expect(host.textContent).toContain('Could not complete the check.');
  });

  it('renders in Chinese', async () => {
    mocks.locale.current = 'zh';
    mocks.apiFetch.mockResolvedValue(REPORT);
    await renderAndRun();
    expect(host.textContent).toContain('已检查 42 篇笔记、2 个画布');
    expect(host.textContent).toContain('任务日期与重复');
  });

  it('has copy for every dialect the server can report, in both languages', () => {
    // A dialect added to the registry without copy would render `undefined`.
    for (const dialect of OBSIDIAN_DIALECTS) {
      for (const messages of [en, zh]) {
        const text = messages.settings.plugins.migrationCheck.dialects[dialect.id];
        expect(text?.label, dialect.id).toBeTruthy();
        expect(text?.note, dialect.id).toBeTruthy();
      }
    }
  });
});
