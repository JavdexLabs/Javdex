# Agent Instructions

面向在本仓库内改代码的 AI / Cursor Agent。按任务类型阅读对应文档，不必每次读完 `docs/` 下全部文件。

## 通用原则

- 改动范围尽量小，与周边代码风格和抽象层级保持一致。
- 样式优先使用 `apps/desktop/src/renderer/src/styles.css` 中的语义 token（`--surface-*`、`--text-*`、`--control-*` 等），避免硬编码颜色与尺寸。
- 保持界面密集、安静、工具化，与现有 Electron 媒体库 UI 一致。

## 按任务阅读

本仓库使用 npm workspaces。桌面源码在 `apps/desktop/src`，浏览页面在 `apps/web/src`，共享类型/纯工具在 `packages/contracts/src`（含 browser/manage/desktop/protocol 分组），Node 路径身份与资料库数据库在 `packages/library/src`，局域网浏览 HTTP 在 `packages/http/src`（桌面 Web 生命周期仍在 `apps/desktop/src/main/web/webAccess.ts`），共用 Checkbox 在 `packages/ui/src`。`apps/server` 包含独立 Node 宿主与管理接口，资料转移统一使用备份恢复和本机导入。当前状态及验证边界见 `docs/SERVER_MODE_NEXT_STEPS.md`，实现与合同见 `docs/SERVER_MODE_CONTRACT_INVENTORY.md`，阶段要求及历史证据见 `docs/archive/server-mode/README.md`。根命令、打包 metadata 和 `out/` 暂保持统一，运行检查时从仓库根目录开始。

0.10.1 资料库 schema 为 24（从 0.10.0 和 0.10.1-beta.1 的 23 升级），模型管理文档格式仍为 4；去除预发布后缀本身不产生迁移。工程入口见 [`docs/README.md`](docs/README.md)，开发与打包合同见 [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)，发布规则见 [`docs/VERSIONING_AND_RELEASE.md`](docs/VERSIONING_AND_RELEASE.md)，实际发布与同版本替换见 [发布记录](docs/reviews/README.md)。历史 CI、签名与安装包结果不自动成为新增 GUI 或独立产物验收的证据。

| 你在改什么 | 必读 | 可选 |
|------------|------|------|
| 内置播放、Canvas、GPU/CPU 回退、跨平台播放架构 | [`docs/BUILTIN_PLAYBACK.md`](docs/BUILTIN_PLAYBACK.md)、[三平台统一与接续方案](docs/adr/0033-unify-desktop-playback-capabilities.md) | `docs/DEVELOPMENT.md`（构建与验收） |
| 官网、文档站、下载中心、Pages 构建 | [`website/README.md`](website/README.md) | `website/site.config.mjs` |
| UI、布局、样式、交互、无障碍 | [`docs/UI_DESIGN_GUIDELINES.md`](docs/UI_DESIGN_GUIDELINES.md) | [`docs/UI_COMPONENT_CONTRACTS.md`](docs/UI_COMPONENT_CONTRACTS.md) |
| 局域网 Web 页面、移动端交互 | [`docs/MOBILE_WEB_GUIDELINES.md`](docs/MOBILE_WEB_GUIDELINES.md) | — |
| 列表/详情页、路由、URL 筛选、返回栈 | [`docs/ROUTING_DESIGN.md`](docs/ROUTING_DESIGN.md) | `UI_COMPONENT_CONTRACTS.md`（若动 toolbar/筛选） |
| 刮削插件、`bundled-plugins`、沙箱 `ctx`、导入包 | [`docs/SCRAPER_PLUGIN_FORMAT.md`](docs/SCRAPER_PLUGIN_FORMAT.md) | — |
| 插件开发 Agent、`PluginDevPanel`、MCP、`pluginDevAgent/*` | [`docs/PLUGIN_DEV_AGENT.md`](docs/PLUGIN_DEV_AGENT.md) | `SCRAPER_PLUGIN_FORMAT.md` |
| 数据库表结构、迁移 | `packages/library/src/db/schema.ts`、`packages/library/src/db/migrations.ts` | — |

## 不必引导 Agent 通读

- **`PLUGIN_DEV_AGENT.md`**：仅在与应用内插件开发助手或 MCP 相关的代码时使用；改普通页面/服务无需读。
- **`SCRAPER_PLUGIN_FORMAT.md`**：仅在编写或修改刮削插件及插件运行时；与插件无关的功能不必读。

## 文档分工（避免重复）

- **`UI_DESIGN_GUIDELINES.md`** — 设计原则与 token 模型。
- **`UI_COMPONENT_CONTRACTS.md`** — 页面/组件结构约定与重构检查清单（配合 Guidelines 使用）。
- **`ROUTING_DESIGN.md`** — 嵌套路由、query state、navigation helper。
- **`SCRAPER_PLUGIN_FORMAT.md`** — 插件包格式与沙箱 API（产物规范）。
- **`PLUGIN_DEV_AGENT.md`** — 开发助手工作流与工具说明（生产工具）。

产品概览见根目录 `README.md`，公开使用文档正文在 `website/src/content/docs/`，`docs/USER_GUIDE.md`、`SERVER_MODE.md`、`SERVER_UPDATE.md`、`METATUBE_SETUP.md`、`NFO_COMPATIBILITY.md` 保留旧章节索引，不重复维护正文。网站为独立 Starlight 工作区，运行命令见 `website/README.md`。版本变化仍以 `CHANGELOG.md` 为唯一来源；开发环境与工程文档索引仍在 `docs/DEVELOPMENT.md`。评审、性能、ADR 和归档不自动发布到网站。新增功能时按文档职责更新，避免把实现细节堆入 README。

## Agent skills

### Issue tracker

Issue 与 PRD 统一记录在 GitHub Issues。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用五个默认分类标签。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用单上下文领域文档布局。详见 `docs/agents/domain.md`。

## Cursor Cloud specific instructions

Docker for Cloud Agents comes from `.cursor/environment.json` (build context defaults to `.cursor`) and `.cursor/Dockerfile`. That image follows Cursor’s official “Running Docker” recipe (Docker CE + CLI + containerd + buildx + compose plugin, fuse-overlayfs, iptables-legacy, `ubuntu` in the docker group with passwordless sudo). `start` runs `sudo service docker start` and waits until `docker info` succeeds.

`npm run server:smoke` builds the **root** `Dockerfile` (it `COPY`s `out/server`) and runs a Linux container. Use it only in a session that booted from this environment. A VM that started from an older snapshot without this image cannot run container smoke — do not fake a pass.

Follow-up session verification:

1. `docker version` and `docker info` succeed (daemon up, `ubuntu` can talk to it).
2. `npm run server:build` writes `out/server` (the image context).
3. `npm run server:smoke` exits 0. Missing Docker must exit non-zero.
4. `npm run server:smoke:backup` verifies bidirectional backup/restore and desktop import with isolated Docker containers and volumes. Build the desktop export worker (`npm run setup:desktop` then `npm run desktop:build`) and the server image (`docker build -t javdex-server:backup-verification .`) first. Missing Docker or build artifacts must exit non-zero.
5. `npm run server:smoke:node` is a host-process check, not container acceptance.
6. `npm run smoke:same-version-install` is the same-source-version Linux desktop package + server image install smoke. It needs `out/server` and a Linux `dist/` artifact from this commit. Missing Docker or missing Linux packages must exit non-zero. Windows NSIS/ZIP and macOS DMG are not produced on this Linux VM.

`install` is `npm ci` only. Do not run `setup:desktop` / Electron rebuild for server-only smoke. Desktop package smoke does need `setup:desktop` then `dist:linux`.
