/*
 * Content of the architecture page. Every number and path was measured from
 * the repository at SNAPSHOT.commit; re-measure (see README.md) rather than
 * editing values by hand. Rendering lives in index.html.
 */
const SNAPSHOT = { commit: '2a31507c', date: '2026-12-03' };

// Line counts come from the generated inventory, so they move with the code.
const coreLayerLoc = (name) => INVENTORY.core.layers.find((l) => l.name === name).loc;
const packageLoc = (name) => INVENTORY.packages.find((p) => p.name === name).loc;

// ── Overview nodes ─────────────────────────────────────────────────────
// `layer` places the node; `links` are outgoing edges [targetId, label].
const NODES = {
  web: {
    layer: 'clients', title: 'Web', sub: 'packages/web · Next.js 16', loc: packageLoc('Web'),
    tags: ['App Router', 'React 19'],
    desc: 'Web 是外壳加一套很大的界面。162 个 API 路由文件里 145 个只有一行 delegateToMindos(...)，请求经 Next 鉴权后交给产品核心同一张路由表；3 个是流式适配（一轮对话、助手运行、事件流），14 个是 Obsidian 插件运行时（只在 Next 宿主上可用，装机版返回 501 并隐藏入口）。契约测试保证不再出现只有 Web 才有的后端路由。完整拆解见「Web 端」页。',
    facts: ['53 个页面，9 个侧栏面板（Activity Bar）', 'components 11.4 万行、lib 8.2 万、app 1.4 万、hooks 0.6 万', 'lib/obsidian-compat 约 2.7 万行：在 MindOS 里运行 Obsidian 社区插件', 'lib/i18n：中英双语，按 locale 拆分 bundle'],
    files: ['app/api/_mindos-adapter.ts', 'app/api/_mindos-services.ts', 'proxy.ts', 'components/chat/ChatContent.tsx'],
    links: [['server', '路由委托'], ['agent', '内置 agent 宿主']],
  },
  desktop: {
    layer: 'clients', title: 'Desktop', sub: 'packages/desktop · Electron', loc: packageLoc('Desktop'),
    tags: ['本地 / 远程', '热更新内核'],
    desc: '桌面壳负责启动和守护 MindOS 运行时，再把 Web UI 装进窗口。两套更新互不重复：electron-updater 更新 Electron 壳本身，core-updater 不重启地热替换 MindOS 内核包。',
    facts: ['process-manager：拉起、监控、回收本地 MindOS 进程', 'core-updater：下载、校验 sha256、热替换内核 tarball', 'connect-window：选择本地模式或连接远程（含 SSH 隧道）', '托盘 + 全局快捷键 Cmd/Ctrl+Shift+M'],
    files: ['src/main.ts', 'src/process-manager.ts', 'src/core-updater.ts', 'src/local-mode.ts', 'src/ssh-tunnel.ts'],
    links: [['web', '加载 Web UI'], ['cli', '启动内核']],
  },
  mobile: {
    layer: 'clients', title: 'Mobile', sub: 'packages/mobile · Expo', loc: packageLoc('Mobile'),
    tags: ['远程连接'],
    desc: '移动端通过 HTTP 连接一台正在运行的 MindOS：浏览笔记、对话、查看 agent 运行。类型只从 @geminilight/mindos/client-types 重导出（types-only 子路径，编译后是空模块），不会把服务端代码带进移动端 bundle。',
    facts: ['连接管理与密钥安全存储', 'agent 运行时间线、任务草稿', '事件类型与消息类型从核心 client-types 派生，编译期校验不漏事件'],
    files: ['lib/api-client.ts', 'lib/connection-store.ts', 'lib/sse-parser.ts', 'app/agent-runs.tsx'],
    links: [['server', 'HTTP API']],
  },
  extension: {
    layer: 'clients', title: '浏览器扩展', sub: 'packages/browser-extension', loc: 2154,
    tags: ['Web Clipper'],
    desc: '网页剪藏：把当前页面的正文提取出来，送进 MindOS 的收集箱（Inbox），之后再整理归档。',
    facts: ['popup + content script + background', '提交到 POST /api/inbox/clip'],
    files: ['src/popup', 'src/content', 'src/background', 'src/manifest.json'],
    links: [['server', '/api/inbox/clip']],
  },
  cli: {
    layer: 'clients', title: 'CLI', sub: 'packages/mindos/bin · mindos', loc: packageLoc('CLI'),
    tags: ['npm 主入口'],
    desc: 'npm 包 @geminilight/mindos 的正式入口。主包只带一个 shim，按当前平台解析 @geminilight/mindos-<platform> 运行时包，再执行完整 CLI：启动服务、同步、诊断、安装 MCP 等。',
    facts: ['bin/mindos-shim.cjs：解析平台 runtime', 'bin/cli.js：命令分组与懒加载', 'Git 同步、doctor、mcp、views 等命令'],
    files: ['bin/mindos-shim.cjs', 'bin/cli.js', 'bin/lib/sync.js', 'bin/commands/'],
    links: [['server', '启动 / 调用']],
  },
  im: {
    layer: 'clients', title: 'IM 渠道', sub: 'packages/web/lib/im', loc: 4264,
    tags: ['9 个平台'],
    desc: '把 agent 接到聊天工具里：飞书收消息、触发 agent、再回复；其它平台主要是出站发送。都直接用各平台官方 SDK，IMAdapter 是很薄的一层抽象。',
    facts: ['飞书（含 lark-cli 通道）、Slack、Discord、Telegram', '钉钉、企业微信、微信、QQ', '飞书入站：官方 WSClient 自动重连 + EventDispatcher'],
    files: ['lib/im/adapters/', 'lib/im/feishu-ws-client.ts', 'lib/im/feishu-dispatcher.ts'],
    links: [['agent', '触发 agent']],
  },

  acpAgents: {
    layer: 'external', title: '外部 agent（我们去跑它）', sub: 'ACP · spawn 子进程', loc: null,
    tags: ['Claude Code', 'Codex', 'Gemini', '40+'],
    desc: 'MindOS 作为宿主，通过 Agent Client Protocol 启动外部 agent 子进程并和它对话。Agent 列表读取 ACP 官方注册表（CDN，缓存 7 天，失败回退内置表），实测 45 个。Codex 的对话已经走官方 codex-acp。',
    facts: ['重开会话优先 session/resume（不回放历史），回退 session/load；支持 session/fork', '进程池：同一会话的下一轮复用同一个 agent 进程；仅在权限模式一致时复用，并换成本轮的审批回调', '所有外部进程经共享 supervisor 派生，统一回收'],
    files: ['packages/mindos/src/protocols/acp/', 'agent/runtime/acp-lane-adapter.ts', 'agent/runtime/agent-descriptor-table.ts'],
    links: [['protocols', 'ACP JSON-RPC']],
  },
  mcpClients: {
    layer: 'external', title: '外部 agent（它来用我们）', sub: 'MCP · stdio / HTTP', loc: null,
    tags: ['27 个 agent', '38 个工具'],
    desc: '反方向：外部 agent 把 MindOS 当 MCP server，直接读写这个知识库。这是"跨 agent 共享上下文"的实现方式——你在 Cursor 里写的结论，Claude Code 下一轮就能读到。',
    facts: ['stdio：agent spawn dist/protocols/mcp-server/index.cjs', 'HTTP：POST /mcp，Bearer Token 认证', 'MindOS 可一键写入这些 agent 的 MCP 配置'],
    files: ['packages/mindos/src/protocols/mcp-server/tools.ts', 'agent/config/registry.ts'],
    links: [['protocols', 'MCP']],
  },

  server: {
    layer: 'core', title: 'server', sub: 'HTTP 路由表 + 处理器', loc: coreLayerLoc('server'),
    tags: ['Hono', '144 条路由'],
    desc: 'HTTP 层是一张路由表加一个 Hono 应用：按领域导出路由定义，createMindosApp 从表构建应用（契约鉴权、body 限额、ETag、SSE、静态回退）。新增路由只需在对应领域文件加一行。',
    facts: ['领域：files / search / knowledge / agent / acp / a2a / im / automations / settings / mcp / skills / views …', '/api/events：服务端事件流，支持 Last-Event-ID 重放', 'automations：定时与事件驱动的 agent 任务；Codex 与 Claude 都走 ACP', 'search：BM25 + 中日韩分词；embedding：向量索引与 RRF 混合检索，Web / Product Server / 自动化共用', 'sync-protocol：同步锁与受保护条目，CLI 与设置页共用'],
    files: ['src/server/routes/*.ts', 'src/server/app.ts', 'src/server/services.ts', 'src/server/agent-turn-service.ts', 'src/server/embedding/hybrid.ts', 'src/server/sync-protocol.ts'],
    links: [['agent', '发起 turn'], ['knowledge', '读写知识'], ['foundation', '']],
  },
  agent: {
    layer: 'core', title: 'agent', sub: '运行 agent 的一切', loc: coreLayerLoc('agent'),
    tags: ['3 条 lane', 'Pi 1.7'],
    desc: '跑 agent 的全部逻辑：请求契约、上下文组装、lane 生命周期、流式事件、运行 ledger、子 agent、权限策略。最大的子模块 runtime（约 1.05 万行）是"同时调度多种外部运行时"的那一层，这是产品特有的，没有现成库能替代。',
    facts: ['runtime 1.05 万：lane-runner、process-supervisor、ACP 适配（Codex 与 Claude 都经官方 adapter）', 'turn 3.4 千：请求契约、SSE、ACP lane 映射、共享的轮次准备', 'ledger 3.3 千：每次运行的可审计记录', 'mindos-pi 2.1 千：嵌入 Pi 的接缝', 'turn/initialization.ts：内置 agent 的初始化上下文（skill、用户偏好、bootstrap），Web 与 Product Server 共用'],
    files: ['src/agent/runtime/lane-runner.ts', 'src/agent/runtime/acp-lane-adapter.ts', 'src/agent/turn/acp-lane.ts', 'src/agent/stream/stream-consumer.ts'],
    links: [['knowledge', '知识库工具'], ['foundation', '']],
  },
  knowledge: {
    layer: 'core', title: 'knowledge', sub: '笔记、视图、回响、学习回路', loc: coreLayerLoc('knowledge'),
    tags: ['knowledge-ops'],
    desc: '知识库本身的领域逻辑：写入内核、受保护路径、Git 历史、审计类型，以及视图、回响（Echo）、学习回路等上层知识功能。文件读写、链接索引、回收站这些宿主能力放在 server 层，由各宿主共用。',
    facts: ['views 5 千：人脉 / 任务等生成式视图', 'coevolution、inquiries、longitudinal：回响与长期复盘', 'protected-paths：TODO.md 与内置 Assistant 不可删改，HTTP 与 agent 工具共用一条规则', 'knowledge-ops：所有写入的统一内核', 'recall：回答前的自动知识召回（检索 → 按标题切块重排 → 反馈加权 → token 预算 → 检索回执），所有宿主共用'],
    files: ['src/knowledge/knowledge-ops/', 'src/knowledge/recall/active-recall.ts', 'src/knowledge/views/', 'src/knowledge/protected-paths.ts'],
    links: [['foundation', ''], ['vault', '读写文件']],
  },
  protocols: {
    layer: 'core', title: 'protocols', sub: 'ACP · MCP 运行时', loc: coreLayerLoc('protocols'),
    tags: ['低层 domain'],
    desc: '外部协议的传输与 SDK 适配：ACP 客户端（spawn agent、会话、权限请求、终端）和 MCP server。协议的业务规则归产品核心，protocols 只做协议这一层，避免复制产品逻辑。',
    facts: ['acp 5.8 千：会话（new / resume / load / fork）、进程池、子进程、权限回调、diff 与用量解析', 'mcp-server 1.6 千：38 个工具，stdio + HTTP 传输', '发布为独立 bundle：dist/protocols/*'],
    files: ['src/protocols/acp/session.ts', 'src/protocols/acp/session-pool.ts', 'src/protocols/acp/subprocess.ts', 'src/protocols/mcp-server/tools.ts'],
    links: [['agent', '驱动 turn'], ['foundation', '']],
  },
  foundation: {
    layer: 'core', title: 'foundation', sub: '跨层原语', loc: coreLayerLoc('foundation'),
    tags: ['无内部依赖'],
    desc: '最底层，不依赖任何其他内部模块：错误、权限、安全与脱敏、插件安装原语、SQLite 存储与跨进程租约、mind-root 解析、内嵌 Pi 的目录隔离。没人用的 v1 骨架（DI 容器、配置系统、日志）已于 2026-12 删除。',
    facts: ['storage：node:sqlite（WAL）+ 跨进程 lease', 'security：路径安全、redaction（客户端可用的子路径）', 'pi-agent-dir：内嵌 Pi 状态放在 ~/.mindos/pi', 'native-import：躲开 bundler 的原生动态 import'],
    files: ['src/foundation/storage/sqlite.ts', 'src/foundation/security/', 'src/foundation/pi-agent-dir/index.ts'],
    links: [['sqlite', '派生状态'], ['home', '配置与扩展']],
  },

  vault: {
    layer: 'storage', title: '知识库 my-mind/', sub: 'Markdown + CSV + JSON', loc: null,
    tags: ['Git 版本控制', '真值'],
    desc: '你的笔记本身：纯文本文件，人和 agent 都直接读写。这是唯一的真值来源，可以用任何编辑器打开，也可以用 Git 同步到你自己的远端。',
    facts: ['兼容 Obsidian 数据：wiki 链接、callout、笔记嵌入', '原子写入：临时文件 + rename，防止写入中断丢数据', 'Git 同步：本地守护进程定时提交与推送'],
    files: [],
    links: [],
  },
  sqlite: {
    layer: 'storage', title: '派生状态', sub: '.mindos/db/*.sqlite', loc: null,
    tags: ['不进 Git'],
    desc: '可以重建的索引与记录：内容变更日志、agent 运行 ledger、capsule 索引。用 SQLite 是为了按索引查询和多进程并发安全；它们不进 Git 同步，删掉也能从知识库重建或自然累积。',
    facts: ['变更日志：谁、何时、改了哪个文件', 'run ledger：每次 agent 运行的事件流', '跨进程：Web 与 CLI 守护进程共用'],
    files: [],
    links: [],
  },
  home: {
    layer: 'storage', title: '~/.mindos', sub: '用户级配置', loc: null,
    tags: ['MindOS 自有'],
    desc: 'MindOS 自己的用户目录：AI provider、MCP 配置、web 搜索配置、用户扩展、内嵌 Pi 的状态。MindOS 不读写你自己安装的其他工具的目录（比如 ~/.pi）。',
    facts: ['config.json：provider、模型、端口、语义检索设置', 'embedding-index.json：语义检索的向量缓存（可重建，记录生成它的模型）', 'extensions/：用户自装的 Pi 扩展；pi/：内嵌 Pi 的 agentDir'],
    files: [],
    links: [],
  },
};

const LAYERS = [
  { id: 'clients', name: '入口', note: '客户端外壳：都不含核心业务', cols: 6, ids: ['web', 'desktop', 'mobile', 'extension', 'cli', 'im'] },
  { id: 'external', name: '外部 agent', note: '两个方向：我们跑它 · 它用我们', cols: 2, ids: ['acpAgents', 'mcpClients'] },
  { id: 'core', name: '产品核心', note: '', cols: 5, ids: ['server', 'agent', 'knowledge', 'protocols', 'foundation'], framed: true },
  { id: 'storage', name: '存储', note: '数据都在你本机', cols: 3, ids: ['vault', 'sqlite', 'home'] },
];

// ── Web tab ────────────────────────────────────────────────────────────
// Tiers read top to bottom in request direction: what you see → what holds
// state → how a request leaves the browser → where Web hands off to the core.
const WEB_TOTALS = [
  ['components', 'components', 113865],
  ['lib', 'lib', 81937],
  ['app', 'app（页面 + API）', 14014],
  ['hooks', 'hooks', 6388],
];

const WEB_TIERS = [
  { name: '外壳与页面', note: '你看到的骨架', ids: ['w-shell', 'w-pages'] },
  { name: '功能区', note: 'components/*，按领域拆', ids: ['w-chat', 'w-agents', 'w-echo', 'w-studio', 'w-settings', 'w-renderers', 'w-files', 'w-misc'] },
  { name: '客户端状态', note: '组件之外的 store 与实时同步', ids: ['w-sessions', 'w-events', 'w-hooks'] },
  { name: 'API 层', note: 'app/api：162 个路由文件', ids: ['w-proxy', 'w-delegated', 'w-owned'] },
  { name: '宿主接缝', note: 'Web 把宿主能力注入核心', ids: ['w-adapter', 'w-turn', 'w-acp'] },
  { name: 'Web 独有的大块 lib', note: '还没下沉、或本就属于 Web 的逻辑', ids: ['w-obsidian', 'w-i18n', 'w-libcore', 'w-im'] },
];

const WEB_NODES = {
  'w-shell': {
    dirs: ['components/panels'],
    title: '外壳 ShellLayout', sub: 'components/ShellLayout · ActivityBar · panels/', loc: null,
    desc: '左侧 48px 纯图标 Activity Bar + 可切换的面板 + 内容区，取代早期的多弹窗方案。面板与路由联动：点到某个面板对应的页面时，侧栏会自动高亮。',
    facts: ['panels/ 约 4.7 千行；ShellLayout、ActivityBar 在 components 根目录', '9 个面板：home / files / capture / search / echo / agents / studio / discover / workflows', '其中 6 个和路由绑定（files、capture、echo、agents、studio、discover）', '右侧 Ask 面板可与任意页面并排'],
    files: ['components/ShellLayout.tsx', 'components/ActivityBar.tsx', 'lib/navigation-panel.ts', 'components/panels/'],
  },
  'w-pages': {
    title: '页面 app/**/page.tsx', sub: '53 个页面（7 个是 dev 演示）', loc: null,
    desc: 'Next App Router 的页面基本只做取数和布局，交互都在 components 里。dev/ 下是组件演示页（权限阶梯、ACP diff、提问卡片等），方便单独调界面。',
    facts: ['知识库：view/[...path]、wiki、changes、trash、todo、inbox', '对话：chat/[sessionId]', 'agents、studio（项目 / 页面 / 视图 / 自动化）、echo（回响 7 页）', 'explore（技能 / MCP / 能力）、capture、settings、setup、login、study'],
    files: ['app/view/[...path]/page.tsx', 'app/chat/[sessionId]/page.tsx', 'app/studio/', 'app/echo/'],
  },
  'w-chat': {
    dirs: ['components/ask', 'components/chat'],
    title: '对话 Ask / Chat', sub: 'components/ask · components/chat', loc: 12478,
    desc: '输入框、消息列表、工具调用卡片、审批卡片、运行时切换都在这里。ChatContent 是唯一的对话容器，首页、右侧面板、/chat 路由共用它。',
    facts: ['权限阶梯与 + 菜单里的目标，在输入框解析成 permissionMode / agentMode', 'RuntimeIconSwitcher：在内置 Pi、Codex、Claude Code、ACP agent 之间切换', 'ToolCallBlock：工具调用 + 行级 diff + 审批按钮', 'SessionHistoryPanel：浏览各 agent 的原生历史并接着聊'],
    files: ['components/chat/ChatContent.tsx', 'components/ask/MessageList.tsx', 'components/ask/ToolCallBlock.tsx', 'components/ask/RuntimeIconSwitcher.tsx'],
  },
  'w-agents': {
    dirs: ['components/agents'],
    title: 'Agents', sub: 'components/agents', loc: 13733,
    desc: '外部 agent 的管理面：检测本机装了哪些、健康与登录状态、把 MindOS 写进它们的 MCP 配置、复制 Skill、看每个 runtime 的能力与就绪情况。',
    facts: ['数据来自 /api/agent-runtimes 及其 6 个 projections 路由', '探测结果走核心的进程级缓存，多个面板只启动一次子进程', 'ACP 注册表 45 个 agent，MCP agent 27 个'],
    files: ['components/agents/', 'components/panels/AgentsPanel.tsx', 'hooks/useRuntimeCatalog.ts', 'hooks/useRuntimeReadiness.ts'],
  },
  'w-echo': {
    dirs: ['components/echo'],
    title: '回响 Echo', sub: 'components/echo', loc: 18099,
    desc: 'Web 里最大的功能区：把你和 agent 的历史沉淀成可复盘的东西——经验卡片、约定、追问、长期复盘、研究邀请。内向内容面，标题只出现在 h1，区内用横向 pill 切换。',
    facts: ['18 个 /api/echo/* 路由目前由 Web 自己持有', '会读取各 agent 的原生历史（含 MindOS 没见过的会话）找出约定', '研究功能：邀请、审阅、导出'],
    files: ['components/echo/', 'app/api/echo/', 'lib/echo-agreement-detection.ts', 'lib/server/echo-history-sessions.ts'],
  },
  'w-studio': {
    dirs: ['components/studio'],
    title: 'Studio', sub: 'components/studio', loc: 14946,
    desc: '把知识库做成东西的工作台：项目、生成式页面、视图（人脉 / 任务等）、自动化任务与上下文管理。视图的数据与规格由核心的 knowledge/views 持有，Studio 只是编辑与预览界面。',
    facts: ['projects / pages / views / automation / context / apps', '视图草稿可预览后再落盘', '自动化任务的执行在核心 server/automations'],
    files: ['components/studio/', 'app/studio/', 'lib/views/'],
  },
  'w-settings': {
    dirs: ['components/settings', 'components/setup'],
    title: '设置与引导', sub: 'components/settings · setup', loc: 18522,
    desc: '所有可配置项的界面：AI provider 与模型、权限默认值、MCP、同步、IM 渠道、插件、更新。setup 是首次启动的引导流程。',
    facts: ['设置写入 ~/.mindos/config.json，经核心 settings 路由', 'settings.changed 事件让其它打开的窗口同步刷新', '首次运行引导：选择知识库目录、provider、MCP 接入'],
    files: ['components/settings/', 'components/setup/', 'app/settings/page.tsx'],
  },
  'w-renderers': {
    dirs: ['components/renderers'],
    title: '文件渲染器', sub: 'components/renderers', loc: 6146,
    desc: '同一个文件可以按内容换一种看法：CSV 看板、图谱、PDF、时间线、工作流等。渲染器按文件类型与 frontmatter 选择，没有命中时回落到普通 Markdown。',
    facts: ['17 类渲染器', 'Markdown 渲染兼容 Obsidian：wiki 链接、callout、笔记嵌入', 'Canvas 渲染器读取 .canvas 文件'],
    files: ['components/renderers/', 'components/markdown/', 'lib/renderers/'],
  },
  'w-files': {
    dirs: ['components/file-tree', 'components/inbox', 'components/changes', 'components/explore'],
    title: '文件与收集箱', sub: 'file-tree · inbox · changes · explore', loc: 4042,
    desc: '知识库本体的日常操作：文件树、收集箱（剪藏和导入先进这里）、变更审阅（agent 改了什么，逐行看）、探索（技能、MCP、能力）。',
    facts: ['文件树靠 tree.changed 事件刷新，不轮询', '/changes 与对话里的 diff 用同一套行级算法', 'AI Organize：把收集箱的东西归档到空间'],
    files: ['components/file-tree/', 'components/inbox/', 'components/changes/', 'components/explore/'],
  },
  'w-misc': {
    dirs: ['components/shared', 'components/ui'],
    title: '其余组件', sub: 'shared · ui · home · plugins · walkthrough …', loc: 21166,
    desc: '共享组件、基础 UI、首页、新手引导、帮助，以及 components 根目录下 53 个文件（编辑器、搜索框、标签栏等）。基础 UI 走设计系统：色值只用 CSS 变量，焦点环一律 focus-visible。',
    facts: ['components 根目录 53 个文件，约 1.6 万行', 'ui/：按钮、tooltip 等基础件', 'walkthrough：首次使用的分步引导'],
    files: ['components/ui/', 'components/shared/', 'components/TitlebarTabStrip.tsx'],
  },
  'w-sessions': {
    title: '会话与运行 store', sub: 'lib/agent-session-store · agent-run-store', loc: null,
    desc: '对话状态放在 React 之外，所以后台运行和去抖持久化在组件卸载后仍然继续（比如你切走右侧 Ask 面板，那一轮还在跑）。两个 store 依赖单向：session store 引用 run store，反过来不行。',
    facts: ['session store：会话列表、标题、置顶、runtime 绑定（codex-thread / acp-session …）', 'run store：消息、运行中的轮次、未读标记、持久化通道', '会话元数据经 /api/agent/sessions 落到服务端'],
    files: ['lib/agent-session-store.ts', 'lib/agent-run-store.ts', 'hooks/useAgentChat.ts', 'hooks/useAskSession.ts'],
  },
  'w-events': {
    title: '实时同步', sub: 'lib/server-events · /api/events', loc: null,
    desc: '一条 SSE 长连接代替各处的定时轮询。断线按 1s 到 30s 退避重连，带 Last-Event-ID 补发漏掉的事件；连不上时才降级为慢速轮询。',
    facts: ['13 种事件：tree / views / skills / mcp / sync / runtime / settings / control-plane 变化，agent-run.event，待处理动作，ACP 会话变化，heartbeat，ready', '文件树、侧栏、Agents 面板都订阅它', '跨进程的变更（CLI、MCP 写入）由 ledger tail bridge 补发'],
    files: ['lib/server-events.ts', 'hooks/useTreeVersionSync.ts', 'app/api/events/route.ts'],
  },
  'w-hooks': {
    dirs: ['hooks', 'lib/stores'],
    title: 'hooks 与小 store', sub: 'hooks/ · lib/stores/', loc: 7531,
    desc: '40 个 hooks 把取数、上传、提及、斜杠命令、面板拖拽等交互封装起来；lib/stores 是语言、MCP 状态、内核更新进度等少量全局状态。',
    facts: ['useAgentChat：一轮对话的发送、流式解析、重连', 'useRuntimeCatalog / useRuntimeReadiness：agent 运行时目录与就绪度', 'usePendingAgentActions：待审批与待回答的问题'],
    files: ['hooks/useAgentChat.ts', 'hooks/usePendingAgentActions.ts', 'lib/stores/locale-store.ts'],
  },
  'w-proxy': {
    title: '鉴权 proxy.ts', sub: 'Next middleware', loc: null,
    desc: '所有请求先过这里：校验 Web 密码或 Bearer Token，并给跨域请求补 CORS 头。公开路由不是手写白名单，而是从核心路由表里读 auth: public 的条目，再加上登录用的 /api/auth——所以哪条路由公开只在核心声明一次。',
    facts: ['PUBLIC_API_ROUTES 由 MINDOS_SERVER_ROUTES 过滤得到', 'HEAD 按 GET 处理，方便健康探测', 'createMindosApp 按同一份契约再校验一次'],
    files: ['proxy.ts', 'packages/mindos/src/server/contract.ts'],
  },
  'w-delegated': {
    title: '委托路由 ×107', sub: 'delegateToMindos(...)', loc: null,
    desc: '这些路由文件只有一行：把方法和路径交给核心路由表。核心那边是 144 条路由的唯一实现，Next 宿主与独立的 Product Server 共用，所以 Web 和 CLI 启动的服务行为一致。',
    facts: ['最多的是 agent-runtimes（19）、mcp（11）、im（10）、agent（8）', 'route-ownership.ts 记录每条路由归谁、风险级别', '新增业务路由应加在核心，不在 Web 写逻辑'],
    files: ['app/api/_mindos-adapter.ts', 'packages/mindos/src/server/route-ownership.ts', 'packages/mindos/src/server/routes/'],
  },
  'w-owned': {
    title: 'Web 自有路由 ×55', sub: '尚未下沉或必须在 Web', loc: null,
    desc: '这些路由由 Next 自己实现。一部分是必须在 Web 的（要保持 SSE 长连接、或依赖 Web 宿主的运行时），一部分只是还没下沉到核心。',
    facts: ['echo 18 · obsidian-plugins 10 · study 6：功能还在 Web 里', 'agent 3：对话轮次（SSE）、审批与提问的 CLI 回调入口', 'agent-runs 2：取消与重连；events 1：服务端事件流', 'im 2：飞书 webhook 与长连接事件'],
    files: ['app/api/agent/sessions/[sessionId]/turns/route.ts', 'app/api/events/route.ts', 'app/api/echo/', 'app/api/obsidian-plugins/'],
  },
  'w-adapter': {
    title: '核心适配 _mindos-*', sub: 'app/api/_mindos-adapter · _mindos-services', loc: 202,
    desc: 'Web 只创建一次核心的 Hono 应用，并把宿主能力注入它的可选插槽：读文件、搜索、设置、渠道、agent 流等。核心返回的结果再转成 Next Response（流和二进制原样透传）。',
    facts: ['createWebMindosServices：注入 collectAllFiles、search、readSettings、channels …', 'toNextResponse：JSON / 流 / 二进制 / 204', '搜索预热：同时预热 Web 与核心两个索引'],
    files: ['app/api/_mindos-adapter.ts', 'app/api/_mindos-services.ts'],
  },
  'w-turn': {
    dirs: ['app/api/agent/_lib', 'lib/agent'],
    title: '对话轮次宿主', sub: 'app/api/agent/_lib · lib/agent', loc: 6618,
    desc: '一轮对话在 Web 里的落地：解析请求、组装上下文、选 lane，再交给核心的 runRuntimeLaneTurn。各 lane 的入口文件都很薄，生命周期都在核心。',
    facts: ['turn-runtime-lane：按所选 runtime 懒加载 native / acp / mindos-pi 三种入口', 'acp-lane-deps：ACP 会话服务，ACP lane 和 Codex 共用', 'composer-permission：权限阶梯到线上 permissionMode 的唯一映射'],
    files: ['app/api/agent/_lib/turn-runner.ts', 'app/api/agent/_lib/turn-runtime-lane.ts', 'app/api/agent/_lib/acp-lane-deps.ts', 'lib/agent/mindos-pi-runtime-host.ts'],
  },
  'w-acp': {
    dirs: ['lib/acp'],
    title: 'ACP 会话包装', sub: 'lib/acp', loc: 569,
    desc: '在核心的 ACP 会话函数外面加一层 Web 宿主信息：用户对某个 agent 的覆盖配置（命令、环境变量）、运行时环境变量、以及把 MindOS 的 MCP server 继承给外部 agent。',
    facts: ['withAcpOverrides：合并 settings.acpAgents 与 agentRuntimeEnv', 'inheritMcpServers：外部 agent 默认带上 MindOS 的 MCP', '本地检测：哪些 agent 装在本机'],
    files: ['lib/acp/session.ts', 'lib/acp/detect-local.ts'],
  },
  'w-obsidian': {
    dirs: ['lib/obsidian-compat'],
    title: 'Obsidian 兼容层', sub: 'lib/obsidian-compat', loc: 27225,
    desc: 'Web 里最大的一块逻辑：在 MindOS 里加载并运行 Obsidian 社区插件（模拟 Obsidian 的 App / Vault / Workspace API）。插件市场已下线，保留从 vault 导入、已安装插件与能力闸门。',
    facts: ['10 个 /api/obsidian-plugins/* 路由', 'Top200 矩阵：20 个头部插件里 9 个能加载', '是否继续缩减等真实使用信号'],
    files: ['lib/obsidian-compat/', 'app/api/obsidian-plugins/'],
  },
  'w-i18n': {
    dirs: ['lib/i18n'],
    title: '多语言 i18n', sub: 'lib/i18n', loc: 8823,
    desc: '中英双语文案。按 locale 拆成独立 bundle，切换语言时只加载用到的那一份；中文首屏走单独的 LocaleStoreInitZh。',
    facts: ['README 与界面文案保持双语一致', '新增文案需同时补中英两份'],
    files: ['lib/i18n/', 'lib/stores/locale-store.ts'],
  },
  'w-libcore': {
    dirs: ['lib/core'],
    title: 'Web 侧文件内核', sub: 'lib/core', loc: 2723,
    desc: 'Web 侧的文件外观层：把核心能力接上 Web 的文件树缓存与 PDF 抽取。反向链接、回收站、行级编辑、混合检索的实现都已收进核心，这里只剩注入与 Web 专属部分。',
    facts: ['security：assertWithinRoot / resolveSafe（转发核心）', 'hybrid-search：给核心混合检索注入 Web 的 BM25、文件树与设置', 'fs-ops、lines：读写与 O(1) 追加；web-clip、export'],
    files: ['lib/core/index.ts', 'lib/core/fs-ops.ts', 'lib/core/hybrid-search.ts', 'lib/fs.ts'],
  },
  'w-im': {
    dirs: ['lib/im', 'lib/a2a'],
    title: 'IM 与 A2A', sub: 'lib/im · lib/a2a', loc: 6046,
    desc: 'IM 渠道（9 个平台的官方 SDK 薄封装）和 A2A（agent 之间互相委托）的 Web 端实现。飞书入站经 webhook 或长连接，触发与网页对话同一套 lane。',
    facts: ['lib/im 4.3 千行，lib/a2a 1.8 千行', '飞书：官方 WSClient + EventDispatcher', 'A2A：agent card、委托历史'],
    files: ['lib/im/', 'lib/a2a/', 'app/api/im/'],
  },
};

// ── Core layering ──────────────────────────────────────────────────────
/** Prose for each core layer; sizes and submodules come from INVENTORY.core. Order is top → bottom. */
const STRATA = [
  { name: 'server', note: 'HTTP 与服务装配', allow: '可依赖全部下层' },
  { name: 'agent', note: '运行 agent', allow: '可依赖 foundation、knowledge；protocols 只经 agent/runtime/acp-types.ts 这一扇门' },
  { name: 'protocols', note: '低层 domain：传输与 SDK 适配', allow: '可依赖 foundation、agent；包内只有 server 与 acp-types 能反向引用它' },
  { name: 'knowledge', note: '知识领域', allow: '可依赖 foundation、retrieval' },
  { name: 'retrieval', note: '低层 domain：检索契约', allow: '只依赖 foundation' },
  { name: 'foundation', note: '跨层原语', allow: '不依赖任何内部模块' },
];
/** What each layer may import (packages/mindos/src/layering.test.ts ALLOWED_IMPORTS). */
const LAYER_ALLOWED = {
  foundation: [], retrieval: ['foundation'], knowledge: ['foundation', 'retrieval'],
  agent: ['foundation', 'knowledge', 'protocols'], protocols: ['foundation', 'agent'],
  server: ['foundation', 'retrieval', 'knowledge', 'agent', 'protocols'],
};

/** What a core submodule does; clicking its chip opens this in the drawer. */
const SUB_DETAILS = {
  'server/handlers': ['每个领域的请求处理器，路由表只声明、处理器只实现', 'agent-runtimes.ts：运行时探测与健康检查；agent-runtimes-codex.ts：Codex 线程 / 模型路由——列表与读取直接读 ~/.codex 的 rollout 文件，fork 与模型列表走 codex-acp，归档是 MindOS 本地标记'],
  'server/automations': ['定时与事件驱动的 agent 任务：调度、重试、审批', 'Codex 与 Claude 任务都走官方 ACP adapter，审批经 ACP 进入自动化审批队列；KB 检索与 Product Server 共用混合检索'],
  'server/embedding': ['语义检索：向量索引（内容哈希去重、按模型签名持久化）+ BM25 的 RRF 融合', 'Web、Product Server、自动化共用 createHybridSearch；关闭、构建中或出错时一律回落纯关键词', '本地模式按需安装 @huggingface/transformers，从不打进包里'],
  'server/events': ['进程内事件总线 + /api/events SSE', 'Last-Event-ID 重放；跨进程变更由 ledger tail bridge 补发'],
  'agent/runtime': ['同时调度多种外部运行时的那一层', 'lane-runner：三条 lane 共用的生命周期；process-supervisor：子进程派生、树杀、关停钩子', 'acp-lane-adapter：ACP lane，以及 Codex（codex-acp）与 Claude（claude-agent-acp）共用的 runNativeTurnViaAcp', 'skill-markers：Codex 的 $skill 与 Claude 的 /skill 写法；runtime-modes 是权限映射的唯一一张表'],
  'agent/ledger': ['每次 agent 运行的可审计记录：开始、事件、结束、失败原因', '落在 .mindos/db 的 SQLite，Web 与 CLI 守护进程共用'],
  'agent/turn': ['一轮对话的请求契约、上下文组装、SSE 事件类型', 'acp-lane.ts：把 ACP 的 session/update 映射成 SSE；lane 边界是独立的窄类型'],
  'agent/config': ['27 个 MCP agent 的配置路径与格式（DEFAULT_MCP_AGENTS）', 'Web、CLI 从同一份表派生'],
  'agent/tool': ['知识库工具（23 个）与能力注册表', '子 agent 列表只读 MindOS 自己的 ~/.mindos/pi，不读用户的 ~/.pi'],
  'agent/mindos-pi': ['嵌入 Pi 1.7 的接缝：session、扩展加载、提示词', 'PI_CODING_AGENT_DIR 指向 ~/.mindos/pi，派生子进程时还原'],
  'agent/bridges': ['审批与提问的桥：把运行时的请求变成界面上的卡片，再把回答送回去'],
  'agent/capsules': ['每次运行的可复现快照：请求、上下文、绑定', '用于重试与恢复计划'],
  'agent/stream': ['把 SSE 事件聚合成消息：同一计划整体替换，同一文件 diff 以最新为准'],
  'protocols/acp': ['session.ts：new / resume（优先）/ load / fork；session-pool.ts：进程池', 'subprocess.ts：spawn agent、权限回调；权限模式在进程启动时固定，所以池化会话只在模式一致时复用', 'registry.ts：ACP 官方注册表，CDN + 7 天缓存'],
  'protocols/mcp-server': ['38 个 mindos_* 工具，stdio + HTTP 两种传输', '发布为 dist/protocols/mcp-server/index.cjs'],
  'knowledge/views': ['人脉 / 任务等生成式视图：adapter、registry v2、ViewSpec、恢复回执', 'CLI、MCP、Web 共用 /api/views/v2'],
  'server/(根文件)': ['server 层的装配与宿主能力：services.ts 把路由表需要的服务装起来，agent-turn-service.ts 是 Product Server 的一轮对话', 'tree-cache / link-index：文件树与反向链接缓存，Product Server 与 Web 共用', 'mind-root-edits / trash：带保护的改名、删除与回收站', 'provider-settings / pi-catalog：AI provider 设置、退役模型迁移、Pi 模型目录', 'response.ts：错误码到 HTTP 状态的唯一映射'],
  'server/routes': ['按领域声明的路由表，一个领域一个文件', '只声明路径、方法、鉴权与处理器，不写业务逻辑；Web 的 107 个委托路由与 Product Server 用的是同一张表'],
  'server/search': ['内存 BM25 索引 + 中日韩分词', 'Product Server 与 Web 共用；混合检索在它之上叠加向量结果'],
  'server/projections': ['待处理动作、agent 运行时间线的纯函数投影', '不引 node 模块，Web 前端可以直接 import；pending-actions-source 是服务端组装部分'],
  'server/connections': ['外部连接（飞书 lark-cli 等）的配置存储与探测'],
  'agent/(根文件)': ['global-state：进程级状态注册表，Next 多个 bundle 副本共享同一份', 'mode：计划 / 目标等运行模式；result-reducer：把一轮的事件归并成结果'],
  'agent/permission': ['runtime-modes.ts：四档权限到各运行时词汇的唯一映射表', 'Codex、Claude 的 ACP adapter 与 agent 策略都只读这一张表'],
  'agent/prompt': ['提示词组装：系统提示词、上下文提示词（时间、文件、召回、初始化块、会话上下文）、助手 persona', '两个宿主的一轮对话都经 buildMindosContextPrompt'],
  'agent/subagent': ['子 agent：接入上游 pi-subagents 扩展，并把子运行写进 ledger', 'pi-subagents-compat：旧输入格式的兼容边界'],
  'agent/automations': ['自动化状态的存储（租约保护的原子写入）与失败审计端口', '调度与执行在 server/automations'],
  'knowledge/recall': ['回答前的自动知识召回：检索候选文件 → 按 Markdown 标题切块重排 → 上下文反馈加权 → token 预算贪心填充 → 写检索回执', 'turn-recall：一轮对话的召回（开关、当前 / 附加 / 任务排除、附加方法回执）', '宿主只注入 search / readFile / token 估算；Web 与 Product Server 共用，回执 id 进 run capsule'],
  'knowledge/context-assets': ['上下文资产注册表：哪些笔记是被批准的方法、当前版本与内容哈希', 'echo-promotion：把回响卡片提升为方法'],
  'knowledge/context-feedback': ['对召回结果的反馈（有用 / 过时）与有界的排序加权', '只接受回执里真正被选中的资产，至少 3 个信号才影响排序'],
  'knowledge/coevolution': ['与 agent 共同演化的任务标准：当前采用的方法、调整与排除', '一轮对话开始前由 resolveCoevolutionTurnContext 读取'],
  'knowledge/preferences': ['.mindos/user-preferences.md 的唯一写入口', 'agent-context：给 Claude Code / Codex 的 SessionStart hook 输出用户批准的规则'],
  'knowledge/git': ['知识库的 Git 历史读取', 'rev 参数防注入：以 - 开头的 rev 会被 git 当成选项'],
  'knowledge/(根文件)': ['private-records：私有学习记录，放在知识库外的 ~/.mindos/private-learning；只有写入才建目录', 'agent-run-data：knowledge 读取 agent 运行数据的端口（由上层安装实现）', 'protected-paths：不可删改的路径规则'],
  'retrieval/(根文件)': ['检索契约：SearchEngine / VectorDatabase 抽象、chunker', 'receipt.ts：检索回执的读写，只存所选片段的指纹，不存正文'],
  'foundation/storage': ['SQLite 派生状态存储：每个领域一个库文件、WAL、迁移、事务', 'leases：基于 SQLite 的跨进程租约', 'sqlite-driver：按运行时选择驱动（Node 或 Bun）'],
  'foundation/security': ['路径安全：resolveSafe / resolveExistingSafe 挡住越界与符号链接逃逸，越界一律 403', 'redaction：运行摘要与事件里的密钥脱敏', 'uninstall-safety：删除前读取最新文件系统状态'],
  'foundation/shared': ['纯函数的解析器：wiki 链接、JSON Canvas、Obsidian 方言', '不引 fs，服务端与浏览器都能用'],
  'foundation/plugins': ['插件式安装的公共原语：分阶段目录交换（校验 → 备份 → 改名 → 回滚）、确认回执、安全 id'],
  'foundation/errors': ['AppError 与错误码；HTTP 状态由错误码决定，不靠匹配错误文案'],
  'foundation/mind-root': ['知识库根目录解析：~/.mindos/config.json → MIND_ROOT 环境变量 → ~/MindOS/mind'],
  'foundation/pi-agent-dir': ['内嵌 Pi 的状态目录 ~/.mindos/pi，与用户自己的 ~/.pi 隔离'],
};

// ── Lanes ──────────────────────────────────────────────────────────────
const LANES = [
  { name: 'mindos-pi', primary: false, how: '进程内 · Pi 1.7 session', cover: '内置 agent，可直接调用知识库工具', state: '稳定' },
  { name: 'acp', primary: true, how: 'spawn 子进程 + JSON-RPC', cover: '40+ 个外部 agent：Gemini、Qwen、Kimi、OpenCode …', state: '主方向：diff、用量、计划、图片、resume / fork、进程池' },
  { name: 'native', primary: false, how: 'runNativeTurnViaAcp → codex-acp / claude-agent-acp', cover: 'Codex 与 Claude Code', state: '产品面仍叫 Codex / Claude Code，引擎都是官方 ACP adapter；会话 id 可续聊' },
];

// ── One turn, two hosts ────────────────────────────────────────────────
// The same chat turn as the Web host runs it (packages/web/app/api/agent/_lib)
// and as the Product Server runs it (packages/mindos/src/server/agent-turn-service.ts),
// the default runtime for npm and Desktop installs. status: shared = one core
// function · partial = same function, different inputs · web = Web only ·
// split = each host has its own.
const HOST_TURN = [
  ['解析请求', 'turn-request.ts → normalizeMindosAgentSessionTurnBody', 'parseMindosAgentTurnRequest', 'shared', '都在 core agent/turn/request.ts：字段白名单、未知字段拒绝、effort 提示'],
  ['模式与权限', 'resolveMindosTurnMode', 'resolveMindosTurnMode', 'shared', '/plan、/goal 前缀切换模式，计划一律只读'],
  ['选运行时、查健康', 'resolveAvailableNativeRuntime（Web 探测器）', 'resolveAvailableNativeRuntime（services.agentRuntimes）', 'shared', 'core handlers/turn-runtime-check.ts；未安装或未登录直接 409（#486）'],
  ['工作目录与 Space', 'resolveSessionContext（Web home 规则）', 'resolveSessionContext（services.homeDir）', 'shared', 'core server/session-context.ts：越界、相对路径、已锁定的工作目录一律 409；缺失的 Space 只提示不进本轮（#488）'],
  ['上传与附件上限', 'findOversizedUploadedFiles', 'findOversizedUploadedFiles', 'shared', '超限 413 AI_ATTACHMENT_TOO_LARGE；请求体上限 25 MB（#483）'],
  ['当前与附加文件', 'loadMindosAgentFileContext（PDF 感知读取、逐文件大小校验）', 'loadMindosAgentFileContext（纯文本，截到 10 万字符）', 'partial', '同一个 core 函数，读取方式与上限不同'],
  ['上下文省略', 'shouldInjectFileContext · shouldInjectSessionContext', 'shouldInjectFileContext · shouldInjectSessionContext', 'shared', '附件与会话上下文没变就只给引用，省 token；签名记进 run（#488）'],
  ['任务协作标准', 'resolveCoevolutionTurnContext', 'resolveCoevolutionTurnContext', 'shared', '当前采用的方法，以及要从召回里排除的旧方法'],
  ['自动知识召回', 'recallMindosTurnKnowledgeWithReceipt（Web 混合检索）', 'recallMindosTurnKnowledgeWithReceipt（services 混合检索）', 'shared', 'core knowledge/recall（#474）'],
  ['内置 agent 初始化', 'buildMindosAgentInitialization', 'buildMindosAgentInitialization', 'shared', 'mindos skill、用户偏好、bootstrap 文件（#473）'],
  ['组装提示词', 'buildMindosContextPrompt · composeMindosTurnPrompt', 'buildMindosContextPrompt · composeMindosTurnPrompt', 'shared', '时间、文件、召回、初始化块、模式契约'],
  ['助手 persona', 'resolveMindosAssistant → activeAssistant', 'resolveMindosAssistant → activeAssistant', 'shared', 'assistantId 的意思统一为“由这个助手来跑”：普通对话与助手运行同一套查找（本地助手文件或内置助手），带上它的说明与登记权限；找不到返回 400'],
  ['跑 lane', 'turn-lane-*.ts → runRuntimeLaneTurn', 'executeAgentTurn → runRuntimeLaneTurn', 'shared', 'ledger、capsule、取消与超时分类都在同一个 lane-runner'],
  ['Pi 会话存储', 'resolveMindosPiSessionDir', 'resolveMindosPiSessionDir', 'shared', '~/.mindos/sessions/<会话 id>，旧的 pi-sessions 目录自动迁移（#483）'],
  ['断连宽限', 'MINDOS_CLIENT_PRESENCE_PORT', 'MINDOS_CLIENT_PRESENCE_PORT', 'shared', '断流后 60 秒内可重连，同一张 presence 表（#482）'],
  ['出错时', '4xx JSON（apiError）', '4xx JSON（MindosTurnRequestError）', 'shared', '同样的 { ok:false, error } 与状态码（#483）'],
];
const HOST_TURN_STATUS = {
  shared: ['共用 core', 'var(--success)'],
  partial: ['同函数、参数不同', 'var(--amber)'],
  web: ['仅 Web', 'var(--error)'],
  split: ['各自实现', 'var(--error)'],
};

// ── Flows ──────────────────────────────────────────────────────────────
const FLOWS = [
  {
    id: 'turn', name: '一条消息：输入框 → agent → 屏幕',
    intro: '最核心的一条路径。注意第 6 步：lane 边界是一套独立的窄类型，只在协议层解析了新字段却没在这里声明，数据会静默丢失，编译器不报错。',
    steps: [
      ['你在输入框发出消息', 'web · components/chat/ChatContent.tsx', '权限阶梯与 +菜单里的目标，在这里解析成 permissionMode 与 agentMode'],
      ['请求进入 turn 路由', 'POST /api/agent/sessions/:sessionId/turns', '这是少数由 Next 自己实现的 stream 路由，因为它要保持一条 SSE 长连接'],
      ['请求契约校验', 'agent/turn/request.ts', '单一来源：Next 宿主与 standalone Product Server 都只是包装它'],
      ['组装本轮上下文', 'agent/turn/context.ts · knowledge/recall · turn/initialization.ts', '时间、会话上下文、当前与附加文件、上传文件；自动召回与内置 agent 初始化都是 core 函数，两个宿主共用（逐步对照见「Agent 怎么跑」）'],
      ['进入统一的 lane 生命周期', 'agent/runtime/runRuntimeLaneTurn', 'ledger 开始、capsule 捕获、取消与超时分类、断连宽限'],
      ['lane 与 agent 对话', 'mindos-pi / acp / native（Codex、Claude）', 'ACP：protocols/acp 解析 agent 的 session/update，再由 turn/acp-lane.ts 映射成 SSE'],
      ['事件流回浏览器', 'SSE：text_delta · tool_diff · agent_plan · context_usage', 'tool_diff 是文件改动，agent_plan 是计划清单，context_usage 带累计花费'],
      ['聚合成消息', 'agent/stream/stream-consumer.ts', '同一个计划只保留一份并整体替换；同一文件的 diff 以最新为准'],
      ['渲染到屏幕', 'MessageList · ToolCallDiffView · AgentPlanBlock', 'diff 与 /changes 页面用同一套行级算法，所以两处看到的改动一致'],
    ],
  },
  {
    id: 'codex', name: 'Codex / Claude 一轮（经官方 ACP adapter）',
    intro: '对你来说还是"Codex"或"Claude Code"，底下都是官方 adapter（codex-acp、claude-agent-acp）。以 Codex 为例：ACP 会话 id 就是 Codex 线程 id，所以老对话能接着聊，在 Codex CLI 里开的线程也能导进来。Claude 同理，只是权限映射不同。',
    steps: [
      ['选中 Codex 发消息', 'RuntimeIconSwitcher · codex-thread 绑定', '会话上记着上次的 Codex 线程 id'],
      ['native lane 接手', 'turn-lane-native.ts → createNativeRuntimeLane', 'Web 把 ACP 会话服务（acp-lane-deps）作为 services.acp 交给这一轮'],
      ['分派到 ACP', 'run.ts → runNativeTurnViaAcp', 'Codex 不再有自研客户端；没有 ACP 服务的宿主会直接报错，不会悄悄换路'],
      ['映射权限与选项', 'permission/runtime-modes.ts', 'Codex：只读 / 询问 → read-only，自动 → workspace-write，完全 → agent-full-access；Claude：只读 → plan，询问 → default，自动 → auto，完全 → bypassPermissions'],
      ['取池化进程或重开', 'session-pool → session/resume', '同一线程上一轮的进程还活着就直接用（权限模式要一致）；否则 resume 不回放历史'],
      ['Codex 干活', 'codex-acp → Codex App Server', '和你在终端里跑 Codex 是同一个后端'],
      ['事件改名回原生名字', 'runtime: acp → codex / claude', '界面、ledger、绑定看到的都是 Codex 或 Claude Code；报错先脱敏再进 SSE 与 ledger'],
    ],
  },
  {
    id: 'approval', name: '一次审批（询问模式）',
    intro: 'agent 想改文件时怎么停下来问你。进程池复用时，审批回调会换成本轮的，否则请求会发给上一轮那个已结束的 run，你永远看不到。',
    steps: [
      ['agent 请求权限', 'ACP session/request_permission', '带工具调用、选项（允许一次 / 总是允许 / 拒绝），编辑类还带 diff'],
      ['按权限模式先过一道', 'protocols/acp/subprocess.ts', '只读：直接拒绝写入；自动 / 完全：直接放行；询问：交给本轮的解析器'],
      ['变成 MindOS 的审批请求', 'acp-lane-adapter → sink.requestPermission', 'Codex / Claude 的请求标成各自的 runtime，其他 ACP agent 是 acp；没有审批桥时一律取消，不会默认放行'],
      ['推到界面', 'agent/bridges · SSE', '对话里出现审批卡片（Web 与 Mobile 都能处理）；待处理动作也会出现在 usePendingAgentActions'],
      ['你点允许或拒绝', 'POST /api/agent/runtime-permission', 'ToolCallBlock 提交决定；委托给核心路由表'],
      ['回给 agent', 'resolvePermissionRequest → ACP 响应', 'agent 收到选中的选项后继续或放弃这一步'],
    ],
  },
  {
    id: 'mcp', name: '外部 agent 通过 MCP 写笔记',
    intro: '"跨 agent 共享上下文"就是这条路。你在 Cursor 里让 agent 记下的东西，MindOS 的界面和下一个 agent 都能立刻看到。',
    steps: [
      ['外部 agent 调用工具', 'Claude Code / Cursor / … → mindos_create_file', '通过 stdio（spawn 我们的 MCP bundle）或 HTTP /mcp'],
      ['MCP server 接收', 'protocols/mcp-server/tools.ts', 'HTTP 方式经 Bearer Token 认证与安全检查'],
      ['走统一写入内核', 'knowledge/knowledge-ops', 'MCP、Web、CLI 的写入都经过同一个内核，规则只写一处'],
      ['原子写入文件', 'my-mind/*.md', '临时文件 + rename，写入中断也不会留下半个文件'],
      ['记录变更', '.mindos/db · 变更日志', '谁、何时、改了哪个文件，可审计'],
      ['广播事件', 'server/events/bus.ts → /api/events', 'tree.changed 事件；跨进程的变更由 ledger tail bridge 补发'],
      ['界面自动刷新', 'lib/server-events.ts → 文件树', 'Web 用事件流代替固定间隔轮询'],
    ],
  },
  {
    id: 'clip', name: '网页剪藏进收集箱',
    intro: '浏览器扩展只负责提取和提交，整理归档留在 MindOS 里做。',
    steps: [
      ['在网页上点扩展', 'browser-extension · popup', 'content script 提取正文'],
      ['提交到 MindOS', 'POST /api/inbox/clip', 'Web 自有路由：要处理扩展的跨域与鉴权'],
      ['进入收集箱', 'Inbox', '先收进来，不打断你当前的工作'],
      ['整理归档', 'AI Organize / 手动', '之后再决定放进哪个空间'],
    ],
  },
  {
    id: 'desktop', name: '桌面端启动',
    intro: '桌面壳和 MindOS 内核是两层，各自更新。',
    steps: [
      ['启动 Electron', 'desktop · src/main.ts', '读取连接配置：本地模式或远程'],
      ['准备运行时', 'node-bootstrap.ts · core-updater.ts', '校验内置 MindOS 内核；有新版本时不重启热替换'],
      ['拉起本地进程', 'process-manager.ts', '启动、健康检查、崩溃回收'],
      ['或连接远程', 'connect-window.ts · ssh-tunnel.ts', '连到另一台机器上运行的 MindOS'],
      ['加载 Web UI', 'BrowserWindow', '窗口里就是同一个 Web 界面'],
    ],
  },
  {
    id: 'im', name: '飞书消息触发 agent',
    intro: 'IM 渠道让 agent 出现在你已经在用的聊天工具里。',
    steps: [
      ['飞书收到消息', 'lib/im/feishu-ws-client.ts', '官方 WSClient 长连接，自动重连'],
      ['分发事件', 'lib/im/feishu-dispatcher.ts', '官方 EventDispatcher 的薄封装'],
      ['发起 agent turn', 'agent 运行时', '和网页对话走同一套 lane 生命周期'],
      ['回复到飞书', 'lib/im/adapters/feishu.ts', '经平台官方 SDK 发送'],
    ],
  },
];

// ── Scale ──────────────────────────────────────────────────────────────
const fileLabel = (file) => {
  const [, pkg, ...rest] = file.split('/');
  const host = { web: 'web', mindos: 'core', desktop: 'desktop', mobile: 'mobile' }[pkg] || pkg;
  return [rest[rest.length - 1].replace(/\.(tsx?|m?js)$/, ''), `${host} · ${rest.join('/')}`];
};
const WEB_BIG_DIRS = ['lib/obsidian-compat', 'components/echo', 'components/settings', 'components/studio', 'components/agents', 'components/ask', 'lib/i18n', 'lib/agent'];
const CHARTS = [
  { title: '各包源码行数', sub: '客户端与产品核心', rows: INVENTORY.packages.map((p) => [p.name, p.dir, p.loc]) },
  { title: '产品核心各层', sub: 'packages/mindos/src', rows: INVENTORY.core.layers.map((l) => [l.name, `src/${l.name}`, l.loc]) },
  { title: '产品核心最大的子模块', sub: `共 ${INVENTORY.summary.coreSubs} 个子模块；点「产品核心分层」里的子模块看文件明细`, rows: INVENTORY.core.layers
    .flatMap((l) => l.subs).sort((a, b) => b.loc - a.loc).slice(0, 12).map((x) => [x.id, `src/${x.id.replace('/(根文件)', ' 根目录')}`, x.loc]) },
  { title: 'Web 里最大的几块', sub: 'packages/web', rows: WEB_BIG_DIRS
    .map((dir) => [dir.split('/').pop(), dir, INVENTORY.modules[dir].total]).sort((a, b) => b[2] - a[2]) },
  { title: '超过 1000 行的源码文件', sub: `共 ${INVENTORY.largeFiles.length} 个（不含测试、生成物、i18n 词条）；项目规范要求 1000 行以内，3000 行是硬上限`, rows: INVENTORY.largeFiles
    .map((f) => [...fileLabel(f.file), f.loc]) },
];
