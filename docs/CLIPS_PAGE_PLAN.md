# 桌面片段页实施与验收计划

**开发版已实现，联合验收进度见[验证记录](reviews/clips-page-verification.md)。** 产品行为见[桌面片段页设计](CLIPS_PAGE_DESIGN.md)，类型和删除边界见 [ADR-0044](adr/0044-keep-note-types-stable-and-delete-explicitly.md)。下表按主验收阶段归集本轮 78 项决定。跨阶段行为在最后联合复测。

阶段 1～7 的开发改动已落地。阶段 8 的自动化、桌面、服务端宿主及规模验证见[开发验证记录](reviews/clips-page-verification.md)。未测平台和容器项目保持待验。第 6 阶段原拟跨批读取，当前实现一次取得有序摘要，取消时忽略迟到结果。后续如引入传输分页，仍需满足下述一致性要求。

> [底栏实施计划](PLAYBACK_BAR_PLAN.md)接续第 6、7 阶段，新增片段队列临时调序和移除。新行为的实测范围见[验证记录](reviews/playback-bar-verification.md)。

## 交付顺序

| 阶段 | 对外验证入口 | 本轮决定 |
| --- | --- | --- |
| [1. 笔记身份与永久删除](#1-笔记身份与永久删除) | 新库、升级、笔记服务、可信设备管理、删除确认、备份和恢复 | Q2、Q10～Q11、Q14、Q55～Q57、Q74、Q78 |
| [2. 创建与草稿](#2-创建与草稿) | 影片详情、内置播放器、标记轨和本机草稿 | Q3～Q4、Q12～Q13、Q32、Q58、Q73、Q77 |
| [3. 检索与管理](#3-检索与管理) | 本机与远程查询、全局搜索、需要处理、导入与导出 | Q7～Q8、Q25～Q28、Q30～Q31、Q65～Q72 |
| [4. 片段浏览](#4-片段浏览) | 侧栏、影片海报、片段网格与列表、返回栈和本机偏好 | Q1、Q5、Q9、Q15～Q24、Q29、Q75～Q76 |
| [5. 多选与清单](#5-多选与清单) | 选择工具栏、手动与智能片段清单 | Q6、Q46～Q54 |
| [6. 片段连播](#6-片段连播) | 播放命令、队列查询、播放会话与观看记录 | Q33、Q36～Q40、Q42～Q45 |
| [7. 播放模式](#7-播放模式) | 影片和片段的播放入口、播放器队列面板和「正在播放」 | Q34～Q35、Q41、Q59～Q64 |
| [8. 联合验收](#8-联合验收与文档同步) | 升级、桌面、独立服务端、真实播放、大列表和交付文档 | 全部复测 |

每阶段先通过公开入口写一个能重现差异的失败用例，再实现最小改动使其通过，整理后补下一条。旧测试若验证已取消的行为，改写为新预期并保留相邻的保护断言。下面的路径指向当前接入点，重构时以用户可观察的行为验收。

## 1. 笔记身份与永久删除

**首个用例**　在同一盘保存一条书签和一条同起点的片段。分别尝试补上和移除终点，两次提交均失败。重读记录，身份、类型、修订、标签、收藏、封面和清单位置均未改变。

1. 按[已发布版本基线](DEVELOPMENT.md#数据格式与数据库迁移)调整[建库定义](../packages/library/src/db/schema.ts)与[迁移入口](../packages/library/src/db/migrations.ts)。新库与 0.10.2 Schema 26 升级共用修订后的 Schema 27。移除笔记回收站字段、索引、过期任务和查询分支。保留身份、来源、修订、校时、清单外键及图片清理。无开发快照补丁或自动清库。
2. 从[笔记服务](../packages/library/src/catalog/videoNoteService.ts)的保存、重新关联、校时和导入路径验证类型固定。保留起止校验、同区间不同身份和跨库归属。ZIP 导入跳过冲突后也要核对最终成员确为片段。
3. 用一次带身份、代次和修订校验的永久删除替换移入、恢复和清空操作。同步[管理操作](../packages/contracts/src/manage/operations.ts)、输入与结果校验、[桌面 IPC](../apps/desktop/src/main/ipc/videoNoteHandlers.ts)、本机及远程后端、[服务端处理](../apps/server/src/manageCatalogHandlers.ts)和界面。批量删除逐项复核，冲突不提交部分删除。
4. 一次确认展示笔记数量、受影响清单数、共享范围及不可撤销提示。取消不写入。提交前复核影响范围。对照[笔记保护](../packages/library/src/db/videoNoteProtection.ts)和[影片生命周期](../packages/library/src/db/videoLifecycleRepo.ts)，保留默认失联、导出并校验成功后删除、一并删除及取消四条路径。自动扫描和影片文件回收目录保持原义。

**验收**　用两台可信客户端验证单删、批删、并发编辑、撤权及失效预览。删除后手动清单无占位，智能清单刷新不再命中。只清理无引用的原图，另一篇感想或清单封面仍用的文件可读。固定时间引用保留。删除后再以旧身份导入，旧修订不能覆盖新记录。核对[整库备份](../packages/library/src/catalog/catalogBackup.ts)、恢复和本机导入，删除前生成的备份保持原样，新备份不含已删除内容及回收站。

## 2. 创建与草稿

**首个用例**　同盘有未完成的片段编辑草稿，点击「添加书签」只出现单一位置和备注。返回片段草稿，原区间仍在。交换两种类型再验证。

- [影片详情](../apps/desktop/src/renderer/src/notes/VideoNotes.tsx)、[编辑器](../apps/desktop/src/renderer/src/notes/VideoNoteEditor.tsx)、重新关联及[播放器操作](../apps/desktop/src/renderer/src/playback/usePlaybackNotes.tsx)统一按入口指定类型。移除互转控件、丢失字段警告和要求书签补终点的提示。验证两个页签、版本分盘、快捷键、输入法和时间轴手柄。
- `N` 立即保存。撤销只针对刚创建且版本未变的书签，不再弹窗。另一设备已补写的书签不能被旧撤销操作删除。`I` 后切换分盘、换片、停止或取消均不落库。完成 `I`、`O` 或 Shift 拖选后再进入编辑。
- [草稿](../apps/desktop/src/renderer/src/notes/NoteDrafts.tsx)区分资料库、目标、记录与新建类型。原笔记已删除时支持查看、复制、另存和丢弃。保存新记录须有有效目标，缺失原图明确提示。本机新截图继续可用。复测全片感想的 Markdown、附件、固定引用、并发另存及断线恢复。

**验收**　从播放器和详情分别创建三类记录，切换默认版本后仍定位原分盘。删除来源、另一端删笔记、退出重进后均能区分未完成选段、本机草稿和正式记录。

## 3. 检索与管理

**首个用例**　空关键词进入「查找全部笔记」，选「书签 → 无备注」能找到没有文字的书签。输入原片番号仍命中，切换到片段类型后该书签消失。

1. 统一[查询条件](../packages/contracts/src/videoNotes.ts)、[查询实现](../packages/library/src/catalog/videoNoteQuery.ts)、智能规则和导出。片段列表限定有有效终点的记录。区分当前涵盖书签的 `clip` 与仅时间段的 `range`。标题有值且备注为空时仍命中「无备注」。同片的内层顺序按版本、分盘、起点稳定排列。
2. 比较活动、隐藏、已归档、多库共用影片、缺失、待确认和失联样本。默认隐藏不可见影片，显式扩展范围时库选项和查询结果一致。全片感想按身份去重。失联项独立进入「需要处理」，保留按原片名和番号查找、重新关联和校时。批量校时仍须预览整盘受影响项。
3. [全局搜索](../apps/desktop/src/renderer/src/pages/GlobalSearchPage.tsx)仅对笔记类别开放空词浏览。按类型展示适用条件并清除不适用项。保留紧凑结果和单条操作，验证批量导出、删除、适用的收藏及混选书签的限制。连播、入清单、批量标签留在片段页。
4. 接入「更多」的分组、数量和待处理提示。[导出弹窗](../apps/desktop/src/renderer/src/notes/ExportNotes.tsx)明确区分当前全部匹配、全部片段、全部笔记及多选导出。按所选范围预览数量、图片数和大小。覆盖[ZIP 导入导出](../packages/library/src/catalog/videoNoteTransfer.ts)及 Markdown 导出。

**验收**　用同一组记录对照本机和远程结果 ID、顺序和计数。选择全部视频笔记时能在 ZIP 中找到失联记录，多选导出不带出未选记录。重复导入不产生副本，来源无法匹配时不自动绑定同名资源。验证搜索支持片名、番号和标签，未增加演员筛选。

## 4. 片段浏览

**首个用例**　仅有一条书签和一篇全片感想时，从侧栏进入「片段」看到选段引导，媒体库「有笔记」仍命中，影片海报没有笔记图标或数量。

- 改造[原笔记页](../apps/desktop/src/renderer/src/notes/NotesPage.tsx)、主导航和[路由约定](ROUTING_DESIGN.md)。移除混合主列表和类型切换，保留管理入口、智能规则编辑及嵌套影片和演员详情。移除[海报](../apps/desktop/src/renderer/src/components/PosterCard.tsx)计数和外观开关，不误删媒体库有无笔记的查询条件。
- 按[界面规范](UI_DESIGN_GUIDELINES.md)和[组件契约](UI_COMPONENT_CONTRACTS.md)复用工具栏、筛选弹层、语义样式及[连续浏览](../apps/desktop/src/renderer/src/components/ContinuousGrid.tsx)。验证四档横向卡片、标题回退、标签折叠、列表备注、悬停及键盘操作、动态预览和防窥。区分空库、筛选无结果与加载失败。
- 对照[列表查询](../apps/desktop/src/renderer/src/query/useWindowedCatalog.ts)处理可见窗口、跨页索引和迟到请求。返回时用列表锚点恢复位置，列数改变后仍能找到原片段。管理和编辑不覆盖浏览偏好。重启后按资料库恢复筛选、排序、尺寸和视图，清空搜索及选择。

**验收**　在列表深处打开原片、进入演员详情并逐级返回。改变尺寸、切库、重新启动、清空筛选后分别核对页面和焦点。缺失及待确认卡片可管理但不能播放。片段页没有新建按钮。

## 5. 多选与清单

**首个用例**　跨页按相反次序勾选片段，再加入已有一个相同成员的手动清单。原成员不移位，余项按列表顺序各追加一次。

- [选择栏](../apps/desktop/src/renderer/src/notes/NoteSelection.tsx)使用独立于画面缓存的选择身份和列表位置。验证 Shift 连选跨越已卸载窗口。条件变化、取消、失败、成功后的选择按[多选规则](CLIPS_PAGE_DESIGN.md#多选)处理。多选点击卡片不触发播放。
- 用 199、200、201 条验证批量标签、收藏和删除的上限。不得放宽通用写入上限。播放、导出和加入清单能处理更大的范围。验证所有选项、部分已收录、多份手动清单和弹窗内新建。
- [清单服务](../packages/library/src/catalog/clipPlaylistService.ts)区分保存全部匹配项与保存规则。修改智能条件时回填搜索、标签、库范围、排序方向等，取消和完成后恢复原浏览状态。规则依赖失效时不静默放宽范围。两端并发修改不覆盖对方。
- [片段清单详情](../apps/desktop/src/renderer/src/notes/ClipPlaylistDetail.tsx)共用卡片外观，保留序号、编排和设置清单封面的操作。单击从该段连播，编辑收进菜单。筛选后的局部结果不能覆盖完整编排。

**验收**　两个同区间不同标识的片段可共同收录，同一标识只能出现一次。比较手动清单、智能清单和原结果在增删、重排、标签更名、修改区间后的区别。

## 6. 片段连播

**首个用例**　搜索命中 350 段，视区只展示前 20 段。点「播放结果」得到全部 350 个有序标识。改变筛选和清单成员后，本次队列不变。单独选择 201 段也可完整播放。

1. 扩展[播放命令](../packages/contracts/src/desktop/playback.ts)、[参数校验](../apps/desktop/src/main/ipc/ipcCommandSchemas.ts)及本机和远程队列读取。区分单段、结果集、多选和已保存清单。按需分批读取轻量身份、来源及区间，校验跨批一致性。允许取消，失败或取消不提交半份队列，不靠临时创建共享清单绕过上限。
2. [队列](../apps/desktop/src/main/player/notePlayback.ts)从来源取得本次编排，外部变更不重排队列。切换前复核原始资源与区间。分别测试纯文字修改、修改当前段、修改待播段、删除、缺失和无法定位。全部失效或从中间开始后余项均失效时说明实际原因并停止，循环不无限重试。
3. 经[播放会话](../apps/desktop/src/main/player/playbackSession.ts)与[桌面入口](../apps/desktop/src/main/player/desktopPlayback.ts)验证单段、循环、连播、末段暂停、手动返回、停止、从起点观看原片及正常播放成功后替换影片队列。复核跨文件预加载、同文件定位、失败回退和撤权释放。

**验收**　影片队列 A、B、C 播放中回看 D，分别返回、停止、继续正常观看。对照前后原队列、原盘位置、播放状态、续播及最近播放。关闭播放器后临时队列消失，已保存清单的继续播放位置仍在。

## 7. 播放模式

**首个用例**　列表没有独立随机按钮。队列内选择随机，播完后切换模式不会起播。点击「重新播放」才以当前模式开始。影片和片段各验证一次。

- 清理[影片列表与多选](../apps/desktop/src/renderer/src/filmQueue/FilmPlayButtons.tsx)、片段清单详情和[播完提示](../apps/desktop/src/renderer/src/filmQueue/FilmFeedback.tsx)的随机快捷操作。保留全部播放、播放结果、播放所选、随机发现和换一批。
- [影片队列控件](../apps/desktop/src/renderer/src/filmQueue/QueueControls.tsx)统一在队列面板中切换模式。将片段清单的模式选择移入[片段队列面板](../apps/desktop/src/renderer/src/playback/ClipQueuePanel.tsx)。[影片播放](../apps/desktop/src/main/player/filmPlayback.ts)、临时片段和[每份片段清单](../apps/desktop/src/renderer/src/notes/clipHistory.ts)各自读取、保存模式。
- 为片段分别保留当前编排与本轮顺序，支持播放中切换模式。改变待播目标时取消过时预加载并复核接管对象。队列面板、上一段、下一段、跳转、剩余时长均跟随实际次序。保存为手动清单取主动调序和移除后的编排，不采用纯随机排列。

**验收**　原顺序 A、B、C、D，播放 B 时打开随机，当前进度不跳变。随机时保存得到 A、B、C、D。关闭随机后仍定位 B，下一段为 C。另测记忆随机后点「全部播放」、明确点 C、两份片段清单互相切换和临时队列重开。单击片段页卡片始终只看一段。

## 8. 联合验收与文档同步

按[开发指南](DEVELOPMENT.md)准备隔离资料库和匹配的桌面、原生播放及服务端构建。从仓库根目录执行。先更新脚本中的旧入口、回收站和互转用例，保留相邻的播放、数据保护和跨设备验证。

| 验证面 | 命令或可复用入口 | 记录内容 |
| --- | --- | --- |
| 自动化与权限 | `npm test`、`npm run server:test`、`npm run server:smoke:node` | 本机与远程读写、并发、撤权、只读 Web 及 Jellyfin 无私有记录、标签关联、截图和统计泄露 |
| 桌面与导航 | `npm run test:ui`、`npm run test:ui:matrix`、`npm run test:playback:navigation` | 经典与液态玻璃、明暗主题、宽窄窗口、键盘焦点、输入法、返回位置及防窥 |
| 笔记与清单 | [笔记验收](../scripts/video-notes-acceptance.mjs)，普通和 `--enhancements`，分别执行本机与 `--remote` | 三类记录、导入导出、手动及智能清单、删除、草稿、截图和时间引用 |
| 实播 | `npm run test:playback:queue`、`npm run test:playback:remote -- --queue`、`node scripts/video-notes-acceptance.mjs --enhancements --case=clipStart` | 参照[三平台合同](adr/0033-unify-desktop-playback-capabilities.md)及[播放采样约定](BUILTIN_PLAYBACK.md#视频笔记与临时回看)验证自动与 CPU 路径、原盘定位、片头闪帧、切换间隔和音频连续性。音频独立检查 |
| 规模与取消 | [笔记性能](../scripts/video-notes-performance.mjs)、`npm run test:playback:queue:scale`，增加片段全量及多选场景 | 10 万条笔记、单片 1,000 条标记、跨页及万级队列。对照完整标识与顺序、首屏与起播耗时、请求量、内存、取消及失败重试 |
| 升级与备份 | 新建库、正式版升级、桌面导入和独立服务端双向恢复。具备 Docker 条件时运行 `npm run server:smoke:backup` | 升级前后 ID、清单顺序、可见性、截图、记录数和缺失来源。宿主进程验证与容器验证分别记录 |

功能落地后更新[路由](ROUTING_DESIGN.md)、[播放](BUILTIN_PLAYBACK.md)、[管理合同](SERVER_MODE_CONTRACT_INVENTORY.md)、[使用说明](../website/src/content/docs/guides/video-notes.md)和[变更记录](../CHANGELOG.md)。复查已移除入口、字段、管理操作和测试夹具，保留其他业务的恢复、文件回收和随机选片功能。

在 `docs/reviews/` 记录候选提交、构建、平台、资料库模式、通过、失败和未测项。Windows、macOS、Linux 的真实播放与安装包证据分别列出。旧验证记录、合成界面测试或单机双进程均不能代替本次对应的实机结果。
