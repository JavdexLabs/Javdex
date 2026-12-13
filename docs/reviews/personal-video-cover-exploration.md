# 个人拍摄影片自动截取封面调研

2026 年 12 月 12 日 · 可行性实验 · 后续接入范围见[首版说明](../MEDIA_LIBRARY_FIRST_RELEASE.md#个人拍摄库补封面)

本文保留三帧实验及当时的建议。后续的七个取帧位置、画质兜底、远程桌面代取帧和第二阶段手动选帧见[个人拍摄影片与封面计划](../PERSONAL_VIDEO_PLAN.md)。

**建议先支持桌面本地个人拍摄库。** 复用桌面内置的 libmpv，单独起一个无窗口进程，先试中间帧，必要时再试 20% 和 80%。三帧都不合格就保留占位图。让用户在入库前开启「自动补封面」，对已有影片单独提供「补齐缺失封面」。这样清除封面或更换默认版本后，普通重扫不会擅自换图。

## 取帧实测

本机安装的 macOS 版 Javdex 0.9.5-beta.2 带有 libmpv 0.41.0。实验程序通过 `@loader_path/libmpv.2.dylib` 链接到该安装包内的库，使用 Homebrew 的开发头文件编译。测试机是 Apple M4，Node 22.23.2，Sharp 0.35.5。FFmpeg 9.1 只用于合成测试素材。本次未运行 Javdex 主程序，未读取用户影片或资料库，未验证当前工作树重新打包后的原生运行库。

实验为每部片启动独立进程，使用 `vo=null`、软件解码、两个视频解码线程，关闭音频、字幕、脚本和用户配置。用百分比定位，等待播放重启事件，再用 [mpv 的 screenshot-raw video rgba](https://mpv.io/manual/stable/#screenshot-commands) 取内存帧。等比缩至最长边 1280 像素，小图不放大。Sharp 在最长边 192 像素的灰度图上判定质量，选中后输出质量 85 的 JPEG。无须显示播放窗口，实验没有使用主播放器的播放会话。

### 选帧效果

| 合成样片 | 固定取中间 | 按需补取 |
| --- | --- | --- |
| 10 秒横屏，开头黑场、中段模糊 | 5 秒处模糊 | 跳过 5 秒和 2 秒，取 8 秒，1280 × 720 |
| 同一视频带 90° 旋转标记 | 画面模糊 | 取 8 秒，720 × 1280，无需手工再旋转 |
| 6 秒竖屏，中段白场 | 白屏 | 取 1.2 秒，720 × 1280 |
| 6 秒横屏，中段加噪 | 有噪点 | 取约 1.21 秒，避开加噪段 |
| 0.4 秒竖屏、调暗片、正常长关键帧间隔片、4K HEVC | 可用 | 一次命中。短片输出 540 × 960，4K 输出 1280 × 720 |
| 全黑、全白、全程模糊 | 仍输出图片 | 三次都拒绝，保留占位图 |
| 损坏容器、仅有封面附图的音频 | 无有效视频画面 | 分别捕获打开失败和附图轨道，跳过 |

两轮独立运行，13 个合成输入的选中时点或跳过原因均一致。下列性能数据和读取量采用首轮记录。实验用亮度低于 12 或高于 243 的像素占比达到 90%、亮度标准差低于 15、四邻域拉普拉斯响应均方根低于 7 或绝对响应中位数达到 12 作为拒绝条件，满足任一即跳过。单按细节排序会把加噪帧排第一，该片的细节值从正常帧的 25.11、26.98 升到 32.71。加噪帧的绝对响应中位数为 16，加入噪声判断后才选回清晰帧。

以上阈值仅用于验证流程。真实夜景、细密纹理、字幕卡和运动画面可能误判，抽样也可能错过最佳瞬间。下一步需要一组获准使用的真实素材，按人工接受率、误拒率和是否需要手工换图验证。短片用解码器的百分比定位，避免直接依赖[扫描时取整的时长](../../packages/library/src/scan/videoDuration.ts)。

### 耗时

每组预热后轮换执行 5 次，表内为中位数，单位毫秒。包含启动子进程、定位、解码、缩放、传输、质量检查与有选中帧时的 JPEG 编码。不含排队、资料库写入或扫描。固定中间帧会忽略质量判断结果，三帧择优会在合格帧中选择细节值最高的一帧，按需补取找到合格帧就停止。

| 本机合成样片 | 固定中间帧 | 三帧择优 | 按需补取 |
| --- | ---: | ---: | ---: |
| H.264，1080p，长关键帧间隔 | 200 | 315 | 202 |
| HEVC，4K | 334 | 546 | 337 |
| 竖屏，中段白场 | 38 | 108 | 76 |
| 横屏，开头黑场、中段模糊 | 41 | 128 | 128 |
| 0.4 秒竖屏 | 29 | 62 | 31 |

按需策略的主要收益来自第一次命中。需要连试三次的素材，耗时接近三帧择优。短片和长关键帧间隔素材的成本差距明显，不能用统一的每千部耗时估算真实媒体库。

### 远程读取成本

把 5 秒 HEVC 样片循环封装成 60 秒、142.08 MiB 的 MP4，索引置前。通过本机回环 HTTP 服务提供 Range 读取。每组 5 次，统计服务端送进响应管道的文件字节总量中位数。包括中止请求时可能丢弃的缓冲数据，不能等同于客户端实际收到的网络流量。

| 预读设置 | 仅取 50% | 强制按 50%、20%、80% 取三次 |
| --- | ---: | ---: |
| 实验进程默认缓存 | 68.66 MiB | 139.98 MiB |
| 关闭缓存，预读秒数为 0，解复用缓存上限设为 1 MiB | 2.28 MiB | 18.84 MiB |

限制预读显著减少了该样片的读取量。解复用缓存上限无法限制累计读取量。未测试真实 NAS、弱网、[Javdex 临时播放授权](../../packages/library/src/catalog/catalogPlay.ts)或鉴权失效。服务端独立扫描优先考虑在文件所在宿主取帧。桌面代取涉及网络预算、授权到期和回传写入，建议先保留为手动操作的备选方向。

## 建议产品规则

1. **只给新建个人拍摄影片补空。** 开关按库控制，建议默认关闭，开启时提示封面在有访问权的浏览端也会可见。已有库用一次性批量补齐，预览数量且可取消。沿用[首版](../MEDIA_LIBRARY_FIRST_RELEASE.md)的资源归属，按影片 ID 去重，一部影片只有一张封面。
2. **尊重本地资料和用户选择。** 在[扫描与本地资料导入](../../packages/library/src/scan/scanner.ts)提交后入队。[待确认文件](../../packages/library/src/scan/personalFiles.ts)在确认新建后才有影片 ID，目前确认流程只带入 NFO 标题，接入时须先补上[相邻图片与 NFO 封面处理](../../packages/library/src/nfo/localNfoSourceAdapter.ts)。资料导入尚未完成、封面有引用、用户已清除或编辑中途更换封面均不得自动写入。只在新建事件触发自动任务，无须为每次重扫维护「禁止补图」状态。
3. **只读默认版本的本地首盘。** 沿用[版本模型](../../packages/contracts/src/playbackVersions.ts)。单文件可用。缺首盘、离线、文件缺失、已标记 VR、STRM 和外部链接都跳过。缺首盘不能直接取最小现有盘号。HDR 未验证，暂跳过能识别的 HDR。手工换图可在后续开放指定文件和时间点。保留原始宽高比，避免横屏截帧在竖卡被裁掉主体。当前[桌面卡片](../../apps/desktop/src/renderer/src/components/PosterCard.module.css)和 [Web 卡片](../../apps/web/src/WebVideoCard.module.css)都有靠右裁图逻辑，个人影片宜改为居中，需实测两端。
4. **排队与回写分离。** [扫描完成](../../packages/library/src/scan/scanCoordinator.ts)后后台串行执行，播放优先。单片超时、取消、损坏或进程退出都不改变扫描结果，报告跳过原因。按[根目录物理身份](../adr/0024-preserve-media-library-root-identity-continuity.md)核验普通文件，限制解码器输入，禁止外链、播放列表和网络访问，不在日志记录原始路径。解码前和回写前复核影片版本号、库、默认资源、文件大小、修改时间和封面引用。过期结果直接丢弃。
5. **保存为普通影片封面。** 只保存最终图，候选帧留在内存，不往原片目录写文件。复用 [MediaAssetStore](../../packages/library/src/mediaAssetStore.ts)、[现有封面写入与版本检查](../../packages/library/src/catalog/catalogImageApply.ts)和[资源补偿规则](../adr/0006-media-asset-store-boundary.md)，写入 `videos.cover_path`。补空遵守[引用判定](../adr/0018-inspect-images-only-on-write.md)，不在列表查询时探盘。现有 [Web](../../packages/http/src/catalog.ts)、[Jellyfin](../../packages/http/src/jellyfin/catalogQuery.ts) 和[备份](../../packages/library/src/catalog/catalogSnapshot.ts)会使用这张图。若要保证截帧仅桌面可见，需另设私有缓存并控制导出，不能直接复用该字段。

## 落地复杂度

| 范围 | 复杂度 | 主要工作 |
| --- | --- | --- |
| 桌面单片取帧 | 中 | 新增隔离进程，复用已有 libmpv，三平台要各自验证原生加载、打包与超时退出 |
| 扫描后补图、手动批量补齐 | 中 | 接入两条入库路径，处理已有封面优先、任务取消、并发编辑和删除 |
| 远程库由桌面代取 | 中高 | 临时授权、读取上限、断线、任务归属、图片回传 |
| 服务端独立补图 | 高 | 另行提供可维护的解码工具，验证镜像与升级、平台覆盖、资源限制 |

实验只验证了首行中的 macOS 取帧路径。建议先完成桌面本地库的单片和批量验收，再决定是否需要服务端独立解码。优先验证的冲突场景包括取帧时手工上传后又清除、取帧时删除影片或换盘、同片分盘重复入队、取消扫描、离线盘重新挂载、仅附图音频、受限资源和已加密资料库。

## 现有运行时能否直接截帧

| 执行位置 | 可用能力与缺口 |
| --- | --- |
| 桌面按需下载的字幕工具 | [发行清单](../../apps/desktop/src/main/services/localModels/runtimeDistributions.json)锁定的 FFmpeg 8.1.3-r1 虽包含 FFmpeg 和 FFprobe，但[实际构建配方](https://github.com/JavdexLabs/javdex-runtime/blob/82d60bdf45c78141ea787f429ddc24fdd96298cc/scripts/ffmpeg-build.mjs#L37-L38)仅开启 PCM 音频编码和 WAV 输出。要用命令行直接输出图片，需另行提供支持图片编码、输出和所需滤镜的构建。 |
| 桌面内置播放 | [通用构建](../../scripts/playback-source-build.mjs)和 [Windows 构建](../../scripts/build-windows-playback-libraries.mjs)打开了 PNG、MJPEG 编码，但用 `--disable-programs` 关闭命令行程序。复用原生库提取静帧还需提供独立调用入口。 |
| 服务端 | [服务端镜像](../../Dockerfile)未安装 FFmpeg，[服务端依赖](../../apps/server/package.json)中有 Sharp。现有[播放合同](../BUILTIN_PLAYBACK.md)由桌面解码本地或远程原片。若希望桌面退出后服务端仍能自动补图，须另行提供服务端解码能力，评估资源占用和分发。 |

## 备选方案 · 服务端独立 FFmpeg 的取帧边界

- **选择视频轨**。用 FFprobe 的 `-select_streams V:0` 和 FFmpeg 的 `-map 0:V:0` 指向第一条普通视频流。大写 `V` 排除内嵌封面和缩略图。仅有附图时应跳过。[FFprobe 选流](https://ffmpeg.org/ffprobe.html#Main-options)和 [FFmpeg 流选择符](https://ffmpeg.org/ffmpeg.html#Stream-specifiers)
- **控制解码量**。将 `-ss` 放在 `-i` 前，配合 `-frames:v 1` 输出单帧。默认精确寻址会从较早的可寻址点解码到目标位置，长关键帧间隔仍有成本。可经 `image2pipe` 将图片交给应用，限制输出字节数和超时。[寻址说明](https://ffmpeg.org/ffmpeg.html#Main-options)和 [image2pipe](https://ffmpeg.org/ffmpeg-formats.html#image2_002c-image2pipe)
- **区分代表性和清晰度**。`thumbnail` 在连续的一批帧里选择色彩直方图接近平均值的画面。如果样本都在黑场或片头，它无法据此找到后面的清晰场景。可把分散采样与亮度、清晰度筛选单独比较。[滤镜说明](https://ffmpeg.org/ffmpeg-filters.html#thumbnail)和 [选帧源码](https://ffmpeg.org/doxygen/8.0/vf__thumbnail_8c_source.html#l00116)
- **保留显示方向和比例**。转码时默认按旋转元数据处理，避免再次旋转。支持 `scale` 的 `reset_sar=1` 时，可配合等比缩放输出方形像素。HDR 转 SDR 还需验证色彩转换，`tonemap` 要求线性光输入。[自动旋转](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options)、[缩放](https://ffmpeg.org/ffmpeg-filters.html#scale)和 [色调映射](https://ffmpeg.org/ffmpeg-filters.html#tonemap)
- **限制输入范围**。本机文件探测、取帧都可用输入选项 `-protocol_whitelist file` 禁用网络协议，配合 `-format_whitelist` 限定允许的容器，排除播放列表和外部引用格式。协议限制只能控制协议，应用仍要核对媒体库根目录、实际源路径和资源身份。[协议选项](https://ffmpeg.org/ffmpeg-protocols.html#Protocol-Options)、[解复用选项](https://ffmpeg.org/ffmpeg-formats.html#Format-Options)和 [ADR-0024](../adr/0024-preserve-media-library-root-identity-continuity.md)
