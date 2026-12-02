'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, TerminalSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Toggle } from '@/components/settings/Primitives';
import type { Messages } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type EchoCopy = Messages['echoPages'];

type HookAgent = 'claude' | 'codex';
type HookState = 'installed' | 'stale' | 'absent' | 'unreadable' | 'agent-missing';
type HookAgentStatus = { agent: HookAgent; state: HookState; path: string; error?: string };
type HooksSnapshot = { command: string; agents: HookAgentStatus[] };

const AGENT_LABEL: Record<HookAgent, string> = { claude: 'Claude Code', codex: 'Codex' };

/**
 * The switch that lets Claude Code and Codex read the agreements approved on
 * this page. It sits next to the agreements because that is where the user
 * decides what a rule is; turning it on is the second half of the same act.
 *
 * Off by default. Turning an agent on edits that agent's settings file, so the
 * user first sees exactly which file changes. Agents that are not installed are
 * not shown at all, and the whole row hides when neither is.
 */
export function EchoAgentHooks({ p }: { p: EchoCopy }) {
  const [snapshot, setSnapshot] = useState<HooksSnapshot | null>(null);
  const [pending, setPending] = useState<HookAgent | null>(null);
  const [confirming, setConfirming] = useState<HookAgentStatus | null>(null);
  const [errorByAgent, setErrorByAgent] = useState<Partial<Record<HookAgent, string>>>({});

  useEffect(() => {
    let cancelled = false;
    fetch('/api/echo/agent-hooks', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: HooksSnapshot | null) => { if (!cancelled && data?.agents) setSnapshot(data); })
      .catch(() => { /* No row is better than a broken one. */ });
    return () => { cancelled = true; };
  }, []);

  const apply = useCallback(async (agent: HookAgent, action: 'install' | 'uninstall') => {
    setPending(agent);
    setErrorByAgent((current) => ({ ...current, [agent]: undefined }));
    try {
      const response = await fetch('/api/echo/agent-hooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent, action, ...(action === 'install' ? { confirmed: true } : {}) }),
      });
      const data = await response.json().catch(() => null) as (HooksSnapshot & { error?: string }) | null;
      if (data?.agents) setSnapshot({ command: data.command, agents: data.agents });
      if (!response.ok) setErrorByAgent((current) => ({ ...current, [agent]: data?.error || p.agentHooksFailed }));
    } catch {
      setErrorByAgent((current) => ({ ...current, [agent]: p.agentHooksFailed }));
    } finally {
      setPending(null);
    }
  }, [p.agentHooksFailed]);

  const visible = snapshot?.agents.filter((entry) => entry.state !== 'agent-missing') ?? [];
  if (visible.length === 0) return null;

  return (
    <div
      className="mt-4 flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-border/30 bg-muted/10 px-3 py-2.5"
      data-testid="echo-agent-hooks"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <TerminalSquare size={15} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <p className="font-sans text-sm font-medium text-foreground">{p.agentHooksTitle}</p>
          <p className="mt-0.5 font-sans text-xs leading-5 text-muted-foreground">{p.agentHooksHint}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {visible.map((entry) => {
          const on = entry.state === 'installed' || entry.state === 'stale';
          const error = errorByAgent[entry.agent] ?? (entry.state === 'unreadable' ? p.agentHooksUnreadable : undefined);
          return (
            <div key={entry.agent} className="flex items-center gap-2" data-testid={`echo-agent-hooks-${entry.agent}`}>
              <span className={cn('font-sans text-xs', on ? 'text-foreground' : 'text-muted-foreground')}>{AGENT_LABEL[entry.agent]}</span>
              <Toggle
                size="sm"
                checked={on}
                disabled={pending !== null || entry.state === 'unreadable'}
                ariaLabel={AGENT_LABEL[entry.agent]}
                title={entry.state === 'unreadable' ? `${p.agentHooksUnreadable}: ${entry.path}` : entry.path}
                onChange={(next) => {
                  if (next) setConfirming(entry);
                  else void apply(entry.agent, 'uninstall');
                }}
              />
              {entry.state === 'stale' ? (
                <button
                  type="button"
                  className="rounded font-sans text-xs text-[var(--amber)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  title={p.agentHooksStaleTitle}
                  disabled={pending !== null}
                  onClick={() => setConfirming(entry)}
                  data-testid={`echo-agent-hooks-${entry.agent}-update`}
                >
                  {p.agentHooksStale}
                </button>
              ) : null}
              {error ? (
                <span title={error} className="text-error" data-testid={`echo-agent-hooks-${entry.agent}-error`}>
                  <AlertTriangle size={13} aria-label={error} />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      <Dialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[480px]" data-testid="echo-agent-hooks-confirm">
          {confirming ? (
            <>
              <DialogHeader>
                <DialogTitle>{p.agentHooksConfirmTitle(AGENT_LABEL[confirming.agent])}</DialogTitle>
                <DialogDescription>{p.agentHooksConfirmBody}</DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <p className="font-sans text-xs text-muted-foreground">{p.agentHooksFileLabel}</p>
                <code className="block break-all rounded-md bg-muted/40 px-2.5 py-2 font-mono text-xs text-foreground">{confirming.path}</code>
                <code className="block break-all rounded-md bg-muted/20 px-2.5 py-2 font-mono text-[0.68rem] leading-5 text-muted-foreground">{snapshot?.command}</code>
                {confirming.agent === 'codex' ? (
                  <p className="font-sans text-xs leading-5 text-muted-foreground">{p.agentHooksConfirmCodexNote}</p>
                ) : null}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirming(null)}>{p.agentHooksCancel}</Button>
                <Button
                  variant="amber"
                  data-testid="echo-agent-hooks-confirm-action"
                  onClick={() => {
                    const agent = confirming.agent;
                    setConfirming(null);
                    void apply(agent, 'install');
                  }}
                >
                  {p.agentHooksConfirmAction}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
