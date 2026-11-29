# agent-board

[English](./README.md) | 简体中文

面向 Antigravity（`agy`）`/swarm` 会话的本地只读看板。一眼看清哪些 Agent 在工作、谁把任务交接给了谁、哪些 Git 工作树有改动或冲突。

## 快速开始

**仅支持 macOS。** 需要 [Bun](https://bun.sh) 和 `git`。不支持 Windows。

```bash
# 1. 在项目里照常启动 agy 并运行 /swarm。

# 2. 另开一个终端，启动看板：
bun run src/server.ts

# 3. 打开 http://127.0.0.1:4399
```

无需配置：看板会自动发现活跃的 Swarm 及其所在仓库。

## 功能

- **协作流图**：实时展示 Swarm 成员、阶段与交接关系。
- **交接时间线**：每一条消息板消息，以及展示消息之间引用关系的引用图。
- **冲突雷达**：有改动的工作树，以及被多个工作树同时修改的文件。
- **一键跳转 IDE**：点击文件即可在 Cursor、VS Code、Xcode、IDEA、Antigravity、Zed、Windsurf 或 WebStorm 中打开到对应行。
- **中文 / English** 界面。

看板只读取数据，不会写入 Antigravity 的数据或你的仓库。

## 参数

```bash
bun run src/server.ts --port 4399 --repo /path/to/repo
```

完整参数见 `--help`。

## 单文件可执行程序

```bash
bun run build    # 生成 ./agent-board
./agent-board
```

## 开发

```bash
bun run dev          # 监听模式
bun test
bun run typecheck
```

工作原理见 [docs/ARCHITECTURE.zh-CN.md](./docs/ARCHITECTURE.zh-CN.md)。
