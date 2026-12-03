/*
 * Product core tab, at file granularity, plus the two-host turn table on the
 * Agent tab. Everything countable comes from INVENTORY.core (measure.mjs):
 * submodules, their files, the imports between them and the public subpaths.
 * Prose comes from data.js (STRATA, SUB_DETAILS, HOST_TURN).
 *
 * Loaded before the main script; its functions run at boot, after the main
 * script has defined $, esc, fmt, locLabel and openNode.
 */

const CORE = INVENTORY.core;
const ROOT_SUB = '(根文件)';
const CONSUMER_NAMES = { web: 'Web', desktop: 'Desktop', mobile: 'Mobile', 'browser-extension': '扩展' };
const layerOf = (id) => id.split('/')[0];
const subLabel = (id) => id.replace(`/${ROOT_SUB}`, ' 根目录');
const subPath = (id) => `packages/mindos/src/${id.endsWith(ROOT_SUB) ? `${layerOf(id)}/*.ts` : id}`;
const usersLabel = (users) => Object.entries(users).map(([pkg, n]) => `${CONSUMER_NAMES[pkg] || pkg} ${n}`).join(' · ');

/** Outgoing / incoming submodule imports, strongest first. */
function subEdges(id) {
  const out = CORE.edges.filter((e) => e.from === id).sort((a, b) => b.count - a.count);
  const inc = CORE.edges.filter((e) => e.to === id).sort((a, b) => b.count - a.count);
  return { out, inc };
}

function isAllowed(from, to) {
  return from === to || (LAYER_ALLOWED[from] || []).includes(to);
}

/** A core submodule (`agent/runtime`, `server/(根文件)`) as a drawer entry. */
function subDetail(id) {
  const m = CORE.subs[id];
  if (!m) return null;
  const lines = SUB_DETAILS[id] || [];
  const { out, inc } = subEdges(id);
  const exposed = CORE.subpaths.filter((p) => p.sub === id);
  const max = m.top[0]?.loc || 1;
  const fileRows = m.top.map((f) => `<tr><td><code>${esc(f.file)}</code></td><td class="fb"><i style="width:${(f.loc / max) * 100}%"></i></td><td class="num">${f.loc.toLocaleString('zh-CN')}</td></tr>`).join('');
  const edgeBtn = (e, other, dir) => {
    const bad = dir === '→' ? !isAllowed(layerOf(id), layerOf(other)) : !isAllowed(layerOf(other), layerOf(id));
    return `<button type="button" data-goto="${esc(other)}"${bad ? ' class="bad"' : ''}><span class="dir">${dir}</span>${esc(subLabel(other))}<span class="cnt">${e.count}</span></button>`;
  };
  const extra = `
    <h4 class="dirhead">文件 · ${m.count} 个 · ${m.total.toLocaleString('zh-CN')} 行</h4>
    <table class="files-table">${fileRows}</table>
    ${m.count > m.top.length ? `<p class="more">另有 ${m.count - m.top.length} 个较小的文件</p>` : ''}
    ${out.length ? `<h4>它依赖（import 语句数）</h4><div class="links sub-links">${out.map((e) => edgeBtn(e, e.to, '→')).join('')}</div>` : '<h4>它依赖</h4><p class="more">不依赖其他子模块</p>'}
    ${inc.length ? `<h4>谁依赖它</h4><div class="links sub-links">${inc.map((e) => edgeBtn(e, e.from, '←')).join('')}</div>` : '<h4>谁依赖它</h4><p class="more">没有其他子模块 import 它</p>'}
    ${exposed.length ? `<h4>对外子路径</h4><ul class="files">${exposed.map((p) => `<li><code>@geminilight/mindos${esc(p.key.slice(1))}</code>${Object.keys(p.users).length ? ` <span class="more">${esc(usersLabel(p.users))} 个文件在用</span>` : ''}</li>`).join('')}</ul>` : ''}`;
  return {
    title: subLabel(id),
    sub: subPath(id),
    loc: m.total,
    desc: lines[0] || `${m.count} 个文件。下面是按行数排的文件，以及它和其他子模块之间的 import。`,
    facts: lines.slice(1),
    files: [],
    extra,
  };
}

// ── Layer stack ─────────────────────────────────────────────────────────
function renderCore() {
  const byName = Object.fromEntries(CORE.layers.map((l) => [l.name, l]));
  $('#core-stack').innerHTML = STRATA.map((s, i) => {
    const layer = byName[s.name];
    const chips = layer.subs.map((x) => {
      const name = x.id.split('/')[1];
      const described = SUB_DETAILS[x.id] ? ' described' : '';
      return `<button type="button" class="chip link${described}" data-sub="${esc(x.id)}"><b>${esc(name)}</b><span>${fmt(x.loc)}</span></button>`;
    }).join('');
    const arrow = i < STRATA.length - 1 ? `<div class="arrow-row" aria-hidden="true">↓ 依赖</div>` : '';
    return `<div class="stratum">
      <div class="s-name">${esc(s.name)}<small>${esc(s.note)} · ${locLabel(layer.loc)}</small></div>
      <div><div class="s-allow">${esc(s.allow)}</div><div class="chips">${chips}</div></div>
    </div>${arrow}`;
  }).join('');
  $('#core-stack').querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => openNode(b.dataset.sub)));
  renderLayerMatrix();
  renderSubpaths();
}

// ── Layer × layer import matrix ─────────────────────────────────────────
function renderLayerMatrix() {
  const order = STRATA.map((s) => s.name);
  const cell = {};
  for (const e of CORE.edges) {
    const key = `${layerOf(e.from)}>${layerOf(e.to)}`;
    cell[key] = (cell[key] || 0) + e.count;
  }
  const violations = Object.entries(cell).filter(([key]) => { const [a, b] = key.split('>'); return !isAllowed(a, b); });
  const head = `<tr><th scope="col">从 ↓ 引用 →</th>${order.map((n) => `<th scope="col">${esc(n)}</th>`).join('')}</tr>`;
  const rows = order.map((from) => `<tr><th scope="row">${esc(from)}</th>${order.map((to) => {
    const n = cell[`${from}>${to}`] || 0;
    const cls = from === to ? 'self' : isAllowed(from, to) ? 'ok' : 'bad';
    return `<td class="${n ? cls : 'zero'}" title="${esc(`${from} → ${to}：${n} 条 import${from === to ? '（层内子模块之间）' : isAllowed(from, to) ? '' : '（违反分层）'}`)}">${n || '·'}</td>`;
  }).join('')}</tr>`).join('');
  $('#core-matrix').innerHTML = `<div class="scroll-x"><table class="matrix">${head}${rows}</table></div>
    <p class="more">${violations.length ? `<strong class="bad">有 ${violations.length} 处违反分层</strong>` : '没有违反分层的 import'}，
    共 ${CORE.edges.length} 对子模块之间有依赖。数字是 import 语句数，对角线是同一层内不同子模块之间的引用。</p>`;
}

// ── Public subpaths ─────────────────────────────────────────────────────
function renderSubpaths() {
  const groups = [...STRATA.map((s) => s.name), null];
  const rows = groups.map((layer) => {
    const items = CORE.subpaths.filter((p) => p.layer === layer);
    if (!items.length) return '';
    return `<tr class="grp"><th colspan="3">${layer ? esc(layer) : '入口与 barrel（在各层之上）'} · ${items.length}</th></tr>${items.map((p) => `
      <tr><td><code>@geminilight/mindos${esc(p.key.slice(1))}</code></td>
      <td>${p.sub ? `<button type="button" class="linkish" data-sub="${esc(p.sub)}">${esc(subLabel(p.sub))}</button>` : `<code>src/${esc(p.file)}</code>`}</td>
      <td class="users">${Object.keys(p.users).length ? esc(usersLabel(p.users)) : '<span class="more">包内与 CLI</span>'}</td></tr>`).join('')}`;
  }).join('');
  const used = CORE.subpaths.filter((p) => Object.keys(p.users).length).length;
  $('#core-subpaths').innerHTML = `<details><summary>${CORE.subpaths.length} 个子路径，其中 ${used} 个被 Web / Desktop / Mobile / 扩展直接 import（展开）</summary>
    <div class="scroll-x"><table class="subpaths"><tr><th>子路径</th><th>源码所在子模块</th><th>使用方（文件数）</th></tr>${rows}</table></div></details>`;
  $('#core-subpaths').querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => openNode(b.dataset.sub)));
}

// ── One turn, two hosts (Agent tab) ─────────────────────────────────────
function renderHostTurn() {
  const counts = {};
  for (const row of HOST_TURN) counts[row[3]] = (counts[row[3]] || 0) + 1;
  const legend = Object.entries(HOST_TURN_STATUS).map(([key, [label, color]]) =>
    `<span class="st"><i style="background:${color}"></i>${esc(label)} ${counts[key] || 0}</span>`).join('');
  const rows = HOST_TURN.map(([step, web, ps, status, note], i) => {
    const [label, color] = HOST_TURN_STATUS[status];
    return `<tr><td class="n">${i + 1}</td><td><b>${esc(step)}</b><div class="note">${esc(note)}</div></td>
      <td><code>${esc(web)}</code></td><td><code>${esc(ps)}</code></td>
      <td class="st-cell"><span class="st"><i style="background:${color}"></i>${esc(label)}</span></td></tr>`;
  }).join('');
  $('#host-turn').innerHTML = `<div class="legend">${legend}</div>
    <div class="scroll-x"><table class="host-turn"><tr><th></th><th>步骤</th><th>Web（app/api/agent/_lib）</th><th>Product Server（agent-turn-service.ts）</th><th>状态</th></tr>${rows}</table></div>`;
}
