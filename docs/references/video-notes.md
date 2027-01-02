# 视频笔记调研

**建议 Javdex 先让用户一键记下位置，事后补写文字，再从搜索结果直接回看。** 例如，在原版 CD2 的 `02:15` 和 `18:40` 分别记下“转场到车站”和“转场到夜景”。以后搜“转场”，应该看到两条带原文和时间的结果。即使默认播放版本已换成单文件版，也能点其中一条回到原版 CD2 的对应位置。

核查于 2026-12-31（UTC）。对照 9 个媒体库与播放器案例，另看 4 个审片、学习和笔记工具。依据官方资料和固定版本源码，未做客户端实测。Javdex 部分以仓库 `c9343de0` 为准，示例与建议供产品讨论。

## 观看时怎么记，过后怎么找

想记“哪部片值得重看”，可以在影片详情写**整片备注**。想找“哪个镜头出现过这句对白”，可以记**时间点**。想把几段转场连着看，还需要给每个**片段**标明结束时间。

| 产品 | 怎样记录 | 怎样找回 |
| --- | --- | --- |
| Eagle | 在进度条选位置，点“添加笔记”或按 `N`，输入文字后保存。可给整个文件加标签，特定画面用时间点笔记。[播放器](https://cn.eagle.cool/support/article/video-player) · [标签与笔记的区别](https://cn.eagle.cool/support/article/can-i-add-tags-to-specific-frames-or-scenes-in-a-video-in-eagle) | 在“标注”筛选器输入笔记关键词，找到相关视频文件。[视频笔记帮助](https://cn.eagle.cool/support/article/video-notes)未说明同一视频命中多条时如何选取落点。 |
| GoonHub | 播放时按 `M` 切到标记页签，先保存当前时刻，再把光标放进名称框。名称可空。[键盘处理](https://github.com/gglafrance/GoonHub/blob/b5669adb2bf9857887f1deeec52bdfeb233170ca/web/app/pages/watch/%5Bid%5D.vue#L245-L265) · [保存与编辑](https://github.com/gglafrance/GoonHub/blob/b5669adb2bf9857887f1deeec52bdfeb233170ca/web/app/components/watch/Markers.vue#L136-L170) | 跨片平铺浏览或按名称分组，点标记回到原片对应时间。[标记库](https://github.com/gglafrance/GoonHub/blob/b5669adb2bf9857887f1deeec52bdfeb233170ca/README.md?plain=1#L82-L93)可显示静态图或循环预览。服务端先写入用户和视频对应的标记，后续取图失败不撤销标记。[保存顺序](https://github.com/gglafrance/GoonHub/blob/b5669adb2bf9857887f1deeec52bdfeb233170ca/internal/core/marker_service.go#L178-L218) |
| Stash 0.32.1 | 一条标记可记时刻或区间，需选主标签，标题可留空。 | 跨片逐条检索标记。片内可跳到标记起点，也可循环播放区间。[操作与源码见下节](#stash-的标记如何跨影片检索) |
| MediaChips 4.0.1 | 库内视频在非裁剪模式下，[双击时间轴可在该处新建，双击标记可编辑](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/CHANGELOG.md?plain=1#L1480-L1485)。终点可选。文字和图标可共存，选择标签型标记会清空这两项。[保存字段](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/src/utils/markAdding.ts#L109-L150) | 标记卡可[从起点播放](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/src/components/items/ItemMarker.vue#L244-L270)。可按[标记文字、片名、文件名或标签名](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/api/services/markItemsSql.ts#L70-L83)搜索，在[标记页](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/api/services/markItemsSql.ts#L114-L159)筛出带终点的标记，选中后[连播或导出](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/src/pages/PageMarkers.vue#L964-L1016)。 |
| Jellyfin Enhanced 插件 | 按 `B` 或点书签按钮，打开表单时就锁定时间，可填短名称，再点确认。个人书签保存在服务器。[Smart Bookmarks](https://n00bcodr.github.io/Jellyfin-Enhanced/latest/enhanced/enhanced-features/#smart-bookmarks) | 在时间轴点标记，或进入全库书签页，按电影、剧集等分组，从时间码起播。可改时间和名称。[书签操作](https://github.com/n00bcodr/Jellyfin-Enhanced/blob/66028ae96b59c169b3cbfbe29ea7d8ae40a6b580/docs/enhanced/enhanced-features.md?plain=1#L267-L278) |
| [VLC for Android 3.7.2](https://download.videolan.org/videolan/vlc-android/3.7.2/) | 在[播放器](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/gui/video/VideoPlayerActivity.kt#L1489-L1508)的书签面板点添加，或用[快捷键 `B`](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/gui/helpers/PlayerKeyListenerDelegate.kt#L138-L141)。先用当前播放时间生成[默认名称](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/viewmodels/BookmarkModel.kt#L113-L137)，之后可在[条目菜单](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/gui/helpers/BookmarkListDelegate.kt#L155-L178)改名或删除。 | [书签面板](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/gui/helpers/BookmarkListDelegate.kt#L76-L124)支持点选，也能跳到上一条或下一条。5 秒内[连续切换](https://github.com/videolan/vlc-android/blob/e5740f713d995f6c8e7d92e64134abc3a3b6987d/application/vlc-android/src/org/videolan/vlc/viewmodels/BookmarkModel.kt#L140-L209)时优先从上次选中的书签起算。跳到第三条后即使又播了一秒，再按“上一条”仍能回第二条。 |
| [Kodi 21.3](https://github.com/xbmc/xbmc/releases/tag/21.3-Omega) | 从[播放浮层](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/addons/skin.estuary/xml/VideoOSD.xml#L186-L192)创建书签，记录当前整秒和播放器状态。取缩略图失败仍尝试[保存位置](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/video/dialogs/GUIDialogVideoBookmarks.cpp#L392-L461)。 | [书签窗口](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/video/dialogs/GUIDialogVideoBookmarks.cpp#L238-L313)将手动书签、分集起点和内嵌章节按时间混排，显示时间与可用缩略图。分别按[时间或章节号跳转](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/video/dialogs/GUIDialogVideoBookmarks.cpp#L358-L376)。 |
| tinyMediaManager | 电影、剧集和单集都有独立的[自定义备注字段](https://www.tinymediamanager.org/blog/version-3-0-5/)，可在[批量编辑器的专家模式](https://www.tinymediamanager.org/blog/bulk-editor-expert-mode/)中修改电影备注。 | 从详情查看。5.3.5 起也能在电影列表中添加[自定义列](https://www.tinymediamanager.org/blog/custom-table-columns/)，用 `${movie.note}` 直接显示备注。 |
| Plex | [用户影评](https://support.plex.tv/articles/user-reviews/)从影片详情进入，每个条目每人限写一篇，可标剧透。 | 在详情或个人资料中查看。影评不保存在本地媒体服务器上，修改分享范围会影响所有影评。给个人库已匹配的条目写影评需要开启[观看状态和评分同步](https://support.plex.tv/articles/sync-watch-state-and-ratings/)。 |

**同一个快捷键，保存时机不同。** 按 `B` 后，VLC for Android 已经发起保存，Jellyfin Enhanced 此时只锁定了时间，还要确认。前者方便连续标记，后者便于落笔前检查。要兼顾两者，可以先保存时间，再提示补写或撤销。

**还要看清空操作会删掉什么。** Kodi 的[存储规则](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/video/VideoDatabase.cpp#L3481-L3507)区分了手动书签与续播点。续播点按文件更新，普通书签可有多条。播放器状态相同且时间相差不超过半秒时，才复用旧书签。[自动更新续播点](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/utils/SaveFileStateJob.cpp#L129-L138)不会覆盖手动书签，但该版本书签窗口的[全部清空](https://github.com/xbmc/xbmc/blob/a3a448d26b8d560a65655dab2cd122994dc4e146/xbmc/video/dialogs/GUIDialogVideoBookmarks.cpp#L378-L389)会同时删除当前文件的普通书签、续播点和分集书签。

## Stash 的标记如何跨影片检索

以下核对 [Stash v0.32.1](https://github.com/stashapp/stash/releases/tag/v0.32.1) 的内置界面和接口。一个[场景可以关联多个文件](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/graphql/schema/types/scene.graphql#L58-L75)，标记归场景。这个区别会影响多版本影片的回放。

- 在场景页用[快捷键](https://docs.stashapp.cc/in-app-manual/keyboardshortcuts/) `K` 切到标记页签，再按 `N` 打开[新建表单](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneDetails/SceneMarkerForm.tsx#L47-L99)。**起点取当前播放位置**，四舍五入到整秒，结束时间默认留空。已启用 A/B 循环并选好范围时，两端可直接带入表单。
- [标记接口](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/graphql/schema/types/scene-marker.graphql#L1-L31)支持小数秒起止时间。**主标签必填，标题可以留空**，还能添加其他标签。接口里用于文字描述的字段是标题，没有独立的笔记正文。未填标题时，[显示名称](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/core/markers.ts#L7-L17)会回退到主标签名。
- 片内的[标记面板](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneDetails/PrimaryTags.tsx#L22-L86)按主标签分组，[跳转与循环](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneDetails/Scene.tsx#L346-L392)是两个独立操作。点标题跳到起点，有终点且开启 A/B 控件时才显示“Loop”按钮，用于循环该区间。[进度条](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/ScenePlayer/ScenePlayer.tsx#L784-L806)在非移动端可区分点与区间，[重叠区间分层显示](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/ScenePlayer/markers.ts#L177-L206)。移动端或关闭区间显示时，只显示起点。
- 依次按 `G`、`K` [进入全局标记页](https://docs.stashapp.cc/in-app-manual/keyboardshortcuts/)，用[网格或墙视图](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneMarkerList.tsx#L51-L83)**跨影片逐条浏览标记**。[关键词查询](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/pkg/sqlite/scene_marker.go#L309-L325)匹配标记标题、场景标题和主标签名。点[标记卡片](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneMarkerCard.tsx#L151-L187)会用[场景 ID 与起始秒数](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/utils/navigation.ts#L327-L334)打开原片。链接形如 `/scenes/42?t=83`，没有指定文件。
- [生成任务](https://docs.stashapp.cc/in-app-manual/tasks/#generated-content)可以为标记制作静态截图或视频预览。[预览时长](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/pkg/scene/generate/marker_preview.go#L22-L47)通常按区间长度计算，可设置上限。只有起点时默认生成 20 秒预览，不能用预览长度反推用户标记的范围。

**片头标记可能与续播冲突。** Stash [解析链接](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/Scenes/SceneDetails/Scene.tsx#L827-L835)时，未传时间和显式传入 `?t=0` 都得到零。[播放器初始化](https://github.com/stashapp/stash/blob/297623e8afe8b1e37c518da7c3996f899aaaa80a/ui/v2.5/src/components/ScenePlayer/ScenePlayer.tsx#L700-L725)在启用续播且进度有效时，会用旧进度替换这个零。这是源码中的初始化分支，实际回放还需实机验证。

## 换过文件，旧笔记还能不能用

原文件移动和换成另一剪辑都可能改变文件路径，只有后者可能需要重新校时。

- **MediaChips 先确认是否仍是原文件。** [重新定位提示](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/src/i18n/en.ts#L4889-L4902)说明，原文件移动后可保留卡片、分类和时间标记，内容不同则应另建条目。[更新记录](https://github.com/fupdec/MediaChips/blob/ea9ab33dd3a97efcdd3860c1b152b2dec4c601dc/CHANGELOG.md?plain=1#L70-L73)也要求先确认新位置再改路径。
- **Jellyfin Enhanced 尝试找回并允许校时。** 按[插件的匹配与修复规则](https://github.com/n00bcodr/Jellyfin-Enhanced/blob/66028ae96b59c169b3cbfbe29ea7d8ae40a6b580/docs/enhanced/enhanced-features.md?plain=1#L301-L315)，识别出同一条目换了文件时可自动迁移，沿用原时间。没有精确匹配的书签时，还可按 TMDB 或 TVDB ID 提示其他版本的标记。合并重复项后，仍带同步标识的副本可统一加减秒数。孤立书签可手选替代条目迁移，保存失败则保留原记录。

这里的个人书签来自插件。Jellyfin 官方的 [Media Segments](https://jellyfin.org/docs/general/server/metadata/media-segments/) 描述片头、片尾等有类型的区间，供客户端执行跳过等操作。

统一偏移适合片头增减 10 秒的情况。若只在影片中间删去一分钟，前半段的笔记不应移动，后半段要提前一分钟，被删画面上的笔记则已无对应位置。因此，仅凭同名、同番号或同一影片 ID 无法决定如何迁移。

## 需要写得更详细时

| 想完成的事 | 一手资料里的做法 | 对 Javdex 的借鉴 |
| --- | --- | --- |
| 在一篇笔记里串起多个时刻 | [Obsidian 的 Media Extended 插件](https://github.com/aidenlx/media-extended)支持本地视频，可在编辑器中[连续插入时间链接和截图](https://mx.aidenlx.site/docs/v4/tutorials/setup-hotkeys)，点时间链接回看。 | 为需要写长文的用户提供“复制带时间的引用”，方便粘贴到已有笔记中。 |
| 留下可辨认的画面 | [哔哩哔哩《笔记新功能“尝鲜”，你还没体验？》](https://www.bilibili.com/opus/705746006858268693)中，截取当前画面、插入当前时间各有一个按钮，发布到评论区的笔记以卡片呈现。教程发布于 2022 年，访问时可能出现验证码。 | 先存时间，按需附图。取图失败时，已写好的笔记仍然可用。 |
| 记下某句对白 | [Readwise Reader 的 YouTube 逐字稿](https://docs.readwise.io/reader/docs/faqs/videos)随播放滚动。网页版点原文或右栏高亮可跳转。切到增强版逐字稿时，部分高亮可能无法贴回原文，仍保留在笔记本中。 | 摘录时一并保存用户选中的文字与时间。更换或重新生成字幕后仍能读原笔记。 |
| 说清一段画面的起止 | 在 [Frame.io](https://help.frame.io/en/articles/9105251-commenting-on-your-media) 中开始输入时可自动暂停，发送后恢复。可取消时间戳写整体意见，或拖动两端、用 `I` 和 `O` 选区间。点区间评论只预览该段，`Esc` 恢复完整播放。[评论面板](https://help.frame.io/en/articles/9105278-comments-panel-overview)可按时间码排序、搜索，按筛选结果导出 CSV 或纯文本等格式。 | 保留一个简单的输入入口。只有要明确范围时才补终点。导出笔记和导出视频片段应分开。 |

## Javdex 可以先验证什么

**先验证桌面内置播放器的时间点笔记。** 影片详情适合写整片感想，播放器适合记录时刻。如果只想重看某一段，再给这条笔记补上终点。这三种用法可以共用笔记列表，整片感想不占用 `00:00`。

1. **记下位置。** 点按钮或按快捷键先保存当前时间，继续播放，不强制填写标题或标签。提示“已标记 CD2 02:15 · 补写 · 撤销”。点“补写”时沿用原时间，保存失败则保留草稿。输入时优先处理文字和中文输入法。快捷键要避开[播放器已占用的按键](../BUILTIN_PLAYBACK.md#展示与交互)，例如 `M` 已用于静音。
2. **找回画面。** 进度条显示标记，影片详情按播放版本、分盘和时间排列，支持补写、改时间与删除。全库搜索按影片分组，保留每条命中的原文和可点时间。未补写文字的书签也要在片内列表和“有笔记”筛选里找得到。
3. **回到原处。** 点击笔记时打开原来的影片资源并按盘内时间定位。原片缺失、内容可能改变或无法定位时，保留文字和原时间，说明原因。让用户选择是否重新关联，不自动切换到默认版本。单纯查看笔记列表不改观看进度。

### 容易出错的边界

| 现有约束与证据 | 建议用来验证的场景 |
| --- | --- |
| [播放版本和分盘](../adr/0036-scope-identification-and-playback-to-media-libraries.md#播放版本分盘与来源)按媒体库成员组织。[STRM 源文件](../adr/0019-identify-strm-resources-by-source-file.md)更换目标后仍能保留同一资源 ID。 | 整片感想归影片。带时间的笔记另存资料库身份、影片资源 ID、资源修订和盘内时间。整理分盘后按原资源找回。STRM 换目标后提示核对，避免直接套用旧位置。 |
| [本机续播](../BUILTIN_PLAYBACK.md#续播与隐私)与最近播放分开保存。[续播存储](../../apps/desktop/src/main/player/playbackResumeStore.ts#L7-L49)会过滤播放不足 30 秒、已知剩余时长不超过 30 秒或记录已超过 90 天的进度。[等待续播选择时](../../apps/desktop/src/main/player/playbackSession.ts#L231-L246)普通跳转会被忽略。 | 已看到 `35:00`，点 `00:00` 笔记应从片头开始。显式打开笔记应优先于续播选择。片尾前 5 秒也能记，清除进度、关闭续播和过期均不删笔记。 |
| [个人拍摄库](../adr/0036-scope-identification-and-playback-to-media-libraries.md#资源缺失与显式移除)默认移除确认缺失的来源，失去最后来源会删除影片。离线目录另行处理。 | NAS 离线时保留笔记。若扫描确认最后一个来源缺失，建议让本机笔记仍可按原片名找回、导出或单独删除，避免扫描时静默丢失手写内容。 |
| [可信桌面设备](../adr/0032-trusted-desktop-devices.md)共享管理权限，网页和 [Jellyfin 兼容访问](../adr/0035-provide-jellyfin-access-on-web-endpoint.md)有单独的只读边界。[进度预览](../BUILTIN_PLAYBACK.md#进度预览)在部分隐私设置下只显示时间。 | 建议首版只在本机保存，明确告知备份范围。若改为随资料库共享，应先说明其他可信设备能否读写。默认不向网页、外部播放器或 NFO 输出笔记，隐藏画面时也不显示笔记缩略图。 |
