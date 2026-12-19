# 第三方说明

本文记录 Javdex 功能直接对接或随应用分发、且需要单独披露的第三方项目。各项目名称和商标归其权利人所有；列出项目不表示存在从属、合作或背书关系。

## 项目许可与历史声明

当前 Javdex 源码整体采用 GPL-3.0-or-later，完整许可见 [LICENSE](../LICENSE)，项目授权和无保证声明见 [NOTICE](../NOTICE)。此前按 MIT 发布的代码保留原版权及许可声明，原文见 [Javdex MIT 声明](../LICENSES/Javdex-MIT.txt)；既有版本的授权不追溯改写。

第三方代码、模型与图标仍按各自许可分发，不因 Javdex 采用 GPL 而改写其声明。官网图标声明保留在 `website/assets/LUCIDE-LICENSE.txt`、`website/assets/platforms/LICENSE.txt`，随桌面使用的模型声明保留在 `apps/desktop/src/renderer/public/models/LICENSE-APACHE-2.0.txt`。

桌面端“添加资源”按钮使用 Microsoft [Fluent System Icons 的 Link Add 24 Regular](https://github.com/microsoft/fluentui-system-icons/blob/main/assets/Link%20Add/SVG/ic_fluent_link_add_24_regular.svg)，颜色跟随界面主题，原许可见 [MIT 声明](../LICENSES/FluentUI-System-Icons-MIT.txt)。

## 内置播放运行库

Linux x86_64 AppImage 使用 [uruntime v0.8.1](https://github.com/VHSgunzo/uruntime/tree/v0.8.1) 的 SquashFS lite 静态运行时，MIT 原文见 [uruntime 声明](../LICENSES/uruntime-MIT.txt)。下载身份、上游提交和内嵌策略固定在 `build/linux-appimage-runtime.json`；包内 `resources/appimage-runtime.json` 记录配置后的摘要。原运行时内含上游固定的 squashfuse / unsquashfs 工具；其源构建入口分别见 [squashfuse-static v0.6.3.r2](https://github.com/VHSgunzo/squashfuse-static/tree/v0.6.3.r2) 与 [squashfs-tools-static v4.7.5.r2](https://github.com/VHSgunzo/squashfs-tools-static/tree/v4.7.5.r2)。运行时和工具按各自许可分发，不改变 Javdex 授权。

内置播放使用固定源码构建的 mpv 0.41.0 与 FFmpeg 9.0.2；[源码清单](../build/playback-sources.json) 将二者记录为 GPL-3.0-or-later，[构建配方](../scripts/playback-source-build.mjs) 显式启用 mpv GPL 及 FFmpeg GPL/version3 选项，不是本地 AI 工具所用的 LGPL FFmpeg 构建。实际输入、包内材料与验证合同见 [开发指南](DEVELOPMENT.md#固定源码构建与分发验证)。上游许可说明见 [mpv Copyright](https://github.com/mpv-player/mpv/blob/v0.41.0/Copyright) 与 [FFmpeg 官方说明](https://ffmpeg.org/legal.html)。

固定源码清单单独保留 FreeType、HarfBuzz、FriBidi、libass、libunibreak、libplacebo/fast_float/Vulkan headers、dav1d、zlib、Lua 及平台 TLS/字符转换依赖的版本、原始来源、摘要和许可文件。依赖静态嵌入 libmpv 时，原许可全文合并展示但不改写各项目许可；Node headers、Windows node-gyp 钩子及适用的 GCC runtime exception 声明一并保留。当前 SDK 固定为 Electron 43.8.1／Node headers 24.22.0，以源码清单为准；`build.json` 记录实际来源、构建选项、工具链与配方，`runtime.json` 绑定 `mpv` 和 `javdex-native` 两个二进制所有者。

应用 Resources 的 `native-playback/` 包含二进制、`licenses/libmpv.txt`、`licenses/javdex.txt`、`SOURCE-ACCESS.txt` 与分发清单。完整对应源码和配方独立交付为一个 `Javdex-Playback-Sources-<version>.tar.gz`，纳入 Release 的 `SHA256SUMS.txt`，不装入应用。总包按内容摘要去重四目标材料，保留原始上游归档、Javdex 原生源码、SDK headers、许可、构建和打包工具，以及六个最终安装产物的来源绑定；附 `restore.mjs`，可分别恢复 Windows x64、macOS x64／arm64、Linux x64 的原始材料。四份单平台源码包及 `.runtime.json`／`.installers.json` 回执保留为 CI 产物，不作为额外 Release 附件。具体恢复方法见 [开发指南](DEVELOPMENT.md#固定源码构建与分发验证)。

[历史源码与产物核验](reviews/v0.9.0-beta.3-release-audit.md) 保留公开总源码包、四目标恢复和六个安装产物来源核对的历史证据；当前 0.9.0 的正式发布及一次整套替换见 [发布记录](reviews/README.md)。该版本按用户要求未另做独立公开软件产物下载验收，不将 CI 或历史核验改记为该阶段通过。源码材料、签名与摘要校验不能替代逐版本许可复核。macOS 系统框架与 Linux 显示/字体/音频/GPU driver ABI 仍由宿主提供，不能据此省略解码依赖的源码材料。

## 容器更新管理器

容器更新管理器使用 node-semver 进行正式／预发布版本比较、node-tar 处理完整发行归档、Zod 校验更新合同。依赖采用各自上游许可，不改为 Javdex 项目许可；构建时从锁定安装复制其许可原文到管理入口的 `LICENSES/`，随镜像放在 `/opt/javdex-manager/LICENSES/`。当前锁定版本的 node-semver 为 ISC、node-tar 为 BlueOak-1.0.0、Zod 为 MIT；具体版权与授权以该目录原文为准。

## 云端服务品牌图标

AI 服务设置使用 LM Studio、DeepSeek、MiniMax、Ollama、OpenAI、OpenRouter、Moonshot、智谱、SiliconFlow 与 Anthropic 官网提供的品牌图标，随应用本地打包。原始来源和处理方式见 [图标来源清单](../apps/desktop/src/renderer/src/assets/providers/README.md)。图标及商标归各权利人所有，仅用于识别相应服务，不适用 Javdex 源码许可，也不表示合作或背书。

## node-gyp 延迟加载钩子

Windows 原生播放 addon 的 MSVC 构建复用已安装的 [node-gyp](https://github.com/nodejs/node-gyp) 中 `src/win_delay_load_hook.cc`，将 Electron 导出的 Node 符号解析到当前可执行文件；构建不修改上游源码。该钩子采用 MIT，原声明保留于 [node-gyp MIT 声明](../LICENSES/node-gyp-MIT.txt)，随项目许可材料打包。固定源码构建将实际使用的钩子、node-gyp 原许可、依赖锁文件和构建配方复制进 `sources/javdex-native.tar.gz`，随上述总源码包交付，并将许可合并到包内 `licenses/javdex.txt`。历史 CLANG64 本地构建使用仓库自身的宿主重定向钩子，具体构建路径见开发指南。

## 本地 AI 运行库

本地翻译提供腾讯的 Hy-MT3 7B Q4_K_M，以及 Hy-MT3-1.8B Q4_K_M 和 Q8_0 权重，均采用 Apache-2.0。安装和导出会附带许可及来源信息。[Hy-MT3 7B](https://huggingface.co/tencent/Hy-MT3-7B-GGUF) · [Hy-MT3-1.8B](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/blob/02969629feae5b30a9c084179517a5de188f8862/LICENSE.txt)

Windows x64、macOS 15+ arm64 和 Linux x64 的 Haas 字幕识别使用 [speech.cpp 0.12.0](https://github.com/nyosegawa/speech.cpp/tree/v0.12.0)（MIT）及 [Silero VAD v6.2 GGUF](https://huggingface.co/sakasegawa/Silero-VAD-GGUF)（MIT），从 [Javdex Runtime speech-0.12.0-r1](https://github.com/JavdexLabs/javdex-runtime/releases/tag/speech-0.12.0-r1) 下载。Windows 发行包含从固定 Whisper Vulkan 发行中提取的原版 Vulkan Loader 及其许可。[Haas-ja-v1.0](https://huggingface.co/third-intelligence/Haas-ja-v1.0) 的原始权重为 Apache-2.0，[GGUF 版本](https://huggingface.co/sakasegawa/Haas-ja-v1.0-GGUF)由 sakasegawa 转换。安装时随组件保留许可和来源信息。

- whisper.cpp b5130 与 llama.cpp b11435：MIT；原始上游包由 Javdex Runtime 固定镜像，下载地址、大小、SHA-256 见 [资产清单](../apps/desktop/src/main/services/localModels/runtimeManifest.ts)。各系统的资产独立，不能用 Windows ZIP 代替 POSIX 运行库。安装保留上游许可文件，模型许可与运行库许可分别记录。
- macOS Whisper b5130 及五目标 FFmpeg／ffprobe 8.1.3 由 [Javdex Runtime](https://github.com/JavdexLabs/javdex-runtime) 固定源码构建并按需下载，不再随主应用交付。FFmpeg 采用 LGPL-2.1-or-later 的静态最小音频构建，不启用 GPL／nonfree／自动探测外部编解码依赖；各目标附件同时提供对应源码及构建配方，包内保留许可和来源。主播放器的 GPL FFmpeg 9.0.2 保持独立。
- Silero VAD v6.2 小型辅助模型以原始字节镜像到运行库仓库，保留固定摘要与 MIT 声明；其他大模型继续使用固定 Hugging Face 来源。
- Windows 可选 CUDA 资产固定于同一 whisper／llama 发布版本，另含 NVIDIA CUDA Runtime／cuBLAS，不能以引擎的 MIT 许可覆盖这些 NVIDIA 组件；它们以原包字节经 Javdex Runtime 镜像按需下载，附 NVIDIA 条款，适用 [NVIDIA CUDA Toolkit EULA](https://docs.nvidia.com/cuda/archive/12.4.0/eula/index.html)。GPU 下载地址、大小及 SHA-256 见 `localModels/gpuManifest.ts`。
- Windows Whisper Vulkan 从 [Javdex Runtime 固定发行](https://github.com/JavdexLabs/javdex-runtime/releases/tag/whisper-b5130-r1) 按需取得，不随主安装包分发：引擎 MIT、Vulkan headers／loader Apache-2.0，ZIP 内附各自许可、来源与完整文件摘要。固定构建配方和开发材料移至该仓库；仓库自有构建脚本的 GPL 声明不替代第三方二进制许可。shaderc、glslang、SPIR-V 与 GCC 工具 DLL 只用于构建；GPU 驱动由系统提供，不进入运行库包。

运行库仓库保存原包、固定源码和配方，按引擎独立发布，不自动清理。播放器另归档四个平台从固定 Javdex 0.9.0 原安装包提取的真实运行库与对应源码总包，保留原安装包摘要、源码提交和 CI 来源；该归档不代表当前 Wayland 开发代码或新的 GUI／GPU 验收。

## Linux X11 ANGLE

Linux x64 包使用与 Electron 版本匹配的 ANGLE 源码和 Electron 上游补丁序列，另应用本仓库 `build/patches/angle-x11-vulkan-visual.patch`。固定版本及摘要见 `build/angle-runtime.json`，构建参数见 `build/angle-args.gn`。ANGLE 使用 BSD 风格许可，包内保留 `ANGLE-LICENSE.txt`。新构建的 `Javdex-ANGLE-Rebuild-*.tar.gz` 只交付固定上游与 depot_tools 提交、DEPS、检出依赖的版权／许可声明、补丁和构建配方，不再附完整源码树；`rebuild.json` 逐文件绑定这些材料，重建时按固定版本联网获取源码。ANGLE 自身的 BSD 许可不要求随二进制附完整源码；其他播放依赖的对应源码交付要求保持有效。旧 `Javdex-ANGLE-Sources-*.tar.gz` 完整归档继续保留并可恢复。Vulkan loader 沿用 Electron 包，GPU 驱动仍由宿主提供。

## MetaTube

连接与使用步骤见 [MetaTube 配置指南](METATUBE_SETUP.md)。

- 上游项目：[`metatube-community/metatube-sdk-go`](https://github.com/metatube-community/metatube-sdk-go)
- 许可：Apache License 2.0
- Javdex 集成：内置影片插件仅作为用户自建 `metatube-server` 的 REST 客户端。Javdex 不嵌入、下载、启动或分发 MetaTube Go 服务端、Provider 模块或数据库。
- 数据边界：用户配置服务端后，Javdex 才会向该地址发送影片番号并读取影片元数据。Token 保存在 Javdex 主进程的独立凭证文件中；MetaTube 原生 `/v1/images` 路由为公开路由，因此生成的封面和样张 URL 不携带 Token。
- 字段约定：MetaTube 的 `actors` 全部按女性演员导入；`label` 近似映射为 Javdex 的发行方。该语义差异同时在插件说明与设置界面披露。

Javdex 中的 MetaTube 适配代码为本项目实现；上述说明用于标明所对接 API、上游来源和许可边界。

## 图片处理

Sharp 0.35.5 使用 Apache-2.0；Linux Electron 采用官方 `@img/sharp-wasm32` 0.35.5（Apache-2.0、LGPL-3.0-or-later、MIT），包含 libvips 及图片编解码库，版本清单随包保留。后端选择补丁见 `scripts/patch-sharp-electron.mjs`。上游源码和构建入口见 [Sharp v0.35.5](https://github.com/lovell/sharp/tree/v0.35.5) 和 [sharp-libvips](https://github.com/lovell/sharp-libvips)；上游 [Electron/Linux 兼容性说明](https://sharp.pixelplumbing.com/install/#electron-and-linux) 记录 GLib 符号冲突。

Linux x64 文本 GPU 新增固定 llama.cpp b11435 官方发行及 CUDA 12.8 运行依赖，遵守 [CUDA 12.8.1 EULA](https://docs.nvidia.com/cuda/archive/12.8.1/eula/index.html)。Whisper Linux GPU r1 保留 MIT、Vulkan Headers 与 NVIDIA 许可；驱动 `libcuda.so.1`、Vulkan ICD 由宿主提供，不随包覆盖。实际发行及验证范围见 [Linux AI GPU 验收](reviews/linux-local-ai-gpu-20261023.md)。

## Windows ANGLE 播放接入

Electron 44 不再分发 EGL／GLES DLL。Windows 播放宿主从私有播放目录按绝对路径加载独立固定的 ANGLE：来源为官方 Electron 43.8.1 的两个 DLL，不运行旧 Electron。`build/windows-angle-runtime.json` 记录官方供应 ZIP、SHA-256、ANGLE 修订和上游／供应方源码摘要；上游及第三方许可保留在运行库的 `ANGLE-LICENSE.txt`。完全相同的第三方许可正文只保留一份，每个组件的记录引用完整正文；构建运行库的 `windows-angle.json` 记录原始声明摘要，构建和验证时逐字还原并核对供应方文件。消费端仍使用 Electron 44.9.3 内置 ANGLE，双方通过 D3D11 原生纹理互通。编译所需 EGL／KHR ABI 头文件固定于 `c5bf49e78850a5335a8fa2a7bfb53b559fbfc927`；每个文件保留上游版权／SPDX，包含 ANGLE BSD 和 Khronos Apache-2.0 声明。来源、逐文件摘要及完整许可证位于 `apps/desktop/src/main/player/native/vendor/angle/`，并进入 Windows 构建指纹和对应源码归档。固定 libmpv 额外保留 client 扩展查询兼容补丁及可选回读计时补丁，不修改其许可。
