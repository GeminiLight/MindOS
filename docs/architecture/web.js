/*
 * The Web tab's diagram, route explorer, page list and file drill-downs.
 * Prose lives here and in data.js; counts come from generated/inventory.js
 * (docs/architecture/measure.mjs), so they never drift from the code.
 */

// ── Diagram: one request, browser → core ────────────────────────────────
const DIAGRAM_COLUMNS = [
  { name: '浏览器', ids: ['d-pages', 'd-components', 'd-stores'] },
  { name: '网络', ids: ['d-fetch', 'd-turn-sse', 'd-events-sse'] },
  { name: 'Next 服务端', ids: ['d-proxy', 'd-delegated', 'd-owned'] },
  { name: '宿主接缝', ids: ['d-adapter', 'd-turnhost', 'd-weblib'] },
  { name: '产品核心', ids: ['d-hono', 'd-lane', 'd-bus'] },
];

const S = INVENTORY.summary;
const ownedCount = S.routes - S.delegated;

const DIAGRAM_NODES = {
  'd-pages': {
    title: '页面', sub: `app/**/page.tsx · ${S.pages} 个`,
    desc: '页面只负责取数和挑选要渲染的组件；交互都在 components 里。下方「页面清单」列出每个页面渲染哪个组件。',
    facts: [`${S.pages} 个页面，其中 ${S.devPages} 个是 dev/ 下的组件演示页`, '服务端页面直接读文件（如 view/[...path] 用 lib/fs），不绕一圈 API'],
    files: ['app/view/[...path]/page.tsx', 'app/chat/[sessionId]/page.tsx'],
  },
  'd-components': {
    title: '组件', sub: 'components/* · 11.3 万行',
    desc: '界面本体：外壳（Activity Bar + 面板）、对话、Agents、回响、Studio、设置、渲染器。组件不直接持有跨页面的状态，那些在 store 里。',
    facts: ['最大的几块：回响 1.8 万、设置 1.6 万、Studio 1.5 万、Agents 1.4 万', '色值只用 CSS 变量，焦点环 focus-visible，z-index 五档'],
    files: ['components/ShellLayout.tsx', 'components/chat/ChatContent.tsx'],
  },
  'd-stores': {
    title: 'store 与 hooks', sub: `lib/*-store · hooks/ ×${S.hooks}`,
    desc: '组件之外的状态：会话列表与运行中的轮次放在 React 外，组件卸载后轮次照样跑完、照样落盘。hooks 封装取数与交互，并订阅服务端事件来刷新。',
    facts: ['agent-session-store → agent-run-store，单向依赖', 'useAgentChat：发消息、解析流、断线重连', '订阅 /api/events 的 hook 见下方「实时事件」'],
    files: ['lib/agent-session-store.ts', 'lib/agent-run-store.ts', 'hooks/useAgentChat.ts'],
  },
  'd-fetch': {
    title: '普通请求', sub: 'fetch · JSON',
    desc: '绝大多数交互：读文件、列会话、改设置、查 agent 运行时。都带 cache: no-store，缓存由服务端 ETag 与 store 自己管理。',
    facts: ['一律 /api/* 同源请求', '浏览器扩展、移动端走同一批路由'],
    files: ['lib/api/', 'hooks/useRuntimeCatalog.ts'],
  },
  'd-turn-sse': {
    title: '对话流', sub: 'POST …/turns · SSE',
    desc: '发一条消息就开一条 SSE：text_delta、tool_start / tool_end、tool_diff、agent_plan、context_usage、审批请求，直到 done 或 error。',
    facts: ['断开后在宽限期内可以重连（/api/agent-runs/reattach）', '取消走 /api/agent-runs/cancel，不靠断开连接'],
    files: ['app/api/agent/sessions/[sessionId]/turns/route.ts', 'app/api/agent-runs/reattach/route.ts'],
  },
  'd-events-sse': {
    title: '事件流', sub: 'GET /api/events · SSE',
    desc: `一条常驻长连接推送 ${INVENTORY.eventTypes.length} 种事件，替代各处的定时轮询。断线 1s → 30s 退避重连，带 Last-Event-ID 补发；连不上才降级为慢速轮询。`,
    facts: ['文件树、Studio 页面、Agents 面板、待审批动作都靠它刷新', '跨进程的写入（CLI、MCP）由 ledger tail bridge 补发进来'],
    files: ['lib/server-events.ts', 'app/api/events/route.ts'],
  },
  'd-proxy': {
    title: '鉴权', sub: 'proxy.ts',
    desc: '每个请求先过这里：校验 Web 密码或 Bearer Token，补 CORS。公开路由从核心路由表里 auth: public 的条目算出来，再加 /api/auth。',
    facts: ['HEAD 按 GET 处理，方便健康探测', '核心应用按同一份契约再验一次'],
    files: ['proxy.ts'],
  },
  'd-delegated': {
    title: `委托路由 ×${S.delegated}`, sub: 'delegateToMindos(...)',
    desc: `这些路由文件只有一行，把方法和路径交给核心路由表。核心那边 ${S.coreRoutes} 条路由是唯一实现，Web 与独立 Product Server 共用。`,
    facts: ['新业务路由加在核心，不在 Web 写逻辑', '下方「路由清单」可按委托 / 自有筛选'],
    files: ['app/api/_mindos-adapter.ts'],
  },
  'd-owned': {
    title: `自有路由 ×${ownedCount}`, sub: 'Next 自己实现',
    desc: '必须在 Web 的（对话流、事件流、取消与重连要找到同一进程里的运行），依赖 Web 宿主的（Obsidian 插件、飞书 webhook），以及还没迁到核心的（回响、研究）。',
    facts: ['回响 18、Obsidian 插件 10、研究 6 是大头'],
    files: ['app/api/echo/', 'app/api/obsidian-plugins/'],
  },
  'd-adapter': {
    title: '核心适配', sub: '_mindos-adapter · _mindos-services',
    desc: 'Web 只创建一次核心的 Hono 应用，把宿主能力注入它的可选插槽（读文件、搜索、设置、渠道、agent 流），再把结果转成 Next Response（流和二进制原样透传）。',
    facts: ['createWebMindosServices：collectAllFiles、search、readSettings、channels …', 'toNextResponse：JSON / 流 / 二进制 / 204'],
    files: ['app/api/_mindos-adapter.ts', 'app/api/_mindos-services.ts'],
  },
  'd-turnhost': {
    title: '对话轮次宿主', sub: 'app/api/agent/_lib',
    desc: '解析请求、组装上下文、按所选 runtime 懒加载 native / acp / mindos-pi 入口，再交给核心 runRuntimeLaneTurn。ACP lane 与 Codex 共用 acp-lane-deps。',
    facts: ['turn-runner：一轮的总控', 'turn-runtime-lane：选 lane', 'acp-lane-deps：Web 的 ACP 会话服务'],
    files: ['app/api/agent/_lib/turn-runner.ts', 'app/api/agent/_lib/turn-runtime-lane.ts', 'app/api/agent/_lib/acp-lane-deps.ts'],
  },
  'd-weblib': {
    title: 'Web 独有 lib', sub: 'obsidian-compat · echo · im …',
    desc: '还在 Web 的业务逻辑：Obsidian 兼容层（2.7 万行）、回响的卡片与约定检测、IM 渠道、Web 侧文件内核。自有路由主要落到这里。',
    facts: ['lib/obsidian-compat 2.7 万 · lib/core 5.3 千 · lib/im 4.3 千'],
    files: ['lib/obsidian-compat/', 'lib/echo-agreement-detection.ts', 'lib/im/'],
  },
  'd-hono': {
    title: `核心路由表 ×${S.coreRoutes}`, sub: '@geminilight/mindos/server',
    desc: '按领域导出路由定义，createMindosApp 从表构建 Hono 应用：契约鉴权、body 限额、ETag、SSE。处理器在 server/handlers。',
    facts: ['领域：files / search / knowledge / agent / acp / im / automations / settings / mcp / views …'],
    files: ['packages/mindos/src/server/routes/', 'packages/mindos/src/server/app.ts'],
  },
  'd-lane': {
    title: 'lane 生命周期', sub: 'runRuntimeLaneTurn',
    desc: '四条 lane（内置 Pi、ACP、Claude CLI、Codex 经 codex-acp）共用的一轮生命周期：ledger、capsule、取消与超时分类、断连宽限、审批桥。',
    facts: ['详见「Agent 怎么跑」与「数据流」'],
    files: ['packages/mindos/src/agent/runtime/lane-runner.ts'],
  },
  'd-bus': {
    title: '事件总线', sub: 'server/events/bus',
    desc: '核心里任何变化（文件、视图、运行、设置、ACP 会话）都发到总线，/api/events 把它推给所有打开的窗口。',
    facts: ['Last-Event-ID 重放', '跨进程变更经 ledger tail bridge'],
    files: ['packages/mindos/src/server/events/bus.ts'],
  },
};

const DIAGRAM_EDGES = [
  ['d-pages', 'd-components', '渲染'],
  ['d-components', 'd-stores', '读写'],
  ['d-stores', 'd-fetch', ''],
  ['d-stores', 'd-turn-sse', '发消息'],
  ['d-events-sse', 'd-stores', '推送'],
  ['d-fetch', 'd-proxy', ''],
  ['d-turn-sse', 'd-proxy', ''],
  ['d-events-sse', 'd-proxy', ''],
  ['d-proxy', 'd-delegated', ''],
  ['d-proxy', 'd-owned', ''],
  ['d-delegated', 'd-adapter', ''],
  ['d-owned', 'd-turnhost', '对话'],
  ['d-owned', 'd-weblib', '回响等'],
  ['d-adapter', 'd-hono', '注入宿主能力'],
  ['d-turnhost', 'd-lane', ''],
  ['d-hono', 'd-bus', '发事件'],
  ['d-lane', 'd-bus', ''],
];

/** Who in Web listens to each server event (measured by grep, see measure notes). */
const EVENT_NOTES = {
  'views.changed': ['Studio 页面与视图', 'PageWorkspace · PagesLibrary · WorkViewWorkspace'],
  'tree.changed': ['文件树、侧栏', 'useTreeVersionSync'],
  'agent-run.event': ['运行时间线、待审批、会话投影', 'useAgentRunTimeline · usePendingAgentActions · useRuntimeSessionProjection'],
  'skills.changed': ['技能列表', 'mcp-store'],
  'mcp.changed': ['MCP 状态、就绪度', 'mcp-store · useRuntimeReadiness'],
  'sync.changed': ['同步状态', 'sync-status-store'],
  'runtime.changed': ['agent 运行时目录与探测', 'useRuntimeCatalog · useAcpDetection · useNativeRuntimeDetection …'],
  'settings.changed': ['设置变化后重新探测 agent', 'useAcpDetection · useNativeRuntimeDetection'],
  'control-plane.changed': ['Web 里暂无订阅者', '—'],
  'run.pending-actions.changed': ['待审批 / 待回答', 'usePendingAgentActions'],
  'acp.session.changed': ['ACP 会话投影', 'useRuntimeSessionProjection'],
  'heartbeat': ['保活，不触发刷新', 'lib/server-events'],
  'ready': ['连上后带树版本，触发一次对齐', 'lib/server-events'],
};

// ── Rendering ───────────────────────────────────────────────────────────
function renderDiagram() {
  const host = $('#web-diagram');
  host.innerHTML = `<svg class="d-edges" aria-hidden="true"></svg><div class="d-cols">${DIAGRAM_COLUMNS.map((c) => `
    <div class="d-col"><div class="d-col-name">${esc(c.name)}</div>
      ${c.ids.map((id) => {
        const n = DIAGRAM_NODES[id];
        return `<button type="button" class="d-node" data-d="${id}"><b>${esc(n.title)}</b><span>${esc(n.sub)}</span></button>`;
      }).join('')}
    </div>`).join('')}</div>`;
  host.querySelectorAll('.d-node').forEach((el) => {
    el.addEventListener('mouseenter', () => highlightDiagram(el.dataset.d));
    el.addEventListener('mouseleave', () => highlightDiagram(null));
    el.addEventListener('focus', () => highlightDiagram(el.dataset.d));
    el.addEventListener('blur', () => highlightDiagram(null));
    el.addEventListener('click', () => openNode(el.dataset.d));
  });
}

function drawDiagramEdges() {
  const host = $('#web-diagram');
  if (!host || !host.offsetParent) return;
  const svg = host.querySelector('.d-edges');
  const root = host.getBoundingClientRect();
  const box = (id) => {
    const r = host.querySelector(`[data-d="${id}"]`).getBoundingClientRect();
    return { l: r.left - root.left, r: r.right - root.left, t: r.top - root.top, b: r.bottom - root.top, cx: r.left - root.left + r.width / 2, cy: r.top - root.top + r.height / 2 };
  };
  const parts = DIAGRAM_EDGES.map(([from, to, label], i) => {
    const a = box(from), b = box(to);
    let d, lx, ly;
    if (Math.abs(a.cx - b.cx) < 8) {
      // Same column: straight down (or up).
      const down = b.cy > a.cy;
      const y1 = down ? a.b : a.t, y2 = down ? b.t : b.b;
      d = `M ${a.cx} ${y1} L ${b.cx} ${y2}`; lx = a.cx + 6; ly = (y1 + y2) / 2 + 4;
    } else if (b.cx > a.cx) {
      const mx = (a.r + b.l) / 2;
      d = `M ${a.r} ${a.cy} C ${mx} ${a.cy}, ${mx} ${b.cy}, ${b.l} ${b.cy}`; lx = mx; ly = (a.cy + b.cy) / 2 - 5;
    } else {
      // Backward (an event pushed to the browser): loop under both cards.
      const y = Math.max(a.b, b.b) + 18;
      d = `M ${a.cx} ${a.b} C ${a.cx} ${y}, ${b.cx} ${y}, ${b.cx} ${b.b}`; lx = (a.cx + b.cx) / 2; ly = y + 2;
    }
    return `<path d="${d}" data-e="${i}" marker-end="url(#d-arrow)"/>${label ? `<text data-e="${i}" x="${lx}" y="${ly}" text-anchor="${Math.abs(a.cx - b.cx) < 8 ? 'start' : 'middle'}">${esc(label)}</text>` : ''}`;
  });
  svg.setAttribute('viewBox', `0 0 ${root.width} ${root.height}`);
  svg.innerHTML = `<defs><marker id="d-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)"/></marker></defs>${parts.join('')}`;
}

function highlightDiagram(id) {
  const host = $('#web-diagram');
  const related = new Set(id ? [id] : []);
  DIAGRAM_EDGES.forEach(([from, to], i) => {
    const hot = id && (from === id || to === id);
    if (hot) { related.add(from); related.add(to); }
    host.querySelectorAll(`[data-e="${i}"]`).forEach((el) => el.classList.toggle('hot', Boolean(hot)));
  });
  host.classList.toggle('focused', Boolean(id));
  host.querySelectorAll('.d-node').forEach((el) => el.classList.toggle('dim', Boolean(id) && !related.has(el.dataset.d)));
}

/** Biggest files of a node's directories, appended to its drawer. */
function drawerFileBreakdown(n) {
  if (!n.dirs) return '';
  return n.dirs.map((dir) => {
    const m = INVENTORY.modules[dir];
    if (!m) return '';
    const max = m.top[0]?.loc || 1;
    const rows = m.top.map((f) => `<tr><td><code>${esc(f.file)}</code></td><td class="fb"><i style="width:${(f.loc / max) * 100}%"></i></td><td class="num">${f.loc.toLocaleString('zh-CN')}</td></tr>`).join('');
    return `<h4 class="dirhead"><code>${esc(dir)}</code> · ${m.count} 个文件 · ${m.total.toLocaleString('zh-CN')} 行</h4><table class="files-table">${rows}</table>${m.count > m.top.length ? `<p class="more">另有 ${m.count - m.top.length} 个较小的文件</p>` : ''}`;
  }).join('');
}

// ── Route explorer ──────────────────────────────────────────────────────
let routeFilter = 'all';
let routeQuery = '';
const coreRouteKeys = new Set(INVENTORY.coreRoutes.map((r) => `${r.method} ${r.path}`));

function renderRoutes() {
  const counts = {
    all: INVENTORY.routes.length,
    delegated: INVENTORY.routes.filter((r) => r.delegated).length,
    owned: INVENTORY.routes.filter((r) => !r.delegated).length,
    stream: INVENTORY.routes.filter((r) => r.stream).length,
  };
  const labels = { all: '全部', delegated: '委托给核心', owned: 'Web 自有', stream: '流式' };
  $('#route-filters').innerHTML = Object.keys(labels).map((k) => `<button type="button" data-rf="${k}" aria-pressed="${k === routeFilter}">${labels[k]} <span>${counts[k]}</span></button>`).join('');
  $('#route-filters').querySelectorAll('[data-rf]').forEach((b) => b.addEventListener('click', () => { routeFilter = b.dataset.rf; renderRoutes(); }));

  const q = routeQuery.trim().toLowerCase();
  const visible = INVENTORY.routes.filter((r) => (
    (routeFilter === 'all' || (routeFilter === 'delegated' ? r.delegated : routeFilter === 'owned' ? !r.delegated : r.stream))
    && (!q || r.path.toLowerCase().includes(q))
  ));
  const groups = new Map();
  for (const r of visible) {
    if (!groups.has(r.domain)) groups.set(r.domain, []);
    groups.get(r.domain).push(r);
  }
  // Domains with a single route read better as one group than as a column
  // of one-line boxes.
  const singles = [...groups.entries()].filter(([, rows]) => rows.length === 1);
  if (singles.length > 3) {
    for (const [domain] of singles) groups.delete(domain);
    groups.set(`其余 ${singles.length} 个领域`, singles.map(([, rows]) => rows[0]));
  }
  const rest = (name) => (name.startsWith('其余') ? 1 : 0);
  const sorted = [...groups.entries()].sort((a, b) => rest(a[0]) - rest(b[0]) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
  $('#route-list').innerHTML = sorted.length ? sorted.map(([domain, rows]) => {
    const owned = rows.filter((r) => !r.delegated).length;
    return `<details class="rgroup"${q || routeFilter !== 'all' ? ' open' : ''}>
      <summary><b>${domain.startsWith('其余') ? esc(domain) : `/api/${esc(domain)}`}</b><span class="rcount">${rows.length}</span>${owned ? `<span class="tag">${owned} 自有</span>` : ''}</summary>
      <table class="routes">${rows.map((r) => {
        const inCore = r.delegated && r.methods.some((m) => coreRouteKeys.has(`${m} ${r.path}`));
        return `<tr>
          <td class="methods">${r.methods.map((m) => `<span class="m m-${m.toLowerCase()}">${m}</span>`).join('')}</td>
          <td><code>${esc(r.path)}</code></td>
          <td class="kind">${r.delegated ? `<span class="tag">${inCore ? '→ 核心' : '委托'}</span>` : '<span class="tag amber">Web 自有</span>'}${r.stream ? '<span class="tag">SSE</span>' : ''}</td>
        </tr>`;
      }).join('')}</table>
    </details>`;
  }).join('') : '<p class="empty">没有匹配的路由</p>';
}

// ── Pages, events, hooks ────────────────────────────────────────────────
function renderPages() {
  const groups = new Map();
  for (const p of INVENTORY.pages) {
    const key = p.route === '/' ? '/' : '/' + p.route.split('/')[1];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  $('#page-list').innerHTML = [...groups.entries()].map(([key, pages]) => `<div class="pgroup">
    <div class="pg-head"><code>${esc(key)}</code><span>${pages.length}</span></div>
    ${pages.map((p) => `<div class="prow"><code class="proute">${esc(p.route)}</code><span class="prender">${p.renders.length ? p.renders.map((r) => esc(r.split('/').pop())).join(' · ') : '<i>页面内实现</i>'}</span></div>`).join('')}
  </div>`).join('');
}

function renderEvents() {
  $('#event-list').innerHTML = INVENTORY.eventTypes.map((t) => {
    const [what, who] = EVENT_NOTES[t] || ['', ''];
    return `<tr><td><code>${esc(t)}</code></td><td>${esc(what)}</td><td class="who">${esc(who)}</td></tr>`;
  }).join('');
}

function renderHooks() {
  const max = INVENTORY.hooks[0]?.loc || 1;
  $('#hook-list').innerHTML = INVENTORY.hooks.map((h) => `<div class="hook"><code>${esc(h.name)}</code><i style="width:${(h.loc / max) * 100}%"></i><span>${h.loc}</span></div>`).join('');
}

function renderWebDeep() {
  renderDiagram();
  renderRoutes();
  renderPages();
  renderEvents();
  renderHooks();
  $('#route-search').addEventListener('input', (e) => { routeQuery = e.target.value; renderRoutes(); });
}
