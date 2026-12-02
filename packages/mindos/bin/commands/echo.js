import { existsSync, readFileSync } from 'node:fs';
import { bold, dim, cyan, green, red, yellow } from '../lib/colors.js';
import { loadConfig } from '../lib/config.js';
import { CLI_PATH, CONFIG_PATH } from '../lib/constants.js';
import { loadAgentConfigBundle } from '../lib/agent-config.js';
import { stripBom } from '../lib/jsonc.js';
import { output, isJsonMode, EXIT, printCommandHelp } from '../lib/command.js';
import { getBaseUrl, getAuthHeaders } from '../lib/remote.js';

/**
 * A thin client over `/api/echo/cards`, like `mindos search` is over
 * `/api/search`. Echo's generation and review logic stays server-side: a second
 * implementation here would be a second set of rules to keep in step, and every
 * other knowledge command already reaches the running server.
 */

export const meta = {
  name: 'echo', group: 'Knowledge',
  summary: 'Review what MindOS learned from your agent sessions',
  usage: 'mindos echo [--approve <id> | --reject <id> | --context | --install-hooks [agent]]',
  flags: {
    '--segment <name>': 'promotion (default) or insight',
    '--all': 'Include playbooks and practices, not just agreements',
    '--reviewed': 'Include cards already approved or rejected',
    '--approve <id>': 'Approve a card and write it where it takes effect',
    '--reject <id>': 'Reject a card',
    '--note <text>': 'Note to store with the review',
    '--context': 'Print your approved rules for an agent session (used by hooks)',
    '--install-hooks [agent]': 'Make Claude Code / Codex load your rules at session start (claude, codex, or all)',
    '--uninstall-hooks [agent]': 'Remove those session-start hooks',
    '--hooks-status': 'Show whether each agent loads your rules',
    '--json': 'Output as JSON',
  },
  examples: [
    'mindos echo',
    'mindos echo --all --reviewed',
    'mindos echo --approve echo-card-a1b2c3',
    'mindos echo --install-hooks',
  ],
};

const SEGMENTS = ['promotion', 'insight'];
const REVIEWED = ['approved', 'rejected'];

export function resolveSegment(flags) {
  const segment = typeof flags.segment === 'string' && flags.segment.trim() ? flags.segment.trim() : 'promotion';
  if (!SEGMENTS.includes(segment)) {
    throw new Error(`--segment must be one of: ${SEGMENTS.join(', ')}`);
  }
  return segment;
}

export function buildCardsUrl(baseUrl, segment) {
  return `${String(baseUrl).replace(/\/+$/, '')}/api/echo/cards?segment=${encodeURIComponent(segment)}`;
}

/** Agreements only by default: they are the cards that change agent behaviour. */
export function selectAgreements(cards, flags) {
  if (!Array.isArray(cards)) return [];
  return cards.filter((card) => {
    if (!card || typeof card !== 'object') return false;
    if (!flags.all && card.kind !== 'agreement') return false;
    if (!flags.reviewed && REVIEWED.includes(card.review?.status)) return false;
    return true;
  });
}

export function formatAgreementLine(card) {
  const rule = String(card.content ?? card.title ?? card.id ?? '').replace(/\s+/g, ' ').trim();
  const label = String(card.source?.label ?? '').replace(/\s+/g, ' ').trim();
  const status = card.review?.status === 'approved'
    ? green(`已生效 → ${card.review.targetPath ?? ''}`.trim())
    : card.review?.status === 'rejected'
      ? dim('已拒绝')
      : '';
  const meta = [label, status].filter(Boolean).join('  ');
  return `  ${cyan(rule || '(empty)')}\n    ${dim(card.id ?? '')}${meta ? `  ${meta}` : ''}`;
}

export async function reviewCard(baseUrl, headers, segment, id, action, note) {
  const res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/api/echo/cards`, {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ segment, id, action, ...(note ? { note } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `API error (${res.status})`);
  return data.review ?? {};
}

/**
 * The knowledge base the hook should read. Read straight from the config file:
 * `--context` runs at the start of every agent session, so it must not write
 * config (loadConfig may persist a session secret) or need a running server.
 */
export function resolveContextMindRoot(env = process.env, configPath = CONFIG_PATH) {
  if (env.MIND_ROOT?.trim()) return env.MIND_ROOT.trim();
  try {
    if (!existsSync(configPath)) return null;
    const config = JSON.parse(stripBom(readFileSync(configPath, 'utf-8')));
    return typeof config.mindRoot === 'string' && config.mindRoot.trim() ? config.mindRoot.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Print the rules for a SessionStart hook. Never fails the session: whatever
 * goes wrong, the agent starts normally, just without the rules, and the
 * reason goes to stderr where the agent keeps it out of the model's context.
 */
export async function printAgentContext({ env = process.env, configPath = CONFIG_PATH, write = (text) => process.stdout.write(text) } = {}) {
  try {
    const mindRoot = resolveContextMindRoot(env, configPath);
    if (!mindRoot) return '';
    const { readAgentContext } = await import('../../dist/knowledge/preferences/agent-context.js');
    const context = readAgentContext(mindRoot);
    if (context) write(`${context}\n`);
    return context;
  } catch (err) {
    process.stderr.write(`mindos echo --context: ${err?.message ?? err}\n`);
    return '';
  }
}

const HOOK_AGENTS = ['claude', 'codex'];
const HOOK_AGENT_LABEL = { claude: 'Claude Code', codex: 'Codex' };
const HOOK_STATE_LABEL = {
  installed: green('loads your rules'),
  stale: yellow('outdated hook — run mindos echo --install-hooks'),
  absent: dim('off'),
  unreadable: red('settings file unreadable'),
  'agent-missing': dim('not installed'),
};

export function resolveHookAgents(value) {
  if (value === true || value === undefined || value === 'all') return { agents: HOOK_AGENTS, explicit: false };
  const agent = String(value).trim().toLowerCase();
  if (!HOOK_AGENTS.includes(agent)) throw new Error(`Agent must be one of: ${[...HOOK_AGENTS, 'all'].join(', ')}`);
  return { agents: [agent], explicit: true };
}

async function runHooks(flags) {
  const bundle = await loadAgentConfigBundle();
  const invocation = bundle.resolveSessionContextInvocation({ env: process.env, execPath: process.execPath, cliPath: CLI_PATH });
  const options = { env: process.env, invocation };
  const action = flags['install-hooks'] !== undefined ? 'install' : flags['uninstall-hooks'] !== undefined ? 'uninstall' : 'status';
  const { agents, explicit } = resolveHookAgents(flags[`${action}-hooks`]);

  const results = [];
  let failed = false;
  for (const agent of agents) {
    const before = bundle.getSessionContextHookStatus(agent, options);
    let changed = false;
    let error;
    try {
      // Installing for "all" skips agents that are not on this machine; asking
      // for one by name that is missing is an error worth reporting.
      if (action === 'install' && (explicit || before.state !== 'agent-missing')) {
        changed = bundle.installSessionContextHook(agent, options).changed;
      } else if (action === 'uninstall') {
        changed = bundle.uninstallSessionContextHook(agent, options).changed;
      }
    } catch (err) {
      error = err.message;
      failed = true;
    }
    const after = bundle.getSessionContextHookStatus(agent, options);
    results.push({ agent, state: after.state, path: after.path, changed, ...(error ? { error } : after.error ? { error: after.error } : {}) });
  }

  if (isJsonMode(flags)) {
    output({ action, command: bundle.buildSessionContextCommand(invocation), agents: results }, flags);
  } else {
    console.log('');
    for (const result of results) {
      const note = result.changed ? `  ${dim(`updated ${result.path}`)}` : '';
      console.log(`  ${bold(HOOK_AGENT_LABEL[result.agent].padEnd(12))}${HOOK_STATE_LABEL[result.state] ?? result.state}${note}`);
      if (result.error) console.log(`  ${' '.repeat(12)}${red(result.error)}`);
    }
    if (action === 'install' && results.some((result) => result.agent === 'codex' && result.changed)) {
      console.log('');
      console.log(dim('  Codex asks you to review a new hook once. Approve "Loading your MindOS rules" when it does.'));
    }
    console.log('');
  }
  if (failed) process.exit(EXIT.ERROR);
}

export async function run(args, flags) {
  if (args.length > 0) {
    printCommandHelp({ meta });
    return;
  }
  if (flags.context) {
    await printAgentContext();
    return;
  }
  if (flags['install-hooks'] !== undefined || flags['uninstall-hooks'] !== undefined || flags['hooks-status'] !== undefined) {
    try {
      await runHooks(flags);
    } catch (err) {
      console.error(red(err.message));
      process.exit(EXIT.ERROR);
    }
    return;
  }
  loadConfig();
  const baseUrl = getBaseUrl();
  const headers = getAuthHeaders();

  let segment;
  try {
    segment = resolveSegment(flags);
  } catch (err) {
    console.error(red(err.message));
    process.exit(EXIT.ERROR);
  }

  const reviewId = typeof flags.approve === 'string' ? flags.approve : typeof flags.reject === 'string' ? flags.reject : null;
  const action = typeof flags.approve === 'string' ? 'approve' : 'reject';

  try {
    if (reviewId) {
      const review = await reviewCard(baseUrl, headers, segment, reviewId, action, flags.note);
      if (isJsonMode(flags)) { output({ id: reviewId, action, review }, flags); return; }
      const where = review.targetPath ? dim(` → ${review.targetPath}`) : '';
      console.log('');
      console.log(`${review.decision === 'approved' ? green('✓ 已批准') : yellow('已拒绝')} ${dim(reviewId)}${where}`);
      console.log('');
      return;
    }

    const res = await fetch(buildCardsUrl(baseUrl, segment), { headers, cache: 'no-store' });
    if (!res.ok) throw new Error(`API error (${res.status})`);
    const data = await res.json();
    const cards = selectAgreements(data.cards, flags);

    if (isJsonMode(flags)) { output({ segment, count: cards.length, cards }, flags); return; }
    if (cards.length === 0) {
      console.log(dim(flags.all ? 'No pending Echo cards.' : 'No pending agreements. Try --all or --reviewed.'));
      return;
    }
    console.log('');
    console.log(bold(`Echo ${segment}  (${cards.length})`));
    console.log('');
    for (const card of cards) console.log(formatAgreementLine(card));
    console.log('');
    console.log(dim('Approve with: mindos echo --approve <id>'));
    console.log('');
  } catch (err) {
    if (err.cause && err.cause.code === 'ECONNREFUSED') {
      console.error(red('MindOS not running. Start it with: mindos start'));
    } else {
      console.error(red(err.message));
    }
    process.exit(EXIT.ERROR);
  }
}
