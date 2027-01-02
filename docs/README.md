# 工程文档索引

公开使用说明以 [文档站源码](../website/src/content/docs) 为唯一正文来源；本目录维护开发合同、架构决策和验证记录。产品变化见 [CHANGELOG](../CHANGELOG.md)，领域术语见 [CONTEXT](../CONTEXT.md)。

## 当前开发合同

| 工作内容 | 入口 |
| --- | --- |
| 本地启动、测试与打包 | [开发指南](DEVELOPMENT.md) |
| 版本、签名与发布 | [发布规范](VERSIONING_AND_RELEASE.md) |
| UI 与交互 | [设计规范](UI_DESIGN_GUIDELINES.md)、[桌面界面模式与液态玻璃](DESKTOP_LIQUID_GLASS.md)、[组件契约](UI_COMPONENT_CONTRACTS.md)、[路由与共享返回](ROUTING_DESIGN.md) |
| 资料与媒体库 | [个人拍摄影片与封面计划](PERSONAL_VIDEO_PLAN.md)、[媒体库与播放版本首版](MEDIA_LIBRARY_FIRST_RELEASE.md)、[多媒体库设计](MULTI_LIBRARY_DESIGN.md)、[领域上下文](../CONTEXT.md) |
| 服务端与远程桌面 | [当前状态](SERVER_MODE_NEXT_STEPS.md)、[实现与合同](SERVER_MODE_CONTRACT_INVENTORY.md) |
| 内置播放与本地 AI | [内置播放](BUILTIN_PLAYBACK.md)、[Linux 兼容播放与改进计划](LINUX_COMPATIBLE_PLAYBACK.md)、[AI 字幕与本地推理](AI_SUBTITLES_IMPLEMENTATION.md)、[智能头像构图](SMART_AVATAR_CROP.md) |
| 刮削与 Agent | [插件格式](SCRAPER_PLUGIN_FORMAT.md)、[影片更新语义](VIDEO_SCRAPE_UPDATES.md)、[插件开发 Agent](PLUGIN_DEV_AGENT.md)、[外部清单导入](PLAYLIST_IMPORT.md) |
| 网页与文档站 | [局域网 Web](LAN_WEB.md)、[移动端规范](MOBILE_WEB_GUIDELINES.md)、[网站维护](../website/README.md) |
| 模型与第三方来源 | [云端模型目录](CLOUD_MODEL_CATALOG.md)、[第三方声明](THIRD_PARTY_NOTICES.md)、[来源依据](references/README.md) |
| Issue 与领域文档约定 | [Issue](agents/issue-tracker.md)、[标签](agents/triage-labels.md)、[领域文档](agents/domain.md) |

## 决策与证据

- [视频笔记首版设计](VIDEO_NOTES_DESIGN.md)记录已确认的笔记归属、播放标记、检索与清理规则。[实施与验收计划](VIDEO_NOTES_IMPLEMENTATION_PLAN.md)列出开发顺序、验收清单和实测要求。[开发验证记录](reviews/video-notes-2027-01-01.md)汇总已测范围和待验项目。
- [视频笔记增强设计](VIDEO_NOTES_ENHANCEMENTS.md)确定片段清单、手动截图附件、时间引用和动态预览的行为。[增强实施与验收计划](VIDEO_NOTES_ENHANCEMENTS_PLAN.md)列出六个阶段、验收场景与性能目标。[增强验证记录](reviews/video-notes-enhancements-2027-01-01.md)列出已测范围、复现命令和平台限制。
- [桌面片段页设计](CLIPS_PAGE_DESIGN.md)和[实施与验收计划](CLIPS_PAGE_PLAN.md)汇总本轮已确认的 78 项决定，开发版进度见[验证记录](reviews/clips-page-verification.md)。笔记入口、类型、删除和清单联动见该设计。后续队列改动见常驻底栏方案。[ADR-0044](adr/0044-keep-note-types-stable-and-delete-explicitly.md)说明类型固定与永久删除的边界。
- [影片与演员筛选、卡片播放和个人拍摄库分盘](LIBRARY_FILTERS_AND_PLAYBACK.md)说明组合筛选、快捷播放和分盘识别规则。
- [影片播放队列与连播设计](VIDEO_PLAYBACK_QUEUE.md)确定「正在播放」、来源更新、插播、随机与循环规则。[实施与验收计划](VIDEO_PLAYBACK_QUEUE_PLAN.md)列出七个阶段。[开发验证记录](reviews/video-playback-queue-2027-01-01.md)区分已验证的桌面、服务端和待补平台。
- [常驻底部播放栏与队列面板](PLAYBACK_BAR_DESIGN.md)已在桌面开发版实现，见[验证记录](reviews/playback-bar-verification.md)。[七阶段实施计划](PLAYBACK_BAR_PLAN.md)覆盖待播、统一面板、片段临时编排和导航清理。[ADR-0045](adr/0045-keep-queue-edits-local-to-playback.md)说明队列、播放会话与来源清单的边界。
- [从外部评分打开来源页](EXTERNAL_RATING_LINKS.md)说明评分跳转、链接维护与旧库升级规则。
- [在线字幕搜索与下载](ONLINE_SUBTITLES.md)说明桌面端的来源、匹配规则、保存行为和验收场景。
- [ADR](adr) 保存架构选择及其理由；现行实现以相应合同和代码为准。
- [媒体库类型与播放版本设计](MEDIA_LIBRARY_TYPES_AND_PLAYBACK_VERSIONS.md)记录已确认的扫描、影片归属、版本管理和播放规则，附[验收场景](MEDIA_LIBRARY_TYPES_AND_PLAYBACK_VERSIONS.md#验收场景)。首版的交付边界和验证记录见[实施计划](MEDIA_LIBRARY_FIRST_RELEASE.md)。
- [三平台播放统一方案](adr/0033-unify-desktop-playback-capabilities.md)已落地；各平台实测和未覆盖范围见[播放评审记录](reviews/README.md#三平台播放统一)，历史通过不自动覆盖后续改动。
- [Jellyfin API 兼容方案](JELLYFIN_WEB_COMPATIBILITY_DESIGN.md)记录首版范围、服务端接口和发布验收条件。Infuse 实机证据另见[实机验收记录](reviews/jellyfin-infuse-direct-mode.md)。
- [批量元数据翻译](BATCH_METADATA_TRANSLATION_DESIGN.md)记录后台任务、预览和应用的行为与验收场景。
- [发布与评审记录](reviews/README.md) 保存原始发布、0.9.0 整套替换、回归及来源证据，不将历史通过次数当作新版本结论。
- [性能工作索引](performance/README.md) 区分已实施批次、原始基准与仍未完成的工作；不能因文档清理关闭未验证项。
- [服务端历史](archive/server-mode/README.md)、[本地 AI 历史](archive/local-ai/implementation-and-validation-2026-10.md)及[播放平台历史](archive/playback/platform-validation-2026-10.md)只用于追溯，不是当前操作步骤。

## 维护规则

功能落地后，将仍有效的行为与约束并入对应合同或用户指南，删除重复的选型、执行步骤和完成清单；原文由 Git 历史保留。未完成的计划须明确剩余范围，不能批量改成“已完成”。

许可和固定来源、真实验收、失败及性能原始结果继续保留，并注明日期、源码和平台。公开文档、工程合同、ADR 与历史证据各自维护，不复制第二套产品说明；历史文档中的旧命令不构成继续执行、发布或覆盖资产的授权。
