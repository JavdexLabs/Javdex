---
title: 产品定位与架构总览
description: 了解 Javdex 的核心设计理念、全链路数据流转模型与本地优先的隐私安全边界。
---

Javdex 是一款本地优先的私人影片管理与资料库系统，同时支持以 **番号（Code）** 为核心的「厂商制作」媒体库与按文件直接建片的「个人拍摄」媒体库。它不仅能将散落在不同磁盘或 NAS 目录中的视频文件、STRM 与外部链接汇聚起来，还能通过播放版本整理、插件刮削、端侧 AI、NFO 双向互通与原生播放引擎，构建高度组织化且隐私受控的数字媒体库。

---

## 核心设计理念：双类型媒体库与结构化资料模型

在传统通用媒体服务器（如 Plex、Jellyfin、Emby）中，媒体管理通常以“电影名称”或“剧集集数”为核心，难以契合日本影视行业高度依赖厂商统一番号的发行逻辑，也不便于在同一套工作台中细致管理多版本、多盘分片及个人拍摄录像。

Javdex 在底层架构上提供清晰的数据模型，并围绕以下四大核心支柱构建：

1. **一部影片，多版本与多源聚合（Playback Versions & Multi-Resource）**：
   - 库内的一部影片（`videos` 记录）可以同时挂载多个物理或逻辑资源（`video_resources`），涵盖本地磁盘视频（`.mp4`, `.mkv` 等）、`.strm` HTTP(S) 流指针、视频直链（`direct`）、外部网页链接（`web`）、磁力链接（`magnet`）与电驴链接（`ed2k`）。
   - 支持在「整理版本」中将不同剪辑、清晰度、VR 格式与分盘归组为多个**播放版本**，指定默认版本并在桌面内置播放器与局域网 Web 端实现同版本自动连播与跨盘快进快退。
2. **双类型多媒体库与独立配置（Independent Media Libraries）**：
   - 新建媒体库时可并排选择 **「厂商制作」**（按番号识别、同番号合并与在线刮削）或 **「个人拍摄」**（按文件导入、无需番号、自动补齐视频封面与手动选帧，可开启同目录自动分盘识别）。
   - 每个媒体库独立配置监控目录（`media_library_roots`）、定时扫描周期、最小时长、本地 NFO 导入、按文件名作为番号导入以及默认刮削来源。
3. **全局实体化的人物与分类体系（Entity Ownership）**：
   - 演员（`actresses`）、片商与发行商（`organizations`）、导演（`directors`）、系列（`series`）均为独立建档实体。
   - 采用 **全局名称所有权机制（Global Name Ownership）**，彻底避免因不同插件返回的别名差异（如艺名、罗马音、中译名）而在库内产生重复混乱的演员记录。
4. **集中式任务中心与待确认机制（Task Center）**：
   - 同番号资源归属不明、刮削遇到多个候选或演员名称冲突时，可在「任务中心 → 待确认」（`/pending`）集中核对；扫描任务与文件级扫描明细、批量刮削、批量元数据翻译，以及跨本机与服务端统一的桌面 AI 字幕队列均在任务中心（`/tasks`）统一跟踪与控制。

---

## 全链路数据流转全景图

从磁盘上的冷数据文件，到多端流畅浏览与实时 AI 字幕播放，Javdex 的数据流转模型如下：

```mermaid
flowchart TB
  subgraph Sources["1. 输入与来源层"]
    LocalDisk["本地磁盘 / NAS 挂载卷<br/>(.mp4/.mkv/... + .strm + .nfo)"]
    ExternalLinks["外部资源链接<br/>(Direct / Web / Magnet / ED2K)"]
    ScrapeSources["元数据服务与站点<br/>(JavDB / JavLibrary / MetaTube / Xslist / Gfriends)"]
  end

  subgraph Core["2. 核心资料库引擎 (packages/library · Schema v23)"]
    Scanner["智能扫描器<br/>(厂商11级正则 / 个人按文件建片 + 二进制头时长探测)"]
    PendingCenter["任务中心 · 待确认 (/pending)<br/>(资源归属 · 刮削多选 · 演员冲突)"]
    SQLite[("SQLite 主数据库 (library.db · WAL)<br/>+ 官方图片库 (media_assets/ 可选加密)")]
    NfoExport["NFO 导出引擎<br/>(5 套预设 Profile + 横版封面 2:3 裁切)"]
  end

  subgraph Runtime["3. 双宿主运行形态"]
    DesktopHost["桌面端宿主 (Electron Main · 可选启动密码)<br/>本地单机直连 / 远程 HTTPS 管理客户端"]
    ServerHost["独立服务端宿主 (Docker 容器 · 运行环境 v2)<br/>8096 单端口 TLS/HTTP 双协议分流网关"]
  end

  subgraph Presentation["4. 终端体验与端侧智能"]
    DesktopUI["桌面端渲染进程 (经典 / 液态玻璃外观) + libmpv 原生播放<br/>(展开 / 底栏小窗 / 全屏 · 多盘连播 · STRM / 直链)"]
    LocalAI["端侧 AI 运行时<br/>(Haas 或 Kotoba Whisper 语音识别，Hy-MT3 7B 或 1.8B 翻译)<br/>(MediaPipe 478点人脸头像自动构图)"]
    AgentPlatform["任务工作台 (desktop-work.db)<br/>(批量元数据译稿 · 网页详情采集 · 外部清单导入 · 插件开发)"]
    WebUI["局域网只读 Web 端 &amp; Jellyfin API<br/>(手机/平板/电视浏览器 · Infuse / 网易爆米花等播放器)"]
  end

  LocalDisk --> Scanner
  ExternalLinks --> SQLite
  Scanner -->|无歧义| SQLite
  Scanner -->|存在冲突/歧义| PendingCenter
  ScrapeSources -->|沙箱执行 / 辅助浏览器| SQLite
  ScrapeSources -->|多候选结果| PendingCenter
  PendingCenter -->|人工消解后提交| SQLite
  SQLite --> NfoExport
  SQLite <--> DesktopHost
  SQLite <--> ServerHost
  ServerHost <-->|HTTPS + 证书指纹固定 + 多设备授权| DesktopHost
  DesktopHost --> DesktopUI
  DesktopUI <--> LocalAI
  DesktopHost <--> AgentPlatform
  DesktopHost -.->|局域网 HTTP| WebUI
  ServerHost -->|局域网 HTTP/HTTPS| WebUI
```

---

## “本地优先”的真实含义与网络边界

Javdex 倡导并严格践行 **本地优先（Local-First）** 架构。理解这一原则的技术边界，有助于你掌握数据的安全与流向：

### 1. 数据资产 100% 由你掌控
- 你的主资料库（`library.db`）、封面与剧照（`media_assets/`）、播放进度与个人设置，均完整保存在你自己的设备（本地电脑或自建 NAS）上。
- Javdex 官方不设立任何用户中心服务器，不收集你的观影记录、收藏清单或个人媒体资产。

### 2. 区分不同功能的网络请求范围
软件在运行不同功能时的网络通信边界清晰可查：
- **普通扫描与本地播放**：完全离线运行，不产生任何外网网络流量。
- **元数据刮削与网络代理**：仅在执行刮削时，由客户端访问指定的第三方公网站点（如 JavDB、JavLibrary 等）或你自建的私有 MetaTube 服务端。在「设置 → 网络 → 代理」中默认跟随系统代理，也可按功能（刮削与配套图片、在线 AI、更新检查、模型与运行库下载）单独指定代理或直连。
- **本地 AI 字幕、本地翻译与人脸检测**：
  - Haas 或 Kotoba Whisper 语音识别、Hy-MT3 7B 或 1.8B 本地大模型翻译（含实时/后台批量 AI 字幕及批量标题简介翻译）与 MediaPipe 人脸检测**完全在本机 CPU / GPU 上离线推理**，绝不将视频、音频或文本上传至任何第三方云端。
  - 模型权重只需首次从 Hugging Face 或国内镜像下载一次，后续完全断网可用。
- **云端大模型与 Agent 功能**：
  - 仅当你主动配置了云端大模型服务商（如 OpenAI、Google Gemini、DeepSeek 等）并执行“网页 Agent 采集”、“外部清单导入”或“云端元数据批量翻译”时，系统才会按需将当前任务所需的上下文发送至你指定的 API 服务。

### 3. 不提供转码与内容分发
- Javdex 专注于 **已有合法媒体的管理、组织与播放**。
- Javdex 不提供任何侵权视频资源的托管、下载或 P2P 分发。
- 内置播放器（`libmpv`）、局域网 Web 服务与 Jellyfin 兼容接口均直接读取原始视频流进行解码， **服务端不执行任何重编码转码（Transcoding）** ，以最大限度保障画质并降低服务器 CPU 负载。
