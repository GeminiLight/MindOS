# MindOS 架构图

无外部依赖的页面，浏览器直接打开即可。文件分工：`index.html` 结构、样式与渲染；`data.js` 手写的说明与数字；`web.js` / `web.css` Web 端的连线图、路由清单、页面清单；`core.js` / `core.css` 产品核心的子模块抽屉、层间依赖矩阵、公开子路径，以及「同一轮对话，两个宿主」对照表；`generated/inventory.js` 由 `measure.mjs` 从代码扫出来的路由、页面、文件行数、事件与 hooks，以及产品核心的子模块、子模块间 import、公开子路径与使用方、各包行数和超过 1000 行的文件；`nav.js` / `ui.css` 搜索（⌘K 或 /）、深链接与章节导航。

深链接：`#web/w-chat` 打开「Web 端」的对话卡片，`#core/agent/runtime` 打开核心子模块（每个子模块都有：按行数排的文件、它依赖谁、谁依赖它、对外子路径）；抽屉里的「复制链接」复制的就是这种地址。

```bash
open docs/architecture/index.html
```

六个标签页：总览（各端 / 外部 agent / 产品核心 / 存储，点模块看职责、关键文件和连线）、Web 端（从界面到核心的六层拆解，每张卡片可点开）、产品核心分层（子模块可点开）、Agent 怎么跑（四条 lane）、数据流（含 Codex 经 codex-acp、询问模式审批）、代码规模。URL 带 `#web`、`#flows` 等可直达对应标签。

文字版架构说明在 `wiki/20-system-architecture.md`，两者冲突时以代码为准。

## 更新数字

**能扫的先扫**：路由清单、页面清单、各目录最大的文件、事件类型、hooks，产品核心的分层、子模块、依赖矩阵、公开子路径，各包行数、「代码规模」页的图表与大文件榜单，都来自 `generated/inventory.js`，重新生成即可：

```bash
pnpm --filter @geminilight/mindos build   # 核心路由从 dist 读
node docs/architecture/measure.mjs
```

其余数字（总览卡片文字里的路由数、MCP 工具数等）和「同一轮对话，两个宿主」对照表是手写在 `data.js` 里的；对照表在 `HOST_TURN`，两个宿主有一步收敛成 core 函数时要改它的状态。

页面里所有数字都写在 `data.js` 的 `SNAPSHOT` / `NODES` / `WEB_NODES` / `STRATA` / `CHARTS` 里，是某个 commit 的实测值。架构有变化时按下面的方法重测，再改 `SNAPSHOT.commit` 和 `SNAPSHOT.date`。

**代码行数**（源码，不含测试和生成物）：

```bash
loc() {
  git ls-files "$1" | grep -E '\.(ts|tsx|js|mjs)$' \
    | grep -vE '\.test\.|__tests__|/generated/' | xargs cat | wc -l
}
loc packages/web
loc packages/mindos/src/agent
```

**路由、MCP 工具、MCP agent 数**：先 `pnpm --filter @geminilight/mindos build`，再从 dist 读真值，不要 grep：

```bash
cd packages/mindos && node --input-type=module -e "
const s = await import('./dist/server/index.js');
console.log('routes', s.MINDOS_SERVER_ROUTES.length);
"
```

Web 路由：`git ls-files 'packages/web/app/api/**/route.ts'` 是总数，其中含 `delegateToMindos` 的是委托给核心的。

MCP 工具数取 `MINDOS_MCP_TOOL_COUNT`（`src/protocols/mcp-server/tool-names.ts`），MCP agent 数取 `DEFAULT_MCP_AGENTS` 的条目数（`src/agent/config/registry.ts`）。

改完后用浏览器分别看浅色、深色和 390px 宽度，确认没有标签重叠和横向滚动。
