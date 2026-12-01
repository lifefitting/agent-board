# 架构说明

[English](./ARCHITECTURE.md) | 简体中文

agent-board 是面向 Antigravity（`agy`）`/swarm` 会话的本地只读看板。一个 Bun 进程读取 `agy` 和 `git` 已经保存在磁盘上的数据，整理成一份快照，再把快照推送给浏览器页面。

**平台：仅支持 macOS。** 不支持 Windows，也不计划支持。

## 数据流

```
 agy SQLite 数据库 ─┐
 swarm brain 文件  ─┼─▶ 采集器 ─▶ BoardSnapshot ─▶ HTTP + SSE ─▶ 浏览器界面
 git 工作树        ─┘   （只读）    （带哈希）      (server.ts)    (src/ui)
```

1. **采集。** 三个采集器各自读取数据源，从不写入。
2. **组装。** `collectBoardSnapshot` 把结果合并成一份 `BoardSnapshot`，并对内容计算哈希。
3. **推送。** 只有哈希变化时，服务端才向已连接的浏览器发送快照。
4. **渲染。** 页面根据最新快照重新渲染。

## 后端（`src/`）

| 文件 | 职责 |
| :--- | :--- |
| `server.ts` | HTTP 路由、SSE 推送、轮询、`Host`/`Origin` 与 `/api/open` 校验、命令行入口 |
| `config.ts` | 命令行参数与环境变量（命令行 > 环境变量 > 默认值） |
| `types.ts` | 共享类型契约，包括 `BoardSnapshot` |
| `collectors/agy.ts` | 从 `agy` 的 SQLite 数据库（只读打开）读取 Agent 树 |
| `collectors/swarm.ts` | 从 swarm brain 文件读取成员、交接关系和消息板事件 |
| `collectors/git.ts` | 通过 `git` 读取工作树、改动文件和冲突（不加索引锁、10 秒超时） |
| `collectors/index.ts` | 仓库发现、快照组装、快照哈希 |

仓库是从活跃的 Swarm 中自动发现的，所以看板无需配置。如果目录不是 Git 仓库，则退化为显示最近修改的文件列表。

Antigravity 会根据启动方式把数据库和 brain 文件放在 `~/.gemini/` 下的不同目录：`antigravity`（App 及 2.6.0+ 统一版）、`antigravity-ide`（IDE 模式）或 `antigravity-cli`（独立 CLI）。看板默认读取其中所有存在的目录并合并；同一个会话或 Swarm 出现在多个目录时，保留最新的那份。`--db` 会同时将数据库及其默认 `brain/` 目录限定到单一位置，而 `--brain-dir` 仅限定 `brain/` 目录。

### 按需轮询

服务启动时采集一次。此后**只有在至少一个浏览器连接时**轮询定时器才会运行，没人看的时候不会启动 `git` 进程，也不会读取文件。空闲一段时间后再有请求到来（`/api/snapshot`、`/api/open` 或新的 SSE 连接）时，如果缓存的快照已超过一个轮询间隔，服务端会先重新采集。

### HTTP 接口

| 路由 | 用途 |
| :--- | :--- |
| `GET /` | 页面骨架（`src/ui/index.html`） |
| `GET /ui/*` | 前端的样式表和 ES 模块 |
| `GET /api/events` | SSE 流：连接时以及每次变化时发送 `snapshot` 事件 |
| `GET /api/snapshot` | 当前快照（JSON） |
| `GET /api/health` | 运行时长、连接数、最新哈希 |
| `GET /api/ides` | 本机检测到的 IDE |
| `POST /api/open` | 在 IDE 中打开文件 |

### 安全

- **只读。** 不向 `agy` 的数据或任何仓库写入。SQLite 以只读方式打开（仅当已关闭的 WAL 数据库缺少 `-shm` 且 `-wal` 不存在或为空时，才回退到 `?mode=ro&immutable=1`）；`git` 以 `GIT_OPTIONAL_LOCKS=0` 运行，并带有 10 秒超时保护。
- **不经过 shell。** 所有进程都以参数数组方式启动。
- **`/api/open` 受限。** 要求 `Content-Type: application/json`（请求体上限 16 KB）。IDE 必须在白名单内且经检测已在本机安装；路径禁止包含控制字符或以 `-` 开头；目标文件经 `realpath` 解析后必须指向看板已知仓库或工作树内的现有文件（可选的 `projectRoot` 也必须解析为其中的现有目录）。
- **默认仅本机，并校验 `Host` 与 `Origin`。** 服务绑定 `127.0.0.1`。所有路由都会校验 `Host` 是否为回环地址或已配置的 `host`（带端口时须匹配监听端口，不匹配返回 `403`）；`/api/*` 还会拒绝 `Sec-Fetch-Site: cross-site`、`Origin: null` 以及跨源或端口不匹配的 `Origin`（省略 `Origin` 的 CLI/curl 请求仍放行）。HTTP 请求没有鉴权，因此不要把端口暴露出去。

## 前端（`src/ui/`）

纯 ES 模块加 CSS，没有框架、没有构建步骤、没有第三方代码。`index.html` 只放页面结构，样式表和 `main.js` 都从 `/ui/` 加载。

| 目录 | 内容 | 可以引用 |
| :--- | :--- | :--- |
| `core/` | 状态、DOM 引用、选择器、格式化、本地存储 | `core`、`i18n` |
| `i18n/` | 中英文文案、`t()` | `core`、`i18n` |
| `components/` | 公共组件：全屏按钮、折叠按钮、提示条、成员按钮、图标、`el()` | `components`、`core`、`i18n` |
| `layout/` | 全屏、面板折叠、拖拽调整大小、缩放 | `app` 以下各层 |
| `features/` | 每个界面区域一个模块：协作流图、时间线、节点树、冲突雷达、工作树等 | `app` 以下各层 |
| `app/` | 事件绑定、SSE 连接、语言切换 | 除 `main.js` 外的全部 |
| `main.js` | 启动流程 | 全部 |

**渲染模型。** 一个 `state` 对象保存最新快照和界面选项。每个功能模块提供一个渲染函数，根据 `state` 重建自己负责的区域。新快照或用户操作会更新 `state`，再调用受影响的渲染函数。

**不拼接 HTML 字符串。** 所有 DOM 都通过 `createElement` 和 `textContent` 构建，消息板里的内容不可能被当成标记执行。

**全屏。** 由 `state.fullscreenPane` 这一个值决定哪个面板全屏。`layout/fullscreen-model.js` 把它换算成应该显示什么（纯逻辑），`layout/fullscreen.js` 再应用到 DOM。所有面板的全屏按钮是同一个组件；Swarm 面板在标题栏只有一个按钮，协作流图和节点树两种视图共用，所以面板折叠后它依然可用。

**内嵌资源。** `scripts/gen-ui-manifest.ts` 生成 `src/ui/manifest.ts`，后者把每个前端文件按文本导入。命令行入口把这份资源包交给服务端，`bun build --compile` 再把它打进单文件可执行程序。在 `src/ui/` 下新增、删除或重命名文件后，运行 `bun run gen:ui`。

## 测试（`tests/`）

| 范围 | 覆盖内容 |
| :--- | :--- |
| `*.collector.test.ts` | 解析器和采集器，使用真实的 SQLite 文件和真实的 Git 仓库 |
| `security.open.test.ts` | IDE 检测、`Host`/`Origin` 校验，以及 `/api/open` 的每一条规则 |
| `snapshot.config.test.ts` | 快照哈希、配置、SSE 推送 |
| `ui.server.test.ts` | `/ui/*` 路由、按需轮询，以及真实程序对前端资源的提供 |
| `ui/*.test.js` | 前端本身 |

前端测试在仓库自带的一个小型模拟 DOM（`tests/ui/helpers/`）上启动真实的 `main.js`，用点击、按键和快照来驱动它。元素是否可见是根据真实样式表计算的，所以能检查出"面板折叠后全屏按钮是否还在屏幕上"这类问题。这些测试同时约束上面的分层表、中英文文案的一一对应，以及不拼接 HTML 字符串的规则。

## 约束

- 不引入第三方依赖：只用 TypeScript 和 Bun 内置能力。
- 绝不写入 `agy` 的数据或被监控的仓库。
- 不执行 shell；不使用 HTML 字符串类的 DOM 写入；不从其他来源加载任何资源。
- 仅支持 macOS。
