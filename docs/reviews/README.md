# 发布与评审记录

本目录保留特定源码、日期、平台及检查范围的证据，不是当前开发待办。用户操作见文档站，发布流程见[发布规范](../VERSIONING_AND_RELEASE.md)。

## 开发版

[常驻播放栏与队列面板验证](playback-bar-verification.md)记录待播、停止、详情返回、片段临时编排、替换预加载和万级队列实测。

[桌面片段页开发验证](clips-page-verification.md)记录类型固定、永久删除、跨页选择、模式记忆和大列表连播的开发版实测。

[影片播放队列开发验证](video-playback-queue-2027-01-01.md)记录旧清单升级、跨库连播、设备隔离、备份往返、桌面交互与万部影片的实测结果。

[视频笔记增强开发验证](video-notes-enhancements-2027-01-01.md)记录 Schema 27、片段清单、截图、时间引用、动态预览、ZIP 与备份往返的检查和平台边界。

[视频笔记开发验证](video-notes-2027-01-01.md)记录 Schema 27 迁移、数据保护、macOS 和 Linux 虚拟桌面的本机与远程资料库操作、双向容器备份和 10 万条笔记的性能对照。

## 0.10.2

0.10.2 于 2026-12-27 正式发布。记录涵盖手工标签 NFO 导出、Schema 24 与 25 升级、代码审查、四平台构建和 macOS arm64 排队取消后的重跑、双架构容器、公开下载校验及旧版公钥验签。[正式版发布审计](v0.10.2-release-audit.md)

## 0.10.2 Beta

0.10.2-beta.2 于 2026-12-21 公开预发布。记录涵盖网络目录外挂字幕保存与恢复、四平台打包、双架构容器测试、镜像扫描及公开升级包验签。[Beta 2 发布审计](v0.10.2-beta.2-release-audit.md)

0.10.2-beta.1 于 2026-12-20 公开预发布。记录涵盖网络目录与混合库检视、下载后退出登录的修复、四平台打包、双架构镜像扫描和公开升级包验签。[Beta 1 发布审计](v0.10.2-beta.1-release-audit.md)

## 网络存储

[网络目录外挂字幕保存与恢复](network-subtitle-publication.md)记录受限 SSHFS、SMB、NFS 与本地盘的跨设备读回、播放和中断验收。

[SMB、NFS 网络目录回归](network-roots-smb-nfs.md)记录各协议的挂载、混合媒体库、断线恢复和原库升级实测。

[SSHFS 网络目录与原库转换回归](network-roots-sshfs.md)记录 0.10.1 镜像上的隔离实测、故障注入和未覆盖项。

## Jellyfin API

[Infuse Direct Mode 实机验收](jellyfin-infuse-direct-mode.md)记录桌面本地模式、独立服务端和 Jellyfin 对照实例的真机状态。

## 0.10.1 正式发布

0.10.1 于 2026-12-20 公开发布。记录涵盖从 0.10.0 与 Beta 1 升级、版本筛选与字幕保护、跨盘播放、四个桌面目标、服务端镜像和升级包验证。[0.10.1 发布审计](v0.10.1-release-audit.md)

## 0.10.1 Beta

0.10.1-beta.1 于 2026-12-15 公开预发布。记录涵盖以 0.10.0 为基线的检视、个人库清理保护、系统默认播放器下的 STRM 播放验证、macOS ARM64 打包重试和公开升级包验签。[Beta 1 发布审计](v0.10.1-beta.1-release-audit.md)

## 0.10.0 正式发布

0.10.0 于 2026-12-13 正式发布。记录涵盖以 0.9.4 为基线的检视、schema 22 到 23 的迁移、Windows 短路径测试修正、四平台桌面打包和双架构服务端验证。[发布审计](v0.10.0-release-audit.md)

## 0.9.5 Beta

0.9.5-beta.2 于 2026-12-12 发布。记录覆盖以 Beta 1 为基线的两轴检视、桌面与服务端验证、完整发布 CI、公开附件和服务镜像核验。 [Beta 2 发布审计](v0.9.5-beta.2-release-audit.md)

0.9.5-beta.1 于 2026-12-07 发布。记录覆盖以 0.9.4 为基线的两轴检视、STRM 本机实测、四平台打包、双架构服务端与公开附件核验。 [发布审计](v0.9.5-beta.1-release-audit.md)

## 0.9.4 正式发布

0.9.4 于 2026-12-05 正式发布。记录包括以 0.9.3 为基线的两轴检视、原卷升级、完整发布 CI、公开附件及下载入口。[发布审计](v0.9.4-release-audit.md)

## 0.9.4 Beta

0.9.4-beta.1 于 2026-11-28 发布。记录涵盖以 0.9.3 为基线的检视、schema 21 升级与备份回退验收、发布 CI 及公开附件核对。[发布审计](v0.9.4-beta.1-release-audit.md)

## 0.9.3 正式发布

0.9.3 于 2026-11-22 正式发布。记录包括相对 0.9.2 的检视、最近播放与刮削验收、正式发布 CI、公开附件和下载入口。[发布审计](v0.9.3-release-audit.md)

## 0.9.2 正式发布

0.9.2 于 2026-11-10 正式发布。下列记录覆盖以 0.9.1 为基线的检视、发布期间的 CI 修复、固定源码、十个公开附件及服务镜像。独立公开软件产物验收按要求未做。[发布审计](v0.9.2-release-audit.md) · [发布元数据](v0.9.2-release-evidence.json) · [发布准备检视](v0.9.2-release-preparation.md)

## 0.9.2 Beta

该 Beta 发布时的最新正式版为 0.9.1。相关记录覆盖首帧修复、完整发布 CI、十个公开附件和固定镜像身份。[发布审计](v0.9.2-beta.1-release-audit.md) · [发布元数据](v0.9.2-beta.1-release-evidence.json)

## 0.9.1 正式发布

相关记录覆盖以正式 0.9.0 为基线的两轴检视、修复、固定发行源码、完整四平台 CI、十个附件和镜像 HEAD。[发布审计](v0.9.1-release-audit.md) · [发布元数据](v0.9.1-release-evidence.json)

## 0.9.1 Beta

[0.9.1-beta.1 发布审计](v0.9.1-beta.1-release-audit.md)及[公开附件证据](v0.9.1-beta.1-release-evidence.json)记录原候选源码、复用的四平台产物、服务端接续验证、成功发布 CI 和实际附件摘要。该 Beta 发布时的最新正式版为 0.9.0；真机播放范围按审计与发布说明区分。

## 0.9.0 正式发布

0.9.0 首次正式发行见[原始发布审计](v0.9.0-release-audit.md)。随后经维护者明确授权，仅一次整套重建替换原始 0.9.0；当前公开版本的源码、运行库、完整 CI 和原资产归档见[Whisper Vulkan 迁移审计](whisper-vulkan-runtime-migration.md)及[发布元数据](whisper-vulkan-runtime-release-evidence.json)。原始审计中的源码和资产身份不代表替换后的版本。

两轮均按用户要求未做独立公开软件产物下载验收，不计为通过；正常源码、构建与发布 CI 仍保留。

## 三平台播放统一

[2026-11-07 Windows 首次播放初始化修复](windows-first-playback-initialization-2026-11-07.md)记录初始化与运行心跳分离、正常播放与有界故障恢复的新包实测；重启后首次播放留待用户验收。

[2026-11-07 Windows 运行库预加载](windows-playback-runtime-preload-2026-11-07.md)记录仅模块加载、首次播放进程接管、空闲内存及真实 GPU／CPU 原生输出验证；保留主进程互操作库同步加载和重启冷启动的验证边界。

[2026-11-07 Windows 互操作模块异步预加载](windows-interop-preload-2026-11-07.md)记录重启后剩余瓶颈、同进程 Worker 预加载、包内首播与 CPU 回退、退出边界及当前本地包摘要。

[2026-10-24 播放统一验证](playback-unification-2026-10-24.md)记录共用控制器、隔离宿主、色彩对齐和当前平台验收边界。

[2026-10-24 自动 CPU 回退审计](playback-fallback-audit-2026-10-24.md)记录 Deepin 25 虚拟机反馈后的三平台故障分支检查、本地修复和仍需真机验证的环境；不代表 Beta.1 附件已经更新。

[2026-10-24 图形启动保护](startup-graphics-recovery-2026-10-24.md)记录共用的单次软件重启、参数与单实例保护、真实 Electron 进程链及本机完整应用验收；Mac／Linux 桌面实机仍单独保留边界。

## 运行库独立发行

[Linux llama GPU 下载来源统一](runtime-linux-llama-migration-2026-10-24.md)记录剩余三个 Linux x64 原包镜像的独立发行、消费锁定和缓存复用验证。

[本地 AI 依赖留存与 macOS 按需下载](runtime-dependency-retention-2026-10-21.md)记录五个固定发行、原生与发布阶段的独立证据、公开附件检查及消费方验证；不代表 Javdex 0.9.0 安装包已更新。

## Linux 本地验证

[2026-10-25 播放复检与修复](linux-playback-recheck-2026-10-25.md)记录远程修复后的 Linux 包、冷启动误判、软件窗口显示、调度预算、ASAR 索引和真实画面回归；本地验收构建与完整发行配方分开记录。

[最终 AppImage 自动验收（2026-10-23）](linux-final-appimage-20261023.md)记录合并 Linux AI 运行库与 ANGLE 源码校验修复后的实际包身份、播放矩阵、故障回退及 4K60 性能边界。

[Linux AI GPU 验收](linux-local-ai-gpu-20261023.md)记录 CUDA/Vulkan 按需运行库、真实推理及平台边界。

[Linux 小尺寸纹理导入修复](linux-small-texture-2026-10-22.md)记录独立 EGL／ANGLE／Vulkan 对照与尺寸相关 modifier 选择修复。

[Linux 色彩与高分辨率验收](linux-color-load-2026-10-22.md)记录 CPU HDR 转 SDR 修复、参考色块、设备/缺库隔离及性能验证边界。

[Linux Electron 图片运行库修复](linux-sharp-runtime-2026-10-22.md)记录 12 项已有测试失败的同源崩溃、WASM 后端选择和本地验证边界。

[Linux 解码兼容性检查（2026-10-22）](linux-codec-compatibility-2026-10-22.md)记录当前本地 AppImage 的包内解码能力、真实画面矩阵与硬解缺口，不代表公开发行版或全部 Linux 环境。

## macOS 播放正式化

[CPU video 接入（2026-10-26）](macos-cpu-video-integration-2026-10-26.md)记录 Mac GPU／CPU 显示统一、缓冲区转移、不同资源归还条件，以及正常应用回归。

[video 消费者接入（2026-10-26）](macos-video-consumer-integration-2026-10-26.md)记录 Electron 44.9.3、Mac GPU 显示通路替换、正常应用回归及临时钥匙串隔离的验证边界。

[CPU 显示和自动回退（2026-10-24）](macos-cpu-fallback-2026-10-24.md)记录独立软件渲染、共用恢复调度，以及本机强制 CPU、禁用加速、图形故障、默认 GPU 和正常关闭检查。

[Canvas2D 正式化](macos-canvas-default-2026-10-23.md)记录正常构建／默认入口迁移、旧显示及候选清理、可恢复归档、安全／性能取舍与本地验证范围。代码采用不等于公开安装包或全部平台已验收。

## 其他历史证据

[Windows HDR 转 SDR 映射修复](windows-hdr-mapping-2026-10-24.md)记录 OpenGL 3.2/4.3 能力差异的复现、静态 BT.2390 策略、独立亮度参考与真实 Canvas/CPU 接管验证；不代表物理 HDR 输出或新安装包验收。

[Windows Canvas 默认播放与最终包验收](windows-canvas-default-2026-10-24.md)记录旧 HWND 显示/控件移除、正常 Canvas 与 CPU 接管、完整本机测试、新 EXE/ZIP 和对应源码身份；打包阶段的未提交快照与后续源码提交身份分别记录，不代表公开发布。

[Arc B390 Canvas 字幕修复（2026-10-24）](windows-arc-b390-canvas-fix-2026-10-24.md)记录纯 Intel 渲染设备上的 ASS／PGS GL 故障、OpenGL core context 修复、生产异常与真实 GPU 子进程退出的 CPU 恢复，以及修复版解压应用的播放矩阵和短时 4K60 复验；不扩大其他设备或正式安装包的验收范围。

[Windows 正式配方重建与体积对比](windows-release-recipe-size-2026-10-24.md)记录本机 Windows x64 新包与已发布 0.9.0 的尺寸差、Sharp 平台过滤、包内 CPU 回退与 UHD 770 混合配置验收，以及对应源码交付身份。

[Windows Canvas 本地接入](windows-canvas-implementation-2026-10-23.md)记录 D3D11 NT 生产端、共用帧传输及后续 Windows 11／RTX 4080 本机检查；当时默认仍为旧 HWND。[Windows CPU 兜底](windows-cpu-fallback-2026-10-24.md)记录软件渲染、故障恢复及取消 1080p 上限；[UHD 770 混合配置](windows-uhd770-hybrid-2026-10-24.md)区分 Intel 的 D3D／解码、NVIDIA 的 WGL 和真实跨设备失败后的 CPU 回退。完整 HDR、纯 Intel 显示、长播及正式安装包仍按各记录保留边界。[Windows 同步 API 调查](windows-canvas-api-2026-10-23.md)保留 Microsoft／Khronos 的句柄、互操作与完成条件。

[macOS 共享视频帧实验验证](macos-shared-texture-2026-10-23.md)保留正式化之前的真实窗口、控制、色彩和新旧短时对照；当时的启用／回滚入口已移出活动代码，性能证据不追溯改写。

- `v0.8.0-*` 与 `v0.9.0-beta.*` 对应各自发行，不能替代后续版本的结果。
- [Agent 迁移基线](agent-platform-baseline-2026-08-20.md)保留旧平台对照，不代表当前配置或固定不变的工具数量。
- [内置播放审查](builtin-playback-2026-10-03.md)、[实施记录](builtin-playback-implementation-2026-10.md)与[观看历史回归](viewing-history-2026-10.md)保留实际发现、修复和未覆盖范围。
- 其余 UI、HTTP 与构建专项记录按各自标题、日期和源码范围理解。删除已落地的准备清单或计划不删除实际发布与失败证据。

[Linux NVDEC / Intel VA-API 验证（2026-10-22）](linux-hardware-decode-2026-10-22.md)记录硬解构建、宿主驱动 ABI 修正及新包验收边界。

[Linux 画面自检与恢复验证（2026-10-22）](linux-display-probe-recovery-2026-10-22.md)记录 XWayland 微小纹理对照、硬解操作、自检与运行中故障恢复及新包验收边界。

- [Linux GPU helper 长播内存调查（2026-10-22）](linux-gpu-memory-2026-10-22.md)
