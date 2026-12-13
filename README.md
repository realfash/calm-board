# Calm Board

A quiet sidebar for keeping up with work across Orca. See which agents need you, what is running, what you have already seen, and which automation runs next.

## Install

Requires Orca desktop **1.4.291 or newer** on macOS, Windows, or Linux.

```sh
orca plugin install realfash/calm-board
```

Review the permissions Orca shows, then open **Calm Board** from the right sidebar.

## Use the board

- **Needs you** shows agents that are waiting or blocked, plus workspaces with a permission request. The Orca status bar surfaces this count even while the sidebar is closed.
- **Working**, **Unread** and **Done** give you focused views. Completed history starts collapsed. The board keeps its selected filter and scroll position while Orca keeps the sidebar loaded.
- Use **/** to search task titles, workspaces, projects, branches and agents. Press **Esc** to close search. Click any row to open its workspace and, when available, focus the agent’s terminal.
- Hover over or tab into a row to show its details and mark it read. The top bar can mark the whole board as read. A new state or activity timestamp can make an item unread again.
- The footer shows the next enabled automation in your system time zone. The panel follows Orca’s light and dark themes and uses Simplified Chinese when Orca’s UI language starts with `zh`.

Calm Board lists the workspaces Orca exposes and prioritizes live and recently active ones for agent detail. Older or quiet workspaces are still represented at workspace level. The board updates from Orca events, with a 15-second fallback.

## Permissions and privacy

| Orca permission | How Calm Board uses it |
| --- | --- |
| `workspace:read` | Lists workspaces and their status and subscribes to workspace changes. |
| `workspace:write` | Opens a workspace or focuses an existing terminal when you select a row. |
| `agent:read` | Lists live agent status and task titles and subscribes to agent status changes. |
| `automation:read` | Reads enabled schedules to display the next run. The board uses the name and next run time. |
| `storage:own` | Stores opaque item identifiers and read fingerprints in the plugin’s own Orca storage. |

The plugin uses Orca’s built-in host API and the files shipped in this repository. It makes zero outbound network requests, including to loopback, and uses zero runtime dependencies. It sends no telemetry and requires no local service, account, hardware, secrets, or configuration file. The host API may return paths and automation prompts as part of its response. Calm Board leaves those fields out of the panel and its storage.

## Development

Orca loads the TypeScript sources directly. For local development, generate the SDK types with Orca and run the checks with an available TypeScript compiler.

```sh
orca plugin types .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
tsc --noEmit
```

The Orca test harness uses a stand-in host. `plugin check` validates the plugin and performs the checks available for each contribution type. Orca reserves rendered check scenarios for components panels.

## 中文简介

**Calm Board** 是 Orca 右侧栏的工作看板。你可以查看哪些助手在等你确认、哪些任务在运行、有哪些未读动态，以及下一个定时任务。单击一整行便可打开工作区。有可用终端时，Orca 会尝试聚焦该终端。

需要 Orca 桌面版 **1.4.291+**。运行 `orca plugin install realfash/calm-board`，核对权限后在右侧栏打开插件。Orca 使用中文时，看板自动切换到简体中文。时间按系统时区显示。插件运行时只调用 Orca 原生接口，数据保存在 Orca 自身的插件存储中。

Released under the [MIT License](LICENSE).
