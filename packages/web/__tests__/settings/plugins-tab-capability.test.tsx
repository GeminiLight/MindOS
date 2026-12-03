// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PluginsTab } from '@/components/settings/PluginsTab';
import { en } from '@/lib/i18n';
import type { PluginPanel } from '@/components/settings/types';

/**
 * The Product Server has no Obsidian plugin runtime and reports
 * `capabilities.obsidianPlugins: false` in /api/settings. The Plugins tab must
 * then explain that instead of firing requests that answer 501 and rendering
 * broken panels.
 */
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('@/lib/renderers/registry', () => ({
  getPluginRenderers: () => [{
    id: 'csv', name: 'CSV Table', description: 'Tables', author: 'MindOS', icon: '📊', tags: [], builtin: true, core: false, match: () => false,
  }],
  isRendererEnabled: () => true,
  loadDisabledState: () => {},
  setRendererEnabled: () => {},
}));
vi.mock('@/components/settings/ObsidianImportSection', () => ({
  ObsidianImportSection: () => <div data-testid="obsidian-import">import</div>,
}));
vi.mock('@/components/settings/ObsidianPluginHostSection', () => ({
  ObsidianPluginHostSection: () => <div data-testid="obsidian-host">host</div>,
}));
vi.mock('@/components/settings/ObsidianMigrationCheck', () => ({
  ObsidianMigrationCheck: () => <div data-testid="obsidian-migration-check">check</div>,
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function renderTab(props: { obsidianPluginsAvailable?: boolean; initialPanel?: PluginPanel }) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PluginsTab
        pluginStates={{}}
        setPluginStates={() => {}}
        t={en}
        {...props}
      />,
    );
  });
  return host;
}

async function clickPanel(container: HTMLElement, label: string) {
  const button = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
  expect(button, label).toBeDefined();
  await act(async () => { button!.click(); });
}

const requestedPaths = () => mocks.apiFetch.mock.calls.map(([url]) => String(url).split('?')[0]);

describe('PluginsTab without the Obsidian plugin runtime', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    mocks.apiFetch.mockResolvedValue({ ok: true, plugins: [], surfaces: [], counts: null });
  });
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
  });

  it('explains the missing runtime and keeps built-in extensions usable', async () => {
    const container = await renderTab({ obsidianPluginsAvailable: false });
    expect(container.querySelector('[data-obsidian-plugins-unavailable]')?.textContent)
      .toContain(en.settings.plugins.obsidianUnavailableTitle);
    expect(container.querySelector('[data-testid="obsidian-host"]')).toBeNull();
    expect(container.textContent).toContain('CSV Table');
    // The server-side catalog would only answer 501 here.
    expect(container.textContent).not.toContain(en.settings.plugins.catalogInventoryTitle);
    expect(requestedPaths()).not.toContain('/api/plugins/catalog');
    expect(requestedPaths()).not.toContain('/api/plugins/surfaces');
  });

  it('hides the Surfaces panel, and an initial surfaces deep link falls back to Installed', async () => {
    const container = await renderTab({ obsidianPluginsAvailable: false, initialPanel: 'surfaces' });
    const labels = [...container.querySelectorAll('button')].map((button) => button.textContent ?? '');
    expect(labels.some((label) => label.includes(en.settings.plugins.surfacesTab))).toBe(false);
    expect(container.textContent).toContain('CSV Table');
    expect(requestedPaths()).not.toContain('/api/plugins/surfaces');
  });

  it('keeps the read-only vault check on Import but replaces the plugin importer with the notice', async () => {
    const container = await renderTab({ obsidianPluginsAvailable: false });
    await clickPanel(container, en.settings.plugins.importTab);
    expect(container.querySelector('[data-testid="obsidian-migration-check"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="obsidian-import"]')).toBeNull();
    expect(container.querySelector('[data-obsidian-plugins-unavailable]')).not.toBeNull();
  });

  it('renders the full plugin host when the runtime is available (default)', async () => {
    const container = await renderTab({});
    expect(container.querySelector('[data-obsidian-plugins-unavailable]')).toBeNull();
    expect(container.querySelector('[data-testid="obsidian-host"]')).not.toBeNull();
    expect(requestedPaths()).toContain('/api/plugins/catalog');
    const labels = [...container.querySelectorAll('button')].map((button) => button.textContent ?? '');
    expect(labels.some((label) => label.includes(en.settings.plugins.surfacesTab))).toBe(true);
  });
});
