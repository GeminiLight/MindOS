'use client';

/**
 * Obsidian migration check-up.
 *
 * Read-only: asks the product server which plugins this vault carries and which
 * plugin dialects its notes actually use, then says per item what MindOS does
 * with it today. The report is the honest answer to "will my Obsidian vault
 * work here?" — supported, shown as text, not yet, or stays in Obsidian.
 */

import { useCallback, useState } from 'react';
import { CheckCircle2, CircleDashed, Loader2, Puzzle, ScanSearch } from 'lucide-react';
import type {
  MigrationDialectEntry,
  MigrationPluginEntry,
} from '@geminilight/mindos/foundation';
import type { ObsidianMigrationReportResponse } from '@geminilight/mindos/server';
import { apiFetch } from '@/lib/api';
import { useLocale } from '@/lib/stores/locale-store';

type Copy = ReturnType<typeof useLocale>['t']['settings']['plugins']['migrationCheck'];
type Status = MigrationDialectEntry['status'] | MigrationPluginEntry['status'];

/** Status colours come from semantic tokens only. */
function statusClass(status: Status): string {
  switch (status) {
    case 'supported': return 'border-success/25 bg-success/10 text-success';
    case 'not-yet': return 'border-[var(--amber)]/25 bg-[var(--amber-subtle)] text-[var(--amber-text)]';
    default: return 'border-border bg-muted text-muted-foreground';
  }
}

function StatusBadge({ status, copy }: { status: Status; copy: Copy }) {
  return (
    <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-2xs ${statusClass(status)}`}>
      {copy.statuses[status]}
    </span>
  );
}

function DialectRow({ entry, copy }: { entry: MigrationDialectEntry; copy: Copy }) {
  const text = copy.dialects[entry.id];
  return (
    <li className="flex flex-col gap-1 py-2.5" data-dialect={entry.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{text.label}</span>
        <StatusBadge status={entry.status} copy={copy} />
        <span className="text-2xs text-muted-foreground">{copy.modes[entry.mode]}</span>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{copy.usage(entry.occurrences, entry.files)}</span>
      </div>
      <p className="text-xs text-muted-foreground">{text.note}</p>
      {entry.examples.length > 0 && (
        <p className="truncate font-mono text-2xs text-muted-foreground/80" title={entry.examples.join('\n')}>
          {copy.examples}: {entry.examples.join(' · ')}
        </p>
      )}
    </li>
  );
}

function PluginRow({ plugin, copy }: { plugin: MigrationPluginEntry; copy: Copy }) {
  return (
    <li className="flex flex-wrap items-center gap-2 py-2" data-plugin={plugin.id}>
      <span className={`text-sm ${plugin.enabled ? 'text-foreground' : 'text-muted-foreground'}`}>{plugin.name}</span>
      {plugin.version && <span className="font-mono text-2xs text-muted-foreground">{plugin.version}</span>}
      {!plugin.enabled && <span className="text-2xs text-muted-foreground">· {copy.disabled}</span>}
      <span className="ml-auto flex items-center gap-2">
        <span className="text-2xs text-muted-foreground">
          {plugin.usedDialects.length > 0
            ? plugin.usedDialects.map((id) => copy.dialects[id].label).join(' · ')
            : copy.noUsage}
        </span>
        <span className="text-2xs text-muted-foreground">{copy.modes[plugin.mode]}</span>
        <StatusBadge status={plugin.status} copy={copy} />
      </span>
    </li>
  );
}

type State =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'ready'; report: ObsidianMigrationReportResponse }
  | { status: 'error' };

export function ObsidianMigrationCheck() {
  const { t } = useLocale();
  const copy = t.settings.plugins.migrationCheck;
  const [state, setState] = useState<State>({ status: 'idle' });

  const run = useCallback(async () => {
    setState({ status: 'running' });
    try {
      const report = await apiFetch<ObsidianMigrationReportResponse>('/api/obsidian/migration-report', { cache: 'no-store' });
      setState({ status: 'ready', report });
    } catch {
      setState({ status: 'error' });
    }
  }, []);

  const report = state.status === 'ready' ? state.report : null;
  const core = report?.dialects.filter((d) => d.plugin === 'core') ?? [];
  const plugin = report?.dialects.filter((d) => d.plugin !== 'core') ?? [];

  return (
    <section
      className="rounded-xl border border-border/60 bg-card/65 p-4 shadow-[0_1px_2px_0_color-mix(in_srgb,var(--foreground)_5%,transparent)]"
      data-obsidian-migration-check
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <ScanSearch size={14} className="text-[var(--amber)]" />
            {copy.title}
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.desc}</p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={state.status === 'running'}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {state.status === 'running' && <Loader2 size={13} className="animate-spin" />}
          {state.status === 'running' ? copy.running : report ? copy.rerun : copy.run}
        </button>
      </div>

      {state.status === 'error' && <p className="mt-3 text-xs text-error">{copy.failed}</p>}

      {report && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{copy.summary(report.vault.notes, report.vault.canvases)}</span>
            {report.summary.pluginOccurrences > 0 && (
              <span className="text-foreground">{copy.understood(report.summary.pluginUnderstood, report.summary.pluginOccurrences)}</span>
            )}
            {report.vault.skipped > 0 && <span>{copy.skipped(report.vault.skipped)}</span>}
            {report.vault.truncated && <span>{copy.truncated}</span>}
          </div>

          {!report.vault.isObsidianVault && <p className="text-xs text-muted-foreground">{copy.notObsidianVault}</p>}
          {report.dialects.length === 0 && report.plugins.length === 0 && (
            <p className="text-xs text-muted-foreground">{copy.empty}</p>
          )}

          {core.length > 0 && (
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <CheckCircle2 size={12} className="text-success" />
                {copy.coreTitle}
                <span className="font-normal text-muted-foreground">{copy.coreDesc}</span>
              </h4>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {core.map((entry) => (
                  <li key={entry.id} data-dialect={entry.id}
                    className="rounded-md border border-border bg-background px-2 py-0.5 text-2xs text-muted-foreground"
                    title={copy.dialects[entry.id].note}
                  >
                    {copy.dialects[entry.id].label} <span className="tabular-nums">{entry.occurrences}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {plugin.length > 0 && (
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <CircleDashed size={12} className="text-[var(--amber)]" />
                {copy.dialectsTitle}
                <span className="font-normal text-muted-foreground">{copy.dialectsDesc}</span>
              </h4>
              <ul className="mt-1 divide-y divide-border/60">
                {plugin.map((entry) => <DialectRow key={entry.id} entry={entry} copy={copy} />)}
              </ul>
            </div>
          )}

          {report.plugins.length > 0 && (
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Puzzle size={12} className="text-muted-foreground" />
                {copy.pluginsTitle}
                <span className="font-normal text-muted-foreground">{copy.pluginsDesc}</span>
              </h4>
              <ul className="mt-1 divide-y divide-border/60">
                {report.plugins.map((p) => <PluginRow key={p.id} plugin={p} copy={copy} />)}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default ObsidianMigrationCheck;
