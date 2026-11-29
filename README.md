# agent-board

English | [简体中文](./README.zh-CN.md)

A local, read-only dashboard for Antigravity (`agy`) `/swarm` sessions. See which agents are working, who handed off to whom, and which Git worktrees are dirty or in conflict.

## Quick Start

**macOS only.** Requires [Bun](https://bun.sh) and `git`. Windows is not supported.

```bash
# 1. Start agy in your project and run /swarm as usual.

# 2. In another terminal, start the board:
bun run src/server.ts

# 3. Open http://127.0.0.1:4399
```

No setup: the board finds your active swarms and their repositories on its own.

## What You Get

- **Workflow graph**: swarm members, stages, and handoffs, updated live.
- **Handoff timeline**: every board message, plus a reference graph showing which message led to which.
- **Conflict radar**: dirty worktrees and files changed in more than one worktree.
- **Jump to IDE**: click a file to open it at the right line in Cursor, VS Code, Xcode, IDEA, Antigravity, Zed, Windsurf, or WebStorm.
- **English / 中文** interface.

The board only reads. It never writes to Antigravity's data or to your repositories.

## Options

```bash
bun run src/server.ts --port 4399 --repo /path/to/repo
```

Run with `--help` for the full list.

## Single Binary

```bash
bun run build    # produces ./agent-board
./agent-board
```

## Development

```bash
bun run dev          # watch mode
bun test
bun run typecheck
```

How it works: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).
