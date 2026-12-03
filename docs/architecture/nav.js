/*
 * Navigation polish: ⌘K search over everything on the page, shareable deep
 * links (#web/w-chat opens that card), the overview's key figures, and the
 * Web tab's sticky section nav. Loaded after the main script; it uses its
 * globals (showView, openNode, renderFlow, renderRoutes …).
 */

// ── Deep links: #<tab>/<node> ───────────────────────────────────────────
const VIEW_IDS = () => tabs.map((t) => t.dataset.view);
function currentView() {
  return (tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0]).dataset.view;
}
function parseHash() {
  const [view, ...rest] = decodeURIComponent(location.hash.replace(/^#/, '')).split('/');
  return { view: VIEW_IDS().includes(view) ? view : null, node: rest.join('/') || null };
}
function setHash(view, node) {
  history.replaceState(null, '', `#${view}${node ? `/${encodeURIComponent(node).replace(/%2F/g, '/')}` : ''}`);
}
function followHash() {
  const { view, node } = parseHash();
  if (view) showView(view);
  if (node) openNode(node);
}

// ── Search index ────────────────────────────────────────────────────────
function goTo(view, then) {
  closeDrawer();
  showView(view);
  requestAnimationFrame(() => requestAnimationFrame(then));
}
function flash(el) {
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

function buildSearchIndex() {
  const items = [];
  const add = (kind, title, sub, go, extra = '') => items.push({ kind, title, sub, go, hay: `${title} ${sub} ${extra}`.toLowerCase() });
  for (const [id, n] of Object.entries(NODES)) add('模块', n.title, n.sub, () => goTo('overview', () => openNode(id)), n.desc);
  for (const [id, n] of Object.entries(WEB_NODES)) add('Web', n.title, n.sub, () => goTo('web', () => openNode(id)), `${n.desc} ${(n.dirs || []).join(' ')}`);
  for (const [id, n] of Object.entries(DIAGRAM_NODES)) add('请求图', n.title, n.sub, () => goTo('web', () => openNode(id)), n.desc);
  for (const [id, m] of Object.entries(INVENTORY.core.subs)) {
    const open = () => goTo('core', () => openNode(id));
    add('核心子模块', subLabel(id), subPath(id), open, (SUB_DETAILS[id] || []).join(' '));
    for (const f of m.top) add('核心文件', f.file, `${subLabel(id)} · ${f.loc} 行`, open, id);
  }
  for (const p of INVENTORY.core.subpaths) add('公开子路径', `@geminilight/mindos${p.key.slice(1)}`, p.sub ? subLabel(p.sub) : `src/${p.file}`, () => goTo('core', () => (p.sub ? openNode(p.sub) : flash(document.querySelector('#core-subpaths')))));
  HOST_TURN.forEach(([step, web, ps, status, note]) => add('双宿主', step, HOST_TURN_STATUS[status][0], () => goTo('agents', () => flash(document.querySelector('#host-turn'))), `${web} ${ps} ${note}`));
  FLOWS.forEach((f, i) => add('数据流', f.name, `${f.steps.length} 步`, () => goTo('flows', () => {
    flowIndex = i; stepIndex = f.steps.length - 1; renderFlowPicker(); renderFlow();
  }), f.steps.map((s) => s.join(' ')).join(' ')));
  for (const r of INVENTORY.routes) add('路由', r.path, `${r.methods.join(' ')} · ${r.delegated ? '委托给核心' : 'Web 自有'}`, () => goTo('web', () => {
    routeFilter = 'all'; routeQuery = r.path; $('#route-search').value = r.path; renderRoutes();
    flash(document.querySelector('#route-list .rgroup'));
  }));
  for (const p of INVENTORY.pages) add('页面', p.route, p.renders.map((x) => x.split('/').pop()).join(' · ') || '页面内实现', () => goTo('web', () => {
    flash([...document.querySelectorAll('#page-list .proute')].find((el) => el.textContent === p.route)?.closest('.prow'));
  }));
  // Files: open the card whose directories contain them.
  for (const [dir, m] of Object.entries(INVENTORY.modules)) {
    const owner = Object.entries(WEB_NODES).find(([, n]) => (n.dirs || []).includes(dir))?.[0];
    if (!owner) continue;
    for (const f of m.top) add('文件', f.file, `${dir} · ${f.loc} 行`, () => goTo('web', () => openNode(owner)), dir);
  }
  return items;
}

// ── Command palette ─────────────────────────────────────────────────────
let searchIndex = null;
let paletteHits = [];
let paletteActive = 0;
const palette = document.createElement('div');
palette.className = 'palette-scrim';
palette.innerHTML = `<div class="palette" role="dialog" aria-modal="true" aria-label="搜索架构图">
  <input type="text" class="palette-input" placeholder="搜索模块、路由、页面、文件、数据流…" aria-label="搜索" autocomplete="off">
  <ul class="palette-list" role="listbox"></ul>
  <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></div>
</div>`;
document.body.appendChild(palette);
const paletteInput = palette.querySelector('.palette-input');
const paletteList = palette.querySelector('.palette-list');

function score(item, q) {
  const t = item.title.toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;
  return item.hay.includes(q) ? 3 : -1;
}
function renderPalette() {
  const q = paletteInput.value.trim().toLowerCase();
  const pool = searchIndex || (searchIndex = buildSearchIndex());
  paletteHits = q
    ? pool.map((it) => [score(it, q), it]).filter(([s]) => s >= 0).sort((a, b) => a[0] - b[0]).slice(0, 40).map(([, it]) => it)
    : pool.filter((it) => it.kind === '模块' || it.kind === '数据流').slice(0, 24);
  paletteActive = Math.min(paletteActive, Math.max(0, paletteHits.length - 1));
  paletteList.innerHTML = paletteHits.length
    ? paletteHits.map((it, i) => `<li role="option" data-i="${i}" aria-selected="${i === paletteActive}"><span class="pk">${esc(it.kind)}</span><b>${esc(it.title)}</b><span class="ps">${esc(it.sub)}</span></li>`).join('')
    : `<li class="none">没有匹配「${esc(paletteInput.value)}」的内容</li>`;
  paletteList.querySelectorAll('[data-i]').forEach((li) => {
    li.addEventListener('mousemove', () => { if (paletteActive !== Number(li.dataset.i)) { paletteActive = Number(li.dataset.i); markActive(); } });
    li.addEventListener('click', () => choose(Number(li.dataset.i)));
  });
}
function markActive() {
  paletteList.querySelectorAll('[data-i]').forEach((li) => li.setAttribute('aria-selected', String(Number(li.dataset.i) === paletteActive)));
  paletteList.querySelector(`[data-i="${paletteActive}"]`)?.scrollIntoView({ block: 'nearest' });
}
function openPalette() {
  palette.classList.add('open');
  paletteInput.value = '';
  paletteActive = 0;
  renderPalette();
  paletteInput.focus();
}
function closePalette() { palette.classList.remove('open'); }
function choose(i) {
  const hit = paletteHits[i];
  if (!hit) return;
  closePalette();
  hit.go();
}
paletteInput.addEventListener('input', () => { paletteActive = 0; renderPalette(); });
paletteInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); paletteActive = Math.min(paletteHits.length - 1, paletteActive + 1); markActive(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); paletteActive = Math.max(0, paletteActive - 1); markActive(); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(paletteActive); }
  else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
});
palette.addEventListener('click', (e) => { if (e.target === palette) closePalette(); });
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '');
  if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); openPalette(); }
});

const searchBtn = document.createElement('button');
searchBtn.type = 'button';
searchBtn.className = 'search-btn';
searchBtn.innerHTML = `<span>搜索</span><kbd>${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>`;
searchBtn.addEventListener('click', openPalette);
$('#theme-toggle').before(searchBtn);

// ── Overview key figures ───────────────────────────────────────────────
function renderKeyFigures() {
  const figs = [
    [fmt(NODES.web.loc), 'Web 源码行'],
    [fmt(CHARTS[0].rows.find((r) => r[1] === 'packages/mindos/src')[2]), '产品核心源码行'],
    [String(INVENTORY.summary.coreRoutes), '核心 HTTP 路由'],
    [String(LANES.length), '运行 lane'],
    ['45', 'ACP 注册表 agent'],
    ['38', 'MCP 工具'],
  ];
  const el = document.createElement('div');
  el.className = 'figures';
  el.innerHTML = figs.map(([v, l]) => `<div class="fig"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#view-overview .lede').after(el);
}

// ── Web tab: sticky section nav with scroll-spy ─────────────────────────
function renderWebSubnav() {
  const section = $('#view-web');
  const heads = [...section.querySelectorAll('h2, .grid-2.deep')];
  const sections = heads.map((h, i) => {
    const title = h.tagName === 'H2' ? h.textContent.replace(/：.*/, '') : '事件与 hooks';
    h.id = h.id || `web-sec-${i}`;
    return { id: h.id, title, el: h };
  });
  const nav = document.createElement('nav');
  nav.className = 'subnav';
  nav.setAttribute('aria-label', 'Web 端章节');
  nav.innerHTML = sections.map((s) => `<a href="#web" data-sec="${s.id}">${esc(s.title)}</a>`).join('');
  section.querySelector('.totals').after(nav);
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const target = document.getElementById(a.dataset.sec);
    const top = target.getBoundingClientRect().top + scrollY - headerOffset() - nav.offsetHeight - 10;
    scrollTo({ top, behavior: 'smooth' });
  }));
  const spy = () => {
    if (!section.classList.contains('active')) return;
    const line = headerOffset() + nav.offsetHeight + 24;
    let current = sections[0].id;
    for (const s of sections) if (s.el.getBoundingClientRect().top <= line) current = s.id;
    nav.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.sec === current));
  };
  addEventListener('scroll', spy, { passive: true });
  spy();
}
function headerOffset() { return $('header.top').offsetHeight; }
function syncHeaderHeight() { document.documentElement.style.setProperty('--hdr', `${headerOffset()}px`); }

// ── Drawer: copy a link to what is open ─────────────────────────────────
function addDrawerLinkButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-link';
  btn.textContent = '复制链接';
  btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); btn.textContent = '已复制'; }
    catch { btn.textContent = '复制失败'; }
    setTimeout(() => { btn.textContent = '复制链接'; }, 1400);
  });
  $('#d-close').before(btn);
}

renderKeyFigures();
renderWebSubnav();
addDrawerLinkButton();
syncHeaderHeight();
addEventListener('resize', syncHeaderHeight);
