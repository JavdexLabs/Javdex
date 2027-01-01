# 视频笔记开发验证 · 2027-01-01

[实施与验收计划](../VIDEO_NOTES_IMPLEMENTATION_PLAN.md)的阶段 1–5 已在开发版实现。阶段 6 在 macOS 和 Linux 虚拟桌面上验证了本机及远程资料库。**Windows、Linux 实体机、两台物理电脑和安装包仍待验证。** 本文按验证时的工作树分别记录结果。合入最新开发分支后的验证见[提交前复核](#提交前复核)。

## 环境与样本

- 基线 `c9343de0480b1fd6e876f4a85ddaf9b6327beaba` 加本次未提交改动。根包版本沿用 0.10.2，资料库 Schema 27。已发布的 0.10.2 使用 Schema 26。升级前应备份资料库，桌面端和服务端需同步升级。
- macOS 26.5（25F71），arm64，Apple M4，16 GiB。Node 22.23.2，Electron 44.9.3，FFmpeg 9.1。重新编译开发原生组件，链接本机 libmpv 0.41.0。Linux 环境另见下文。
- 本机与远程桌面均使用临时用户目录和新建测试库。远程为本机回环地址上的独立 Node 宿主，两个独立 Electron 进程分别配对、重启并连接同一资料库。测试不读取或升级用户的日常资料库。
- [桌面验收脚本](../../scripts/video-notes-acceptance.mjs)生成三份 30 秒、640 × 360、25 fps 的静音 H.264 测试片。第一部有 CD1 和 CD2，第二部用于跨片回看。实际播放、选择、输入、保存和文件读写经桌面构建执行。只为系统文件对话框提供临时路径。其他资料库、备份、扫描和失效场景用自动化测试的独立夹具。
- 运行脚本后，`out/playback-acceptance/` 下有 `notes-{auto,cpu,remote-auto,remote-cpu}-*.png`、对应的 Playwright 跟踪压缩包和 `notes-performance-{auto,cpu,remote-auto,remote-cpu}.json`。进度预览和封面截图在 `notes-mac-regression/`，远程媒体回归报告在 `notes-mac-remote/remote-media-report.json`。macOS 的四组与 Linux 的两组桌面验收各保留了 14 张截图和一份跟踪记录。这些文件是本机生成物，重跑覆盖同名文件，不随源码或应用分发。

| 产物 | SHA-256 |
| --- | --- |
| `out/main/index.js` | `1f24b6a8fb8cdc712d5add929455667963df565bd61b58dce791fffca43d8af1` |
| `out/main/catalogReadWorker.js` | `a465061afa86c5a98e518dd5422f08e51cf893d7b1c34a5c1be0eb5ab8c19117` |
| `out/preload/index.js` | `33f111b955f97854f61427117579fda9f2ba3057b21b1f3b64b43ce685bc5753` |
| `out/renderer/assets/index-C4X8loaA.js` | `e49b2ba4dd8c10025795c52915ad9a37fddba5c95c1a6f50462a074afb2c743a` |
| `out/server/index.js` | `d0652c0a4523d36bb3723f913b2c7e48c7e03814e29ef61cc0285ffe884ec5ef` |
| macOS `out/native-playback/playback.node` | `86e07e3bf6113a09e14c3bac20f8d426b5d09b0256af4d4c5c6e89aab5687a0a` |
| Linux `playback-software-helper` | `e458be598d8393f1c91f5e0dbffcace191267713099a1ec43d1a7a40391231e8` |
| Linux `playback-fd.node` | `ae2a86b1bc35d2210314251a0fda905611962d65c549992729972c9dc30472bb` |

## 验收覆盖

编号对应[设计示例](../VIDEO_NOTES_DESIGN.md#验收示例)。自动化测试核对业务结果，桌面实测使用短视频和相同类别的操作，时间值按样本时长调整。

| 领域 | 示例 | 本次证据和边界 |
| --- | --- | --- |
| 记录效率 | 5 | 实播 CD2 按 N，继续播放后补写，保存时仍是首次记录的毫秒位置。实测 I/O、取消与反向 Shift 拖动。组件测试覆盖切盘和停止时保存未完成的起点。 |
| 定位准确 | 1、2、11 | 实播从笔记打开原 CD2。扫描和资料库测试覆盖更换默认版本、解散版本、同片跨库和 10 分钟片源的 30 秒偏移。越界项保留原时间，预览过期后拒绝提交。 |
| 时间轴 | 3、5 | 实播验证重叠高亮、标记选择、拖动手柄、键盘移动和全屏编辑。服务测试验证同位置两条笔记可独立修改。密集场景另见下表。 |
| 内容管理 | 1、2、10、13 | 真实 HTTP 核对甲库 3 条、乙库 5 条和合并后 6 条。测试覆盖卡片开关与有无笔记筛选、逐条搜索、组合筛选、跨页选择、标签独立计数。桌面验证两种视图和详情往返。 |
| 播放隔离 | 6、9 | 实播单段到点暂停、循环、跨片队列跳过失效项、汇总、原盘暂停返回、主动停止及最近播放对照。会话和桌面入口测试另核对续播、稍后观看、队列顺序、正常跳转和继续播放。 |
| 数据安全 | 4、8、14、15 | 测试覆盖单来源保护、回收站释放绑定、保留原盘号与时间、合并拆分、重刮和清空元数据。删除前复查，取消、导出失败或预览后数据变化均中止。 |
| 数据恢复 | 10、12、14、16–19 | 测试覆盖旧库升级、30 天回收站、旧草稿和旧预览隔离、同 ID 冲突、同文不同 ID、已知缺失与新缺失、忽略 CD2 目录、桌面到服务端再回桌面的备份恢复。桌面实测草稿、JSON 混合预览和导入。 |
| 多设备 | 7、10 | 两个配对进程验证草稿未共享、正式保存共享、旧编辑冲突、查看最新版、另存副本、收藏、删除与恢复。HTTP 测试另核对设备撤权。未覆盖两台物理电脑间的网络。 |
| 隐私 | — | Web 与 Jellyfin 响应测试检查笔记、笔记专属词和计数。防窥、缓存、取消、网络预览关停和 Markdown 图片占位有专门测试。 |
| 性能 | — | 本机与回环远程资料库各 10 万条笔记，单片 1,000 个标记，见[性能对照](#性能对照)。未模拟外部网络延迟。 |
| 平台 | — | macOS arm64 的自动和 CPU 模式、Linux arm64 的 X11 虚拟桌面 CPU 模式，均覆盖本机与远程资料库、展开与全屏。Windows 与 Linux 实体桌面未验证。 |
| 界面 | — | 经典浅色、经典石墨、玻璃夜色、玻璃日间，常规与 1000 × 700 窗口。实测 Chromium 拼音合成并提交中文、输入时快捷键让行、键盘浏览标记轨、用键盘筛选标签并收藏、关闭筛选与编辑器后焦点返回。系统中文输入法候选窗及所有入口的纯键盘操作待人工复核。 |

## 性能对照

[压力脚本](../../scripts/video-notes-performance.mjs)在单一媒体库为 100 部影片分别写入 1,000 条笔记。第一部是 1,000 个盘内标记，起点相隔 29 毫秒，时间段长度 900 毫秒。另 99 部混合影片与片段笔记。第 101 部用同一视频的硬链接作无标记对照。视频为 30 秒的 H.264、1280 × 720、30 fps 合成画面。

下表的四组测试均在上述 Mac 上运行。远程组从配对的桌面进程经回环 HTTPS 访问独立 Node 宿主，预览和播放通过网络读取。GPU 组自动选择 VideoToolbox，CPU 组使用软件解码。查询经过桌面 API，取 5 次的中位数。界面操作各取一次，首屏指点击「笔记」至 50 行已渲染，此前已执行查询采样。搜索显示耗时包括 250 毫秒输入防抖。单位为毫秒。

| 项目 | 本机 GPU | 本机 CPU | 远程 GPU | 远程 CPU |
| --- | ---: | ---: | ---: | ---: |
| 首、次、末页查询，50 条一页 | 26.7 / 26.0 / 48.9 | 25.9 / 25.9 / 49.8 | 28.3 / 27.5 / 51.9 | 31.2 / 27.0 / 51.5 |
| 搜索正文，命中 100 条 | 67.6 | 68.3 | 69.4 | 69.0 |
| 全局搜索标签，命中 25,000 条 | 110.8 | 111.0 | 119.3 | 111.3 |
| 按库、按标签筛选 | 50.8 / 62.0 | 51.0 / 63.5 | 52.5 / 65.2 | 51.9 / 64.5 |
| 按影片、按时长排序 | 55.8 / 53.5 | 54.7 / 52.3 | 57.5 / 55.4 | 56.8 / 55.6 |
| 单盘标记首批 200 条 | 2.0 | 2.1 | 3.2 | 3.1 |
| 界面首屏、下一页、搜索显示 | 90.1 / 86.8 / 372.7 | 91.1 / 86.7 / 386.7 | 91.5 / 108.9 / 375.0 | 106.2 / 110.4 / 373.9 |
| 缩略图清缓存后首次、命中缓存 | 193.9 / 1.9 | 188.1 / 1.9 | 862.1 / 4.7 | 830.0 / 4.9 |
| 列表滚动 60 帧、面板打开 120 帧的帧间隔 P95 | 18.0 / 18.2 | 18.4 / 18.1 | 18.3 / 18.4 | 18.4 / 18.4 |
| Shift 拖动 30 步至编辑器显示、点击密集标记至选择框出现 | 529.6 / 29.2 | 542.9 / 25.7 | 535.9 / 22.8 | 564.9 / 30.5 |
| 无结果全局搜索、同时读取播放状态 | 163.9 / 0.5 | 225.8 / 0.3 | 222.8 / 1.6 | 239.3 / 0.5 |
| 标签计数、同时读取播放状态 | 69.3 / 0.8 | 82.0 / 0.5 | 73.3 / 0.5 | 102.9 / 0.6 |

四组首屏显示 50 条用了 90.1–106.2 毫秒。缩略图首次读取的差异较大，远程组为 830.0–862.1 毫秒，本机组为 188.1–193.9 毫秒。命中本机缓存后，远程组为 4.7–4.9 毫秒。此处每组只取一张缩略图，未衡量整屏网格加载时间。

播放顺序为先空轨再密集标记。每项播放到约第 5 秒，观察播放器掉帧计数，并另外测量 180 次渲染进程动画帧间隔。拖动耗时含自动化分步移动，不能当作单次输入延迟。工作集为 Electron 各进程的总和，可能重复计算共享内存，不含独立服务端进程。

| 路径 | 标记数 | 打开至播放，毫秒 | 帧间隔 P95 / 最大，毫秒 | 播放器掉帧 | 工作集 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 本机 GPU | 0 | 325.4 | 18.2 / 18.7 | 0 | 881.6 |
| 本机 GPU | 1,000 | 360.1 | 18.1 / 18.5 | 0 | 890.5 |
| 本机 CPU | 0 | 320.8 | 18.0 / 18.6 | 0 | 1,225.7 |
| 本机 CPU | 1,000 | 441.2 | 18.1 / 18.5 | 0 | 1,257.9 |
| 远程 GPU | 0 | 326.6 | 18.4 / 18.7 | 0 | 875.4 |
| 远程 GPU | 1,000 | 466.6 | 18.4 / 18.6 | 0 | 908.5 |
| 远程 CPU | 0 | 429.8 | 17.8 / 18.5 | 0 | 1,303.5 |
| 远程 CPU | 1,000 | 445.3 | 18.1 / 18.6 | 0 | 1,246.8 |

进入笔记中心前和完成搜索、取帧后，本机 GPU 组的工作集为 650.3 和 715.9 MiB，本机 CPU 组的工作集为 650.2 和 716.1 MiB，远程 GPU 组的工作集为 606.2 和 681.8 MiB，远程 CPU 组的工作集为 600.7 和 679.2 MiB。各段采样均未出现超过 50 毫秒的动画帧间隔。长片、高码率、持续运行和其他硬件上的表现仍需单独测量。

## 复测中修正的问题

- 早期构建中，本机全库搜索和标签统计曾分别阻塞播放状态读取约 183 和 69 毫秒。移入资料库读取工作线程后，本轮两种模式下同时读取播放状态耗时 0.3–0.8 毫秒。
- 全屏下取消封面预览后，macOS 有时在过渡结束时把指针移回屏幕顶部，原验收脚本点击已隐藏的控件并超时。现在[笔记和封面共用的测试辅助函数](../../scripts/playback-acceptance-support.mjs)用鼠标重新唤出控制栏，再点击可见的按钮。应用仍按原规则显隐。
- 单盘 1,000 条时，打开侧栏可能看不到当前命中项。现在打开或自动切页时滚动到当前项，主动翻页仍由用户决定。脚本在 6.5 秒处检查可见范围。
- Electron 传递异常时会丢失冲突代码。桌面脚本已能在旧稿提交失败后显示另一端的新正文，并把当前草稿另存为独立记录。
- 独立的播放返回、提示和设置测试页原来缺少查询客户端，挂载新版播放器会失败。现已使用实际的 QueryClientProvider，保留原有的返回、焦点与播放器交互断言。
- 保存等待期间的关闭和改写、窄窗口下排序与视图切换换行、全屏过渡期间控制栏隐藏均已复测。保存失败后保留草稿。连续导出和导入使用同一个成功提示位，避免多层提示遮挡后续操作。

## 检查结果与复现

| 范围 | 本次结果 |
| --- | --- |
| `npm test` | 退出码 0。含架构检查、ESLint、Stylelint、类型检查、打包与播放合同及备份夹具。最后的 Electron 测试进程共 5,429 项，通过 5,391 项，跳过 38 项，失败 0 项。 |
| `npm run desktop:build` | 通过，运行此构建进行界面与实播检查。 |
| `npm run test:ui` | 通过。Chrome 无头界面覆盖弹层、焦点、输入、全屏与展开设置、鼠标手势、字幕和任务中心。使用合成数据。 |
| 播放回归 | `npm run test:playback:build`、`npm run test:playback:remote:connection` 通过。macOS 的[进度预览](../../scripts/playback-seek-preview-acceptance.mjs)和[封面选帧](../../scripts/playback-cover-acceptance.mjs)在自动和强制 CPU 模式均通过。 |
| 远程播放兼容 | 在 macOS 上运行[远程媒体回归](../../scripts/playback-remote-acceptance.mjs)的 `--media-matrix` 场景。使用临时脚本将测试用户的播放音量设为 0，调整了临时目录的模块导入路径。H.264、HEVC、音轨切换、ASS 与 PGS 字幕像素检查通过。服务端发放 4 次播放授权，13 次 Range 请求均返回分段数据。未做主观听音或原生字幕选择器检查。 |
| 播放返回 | `npm run test:playback:navigation` 在 macOS、Linux 虚拟桌面各通过 5 轮。Linux 容器内使用 `--no-sandbox`。仅检查独立测试窗口和真实 Electron 历史记录，播放会话为合成数据。 |
| `npm run server:build`、`npm run server:smoke:node`、`npm run server:test` | 生产依赖闭包、隔离宿主运行、Range 和重启等通过。服务端两组测试共通过 94 项、跳过 6 项。跳过项包括真实挂载、mpv Range、Linux 文件写入故障注入和网络命名空间。 |
| `npm run server:smoke:backup` | 通过。使用独立 Linux arm64 容器、卷及桌面临时资料库验证双向备份，见下文。 |
| `npm run pages:test`、`npm run pages:build:offline`、`npm run pages:check` | 使用 Node 22.23.4，18 项测试通过，离线构建 29 页并检查 2,249 个本地引用。未验证线上下载或发布。 |
| `git diff --check`、`npm run check:encoding` | 通过。 |

先按[开发指南](../DEVELOPMENT.md)准备工作区依赖、桌面原生模块和可用的内置播放运行库，确保 FFmpeg 可用。以下为本次在 macOS 上从仓库根目录执行的命令。图形脚本需前台窗口，逐条执行。本机模式脚本使用隔离测试入口禁用本机钥匙串，远程配对需要系统凭据存储可用。

```sh
npm run server:build
npm run playback:native:build
npm run desktop:build
JAVDEX_ACCEPTANCE_NO_KEYCHAIN=1 node scripts/video-notes-acceptance.mjs --trace
JAVDEX_ACCEPTANCE_NO_KEYCHAIN=1 node scripts/video-notes-acceptance.mjs --javdex-cpu --trace
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-acceptance.mjs --remote --trace
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-acceptance.mjs --remote --javdex-cpu --trace
JAVDEX_ACCEPTANCE_NO_KEYCHAIN=1 node scripts/video-notes-performance.mjs
JAVDEX_ACCEPTANCE_NO_KEYCHAIN=1 node scripts/video-notes-performance.mjs --javdex-cpu
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-performance.mjs --remote
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-performance.mjs --remote --javdex-cpu
```

相关回归入口如下。

- 资料库与迁移见[笔记服务](../../packages/library/src/catalog/videoNoteService.test.ts)、[扫描](../../packages/library/src/scan/personalFiles.test.ts)和[备份恢复](../../packages/library/src/catalog/catalogBackup.test.ts)。
- 桌面端与网络见[本机后端和文件处理](../../apps/desktop/src/main/backends/local/localCatalogBackend.test.ts)、[可信设备与真实管理请求](../../apps/desktop/src/main/backends/remote/multiDevice.integration.test.ts)、[只读接口隔离](../../apps/desktop/src/main/web/jellyfin.test.ts)。
- 界面与实播见[笔记编辑和检索](../../apps/desktop/src/renderer/src/notes/VideoNoteEditor.test.tsx)、[播放器交互](../../apps/desktop/src/renderer/src/playback/PlaybackPanel.test.tsx)、[桌面播放入口](../../apps/desktop/src/main/player/desktopPlayback.test.ts)和[播放会话](../../apps/desktop/src/main/player/playbackSession.test.ts)。

## Linux 软件播放

- 使用 Colima 的独立临时 Linux arm64 容器，Debian 12.15、Node 22.24.0、Electron 44.9.3、libmpv 0.35.1、FFmpeg 5.1.9。Xvfb 提供 1680 × 1050 的 X11 桌面，Openbox 处理窗口与全屏，独立 D-Bus 会话和临时钥匙串用于配对。没有挂载日常资料库。
- 使用上表中的桌面 JavaScript 和服务端产物，在容器内执行 `npm ci`、`npm run setup:desktop`、`JAVDEX_MPV_PREFIX=/usr npm run playback:native:build`。原生组件使用对应的 Electron 头文件。开发入口固定查找 `out/linux-software-runtime/linux-x64`，在临时容器内将该路径链接到 `out/native-playback`。实际程序与组件均为 arm64，未构建 Linux x64 发布包。
- 以普通用户分别运行上面的两条 `--javdex-cpu` 桌面命令。两种资料库均通过，包括真实 H.264 播放、全屏编辑、远程双端冲突、片段连播、网格缩略图和键盘操作。截图与跟踪文件另存在 `out/playback-acceptance/notes-linux-arm64/`。原有的进度预览与手动选封面脚本也以 CPU 模式通过。
- 在同一容器运行笔记服务、扫描、备份、远程协作、本机后端、Web 与 Jellyfin、界面、播放、路由和工作线程等 13 个 Electron 测试文件。共 523 项，通过 522 项，跳过 1 项（需要 Windows 路径语义），失败 0 项。
- 另跑 [Linux 播放桥](../../apps/desktop/src/main/player/linuxPlaybackBridge.test.ts)、播放引擎、取帧、授权与流读取等测试，340 项全部通过。其中 14 项在 macOS 全量测试中因需 Linux 环境而跳过。验证了进程间通信、暂停与跳转、异常退出及超时恢复，未使用实体 GPU。
- 初次实测时，旧版系统 libmpv 对指定 RGBA 的取帧调用及包含插入位置的远程加载命令都返回参数错误。分别按[播放合同](../BUILTIN_PLAYBACK.md#视频笔记与临时回看)处理并复测。四张起点缩略图均能加载，脚本从真实界面采样「构图」的红蓝色条。远程 CD2 实播及返回原位置通过。
- 该环境验证的是软件解码与虚拟显示。Linux 物理 GPU、显示呈现、Wayland、正式运行库、独立安装包仍需相应环境。

## 双向容器备份

本机默认 Docker 端点未运行，使用现有 Colima 上下文（Docker Engine 29.5.2，Linux arm64）。在 `npm run server:build`、`npm run setup:desktop` 和 `npm run desktop:build` 后，用仓库根 Dockerfile 构建独立测试镜像，镜像 ID 为 `sha256:62bb18d49d6d3f582c4e4487d5884b7f6df32f791ed08adb964cac708b83e576`。通过 `JAVDEX_BACKUP_SMOKE_IMAGE` 指向该镜像，临时目录须能挂载进容器。

[桌面备份夹具](../../scripts/backup-host-fixture.ts)创建一条整片手记、一条 1,105–4,950 毫秒的「站台」片段及一条回收站记录，通过编译后的导出工作线程生成备份。[容器验收脚本](../../scripts/backup-docker-smoke.mjs)实际上传和恢复，通过管理 API 核对永久标识、整片手记正文、片段标签、原资源、位置和状态，在容器端收藏片段后再导出。桌面隔离库恢复后可按收藏找到相同 ID 的片段，影片笔记和回收站记录也保持原 ID。中断上传恢复、加密图片、来源目录映射、旧会话失效和重启检查同时通过。测试结束后容器及卷已清理。

当前会话未从仓库指定的 Cursor Cloud 环境启动，未运行其专用的 `npm run server:smoke`。安装包和独立机器验证未执行。后续按[服务端验收边界](../SERVER_MODE_NEXT_STEPS.md#验证入口与证据边界)和[首版清单](../VIDEO_NOTES_IMPLEMENTATION_PLAN.md#首版验收清单)核对候选版本。

## 提交前复核

同步 `dev` 的字幕修复（`13a748e3`）后，重新构建桌面端和服务端。下面的结果对应提交中的 `apps` 和 `packages`，两者的 Git 树标识分别为 `1ea70d1e5d05fdf23c3c7a2a51b36e49faa1ce14` 和 `2fe8c9af24f9044532b8e2552165e92b9c6cdad2`。前文保留较早工作树的测试结果。

- 即使解码器在第一段打开时立即报错，「返回原位置」也能恢复原盘、原位置和当时的暂停状态。单段、循环和队列均有回归测试。
- 本机可完整导出并重新导入超过 1 MiB 的单条笔记。远程仍按管理请求上限分批。JSON 导出会在替换目标文件前检查条目是否完整、标识是否重复。
- 「仅标记位置」与编辑器按相同规则识别全角空格等空白字符，正文原样保留。

| 复核范围 | 结果 |
| --- | --- |
| 根目录 `npm test` | 通过。最后一组 Electron 测试共 5,474 项，通过 5,436 项，跳过 38 项，失败 0 项。 |
| 桌面和 Web | `desktop:build`、`test:ui`、`test:playback:navigation`、`test:playback:remote:connection` 通过。文档站 18 项测试通过，离线构建 29 页，检查 2,255 个本地引用。 |
| 服务端和恢复 | `server:build`、`server:smoke:node` 和 `server:test` 通过，服务端测试通过 94 项、跳过 6 项。使用镜像 `sha256:6bc22c7e0cd92c0c0be16be70f0c9b0506a1f349fa6d2958c77434b4a51dbe3a` 复测 `server:smoke:backup`，双向备份恢复通过。 |
| Linux arm64 | 24 个有改动的测试文件及 12 个 Linux 和播放相关测试文件通过 851 项，跳过 1 项 Windows 路径测试。原生桥、DMA-BUF 布局及文件描述符传递检查通过。 |
| 安装包测试 | 基线上的测试按宿主架构选择安装包，在 Linux arm64 找不到对应产物。改用四组现有发布目标的合成样本，并验证架构不匹配时仍拒绝验收。单独重跑 `test:packaging`，macOS 和 Linux 各通过 101 项，跳过 3 项。未改动发布目标或实际安装包检查。 |

macOS 本机和远程资料库各以自动解码、强制 CPU 模式复测。Linux arm64 在 Xvfb 和 Openbox 中复测本机和远程软件解码。临时 GNOME 会话需先解锁测试钥匙串，安全凭据存储不可用时配对会中止。六组笔记实播均通过。另在 macOS 两种解码模式和 Linux 软件解码下分别通过进度预览和封面选帧检查。笔记验收各有 14 张截图和一份跟踪记录，位于 `out/playback-acceptance/notes-review/` 及 `notes-review-linux/`。这些结果不覆盖实体 Windows、Linux GPU、Wayland 或安装包实测。

按[性能对照](#性能对照)的样本和采样方式复测四组，首屏 50 行用时 93.8–103.0 毫秒。单盘 1,000 个标记播放时，四组均报告掉帧 0，180 帧采样中均未出现超过 50 毫秒的动画帧间隔。全库搜索或标签计数期间读取播放状态耗时 0.3–3.9 毫秒。回环远程组首次读取单张缩略图耗时 860.2–861.1 毫秒，命中本机缓存后为 4.6–5.0 毫秒。未测实际外网或长时间播放。

| 本轮构建 | SHA-256 |
| --- | --- |
| `out/main/index.js` | `a895cb7005c5e601c623256f380a09a0380340baee0af04b5e2d1fd28bc486be` |
| `out/main/catalogReadWorker.js` | `20218cb20b6d3cc2c5ee65cfb7edc54cc35442e765caa8eeb098f483d05c83c1` |
| `out/renderer/assets/index-DezrLW3i.js` | `f46b4d526f0d224b4ba68ef94dfbf64a2710d2de97b205846aee468b8b4c6a9e` |
| `out/server/index.js` | `8d2bf00bc3764fa336cc7535475e7057048270cf3e24220dcbb3a00b209f2ac5` |

预加载脚本、macOS 原生组件和 Linux 软件播放组件的摘要与首轮相同。
