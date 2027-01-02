# Routing Design

本项目的路由目标是保留用户正在浏览的列表上下文，让详情、嵌套详情和返回行为都可预期。路由不是单纯表达资源 ID，也表达“从哪个列表面打开”。

## Core Model

- `ListSurface`: 可滚动、可筛选、需要保留状态的列表面，例如媒体库、演员、清单、分类。
- `DetailSurface`: 从列表面打开的详情面，例如影片详情、演员详情、分类详情、清单详情。
- `OverlayStack`: 在详情面内继续打开另一层详情，例如影片详情中打开演员，演员详情中打开影片。

`ListDetailShell` 是列表常驻模型的边界。列表面必须保持挂载，以保留滚动位置、筛选状态、虚拟列表测量和已加载数据。

## Route Semantics

当前路由使用嵌套路径表达上下文：

- `/`: 首页，展示跨媒体库即时搜索、随机推荐与近期添加；存在 `q` 时原地切换为搜索结果列表。
- `/home/video/:videoId`: 从首页打开影片详情。
- `/home/video/:videoId/actress/:actressId`: 从首页影片详情继续打开演员详情。
- `/notes` 打开片段页，`/notes/video/:videoId` 打开对应的影片详情，继续进入演员详情时追加 `/actress/:actressId`。
- `/search`: 跨媒体库搜索结果列表。
- `/search/video/:videoId`: 从全局搜索打开影片详情。
- `/search/video/:videoId/actress/:actressId`: 从全局搜索影片详情继续打开演员详情。
- `/libraries/:libraryId`: 一个媒体库的独立影片列表。
- `/libraries/:libraryId/video/:videoId`: 从指定媒体库打开影片详情。
- `/libraries/:libraryId/video/:videoId/actress/:actressId`: 从库内影片详情继续打开演员详情。
- `/settings/library/:tab?library=:libraryId` 为全局设置工作区内的媒体库设置，位于“概览”之后。默认 `sources` 页包含来源管理与扫描导入，厂商制作库还显示版本识别模块。旧 `recognition` 链接保留媒体库选择并重定向到 `sources`。
- `/libraries/:libraryId/settings/:tab`: 旧媒体库设置入口，仅兼容重定向到全局设置工作区。
- `/library` 与旧 `/detail/:id` 只是兼容入口；它们会解析可用媒体库并重定向到上述新路由。
- `/actresses`: 演员列表。
- `/actresses/:id`: 从演员列表打开演员详情。
- `/actresses/:id/:videoId`: 从任意演员详情打开作品，按全局目录选取影片所属的可见媒体库。
- `/actresses/:id/:videoId/actress/:actressId`: 从该影片继续打开另一位演员；父演员、影片和末层演员保持三个独立实例。
- `/playlists`: 清单列表。
- `/playlists/:playlistId`: 清单详情。
- `/playlists/:playlistId/:id`: 从清单详情打开影片详情。
- [常驻底栏改版](PLAYBACK_BAR_DESIGN.md#导航和交付范围)移除了本机队列专用路由。旧地址 `/playlists/-1` 返回清单页。「正在播放」统一由右侧面板展示，不增加历史项。查看影片详情时收起面板，在当前业务页面的返回栈中导航。返回恢复原页和滚动位置，不重开面板。队列由桌面专用接口读取，`-1` 不得传给资料库清单接口。播放来源按资料库和影片身份暂存在渲染进程，导航状态只携带不透明索引。失效时仅播放当前影片，网址和返回栈不携带队列成员或授权信息。
- `/playlists/0`：桌面本机“最近播放”虚拟清单，复用详情与嵌套影片返回栈；`0` 不是资料库清单 ID，只调用独立的桌面历史接口，不传给资料库清单读写或选择器。
- `/pending`: 待确认收件箱，收拢扫描资源归属、影片刮削候选与演员名称冲突三类决定。扫描组合队列使用 `scanOffset`，刮削队列使用 `scrapeOffset`，演员队列使用 `actressOffset` 保存分页位置；扫描 `item=scan:<id>` / `item=scan:identity-<id>` 在所选 `lib` 的活动库范围内定位。`item=scrape:<id>` 或 `videoId` 深链接由服务端定位所在页，删除后的越界页回退到最后一页。演员 `item=actress:<normalizedName>` 使用完整名称定位所在页；`queue` 标记翻页目标领域，避免全部视图跳到其他队列。列表只读概要，URL 选中项及分页偏移规范化后才加载单项候选详情。
- `/actresses/conflicts`: 旧的演员冲突入口，重定向到 `/pending?type=actress`。
- `/pending/video/:videoId`: 从待确认工作台打开影片详情。
- `/pending/video/:videoId/actress/:actressId`: 从待确认影片详情继续打开演员详情。
- `/pending/actress/:actressId`: 从待确认工作台直接打开演员详情，返回仍落在待确认收件箱。
- `/facet/:type`: 分类列表。
- `/facet/:role/o/:organizationId`: 制作商或发行商实体详情。
- `/facet/director/d/:directorId`: 导演实体详情。
- `/facet/series/s/:seriesId`: 系列实体详情。
- `上述实体详情路径/:id`: 从分类实体详情打开影片详情。
- `.../actress/:actressId`: 从影片详情继续打开演员详情。

分类详情只使用稳定实体 ID。旧的 `/facet/:type/v/:valueKey` 名称路径不提供兼容入口，避免重命名、合并或同名实体导致导航偏移。

不要把所有影片详情强行规约到单一 `/videos/:id`。影片详情需要知道打开来源，才能返回原列表、保留筛选参数和维持用户的扫描位置。

## Query State

列表筛选、排序和搜索属于 URL query state。它们应该满足：

- 可复制：复制当前 URL 能恢复筛选条件。
- 可替换：输入搜索、筛选变化使用 `replace`，避免污染浏览历史。
- 可撤销：已应用筛选必须在页面上以 chip 呈现，并支持单项移除；搜索词由常驻搜索框呈现和清除，不重复显示为 chip。
- 可复用：列表导航 helpers 应传递当前 `location.search`，除非业务明确需要清空。

新增列表参数时，应先扩展 `listQueryParams.ts`，再由页面消费。不要在页面里手写分散的 query key 字符串。

媒体库用 `censorship` 保存原片类型，`edition` 保存版本，`playback` 保存播放特征。三项各自缺省为全部。旧链接中由 `playback` 指定的原片类型或版本自动转到对应参数，已有的独立参数优先。个人拍摄库忽略原片类型和版本。

演员页通过 `listView/actressFilters.ts` 读写演员资料筛选。范围使用 `min-max`，允许单侧为空，保留零值。多选使用逗号分隔的字段值。规范化后的条件参与查询和滚动位置标识。切换到男性时移除罩杯、三围及对应的缺失项。

首页、片段页、任务中心的笔记分类和全局搜索的影片详情路径不含媒体库 ID，因此用 detail-only `lib` query 保存本次打开时选中的资源作用域。`lib` 不改变列表结果，返回列表前必须移除；`/libraries/:libraryId/...` 由 pathname 持有作用域，不应保留冗余 `lib`。全局搜索的 `libraries` query 则是可共享的结果集筛选。

待确认收件箱把队列筛选和当前选中项也放在 URL：`type` 是领域筛选（`all`/`scan`/`scrape`/`actress`），`item` 是 `domain:id` 形式的选中项。两者由 `pendingRoutes.ts` 统一构造与解析，页面不拼接 key。

### 视频笔记

- 媒体库影片列表使用 `notes=yes|no` 筛选有无笔记，海报不展示数量。
- `/notes` 固定为片段。搜索词写入 `q`，筛选用 `film`、`libraries`、`tags`、`from`、`until`、`text`、`minSec`、`maxSec` 和 `status`。默认排除隐藏影片和已归档媒体库，`includeHidden=1` 可包含它们。日期按本地日界线换算，名称含逗号的标签通过 [noteFilters.ts](../apps/desktop/src/renderer/src/notes/noteFilters.ts) 编解码。
- `/tasks?tab=notes` 默认显示「需要处理」的全部问题。`status=detached|missing|review` 分别筛选失去关联、来源缺失或位置待确认的记录。`status=drafts` 显示当前资料库的本机草稿。查看来源影片进入 `/tasks/notes/video/:videoId`，演员详情再追加 `/actress/:actressId`，返回时保留任务分类、筛选和滚动位置。
- `sort`、`dir` 控制排序，`view=grid|list` 切换封面网格和紧凑列表，`size` 控制网格大小。片段页连续滚动，按当前窗口加载数据。按资料库保存本机偏好，滚动位置、编辑内容和多选状态不写入 URL。参见[状态记忆](CLIPS_PAGE_DESIGN.md#状态记忆和空状态)。
- `/playlists/clips` 与 `/playlists/clips/:clipId` 共用片段清单布局。`clipSearch`、`clipView` 保留清单首页状态，详情复用笔记筛选和 `noteOffset`。部分结果不能覆盖完整顺序。队列与编辑草稿不写入路由。
- 顶栏搜索按钮和 `Ctrl/Cmd + K` 打开 `/search` 并聚焦搜索框。默认分类为影片，`category=clips|bookmarks|notes` 分别对应片段、书签和笔记。四类都能留空关键词浏览。影片默认按添加时间倒序展示所有活动媒体库中的可见影片，跨库去重。切换分类保留关键词、媒体库和适用条件，重置分页。全局搜索和片段清单详情仍用 `noteOffset` 保存页首偏移。

### Query Scope

列表 query 分为两类：

- Shareable state: 改变列表结果集或排序的条件，例如搜索词、性别、标签、状态、年份、番号前缀、排序方式。应写入 URL query。
- Ephemeral state: 不影响结果集或只影响当前交互的状态，例如 popover 开关、modal 开关、批量选择、正在加载的目标 ID。应保留在组件 state。

一级列表之间导航时，应保留当前列表自己的 query。切换到不同资源类型时，不继承不相关 query。分类类型切换是资源类型切换，应清空旧分类的 query，避免把导演搜索词带到制作商列表。

### Primary nav memory

侧栏主导航与列表 query 的约定：

- **跨一级列表**：恢复该列表上次*离开时*的 query（写入发生在离开根路径时，而不是每次 search 变化）。
- **再点当前一级列表**：不修改 query。已在列表根时仅清除滚动记忆（回顶）；若在详情栈则回到列表根并保留当前 `location.search`。
- **清空 query**：只通过列表筛选重置；重置时应 `forget` 该根的导航记忆，避免之后跨分区又带回旧筛选。
- 分类类型之间切换仍不继承对方 query。

清单列表搜索也属于 Shareable state，使用 `q` query；服务端分页位置使用 `playlistOffset`，打开详情与返回时保留，修改搜索时重置。

搜索词虽然使用 `q` query，但它属于 toolbar search state，不属于 `AppliedFilterBar` 的筛选 chip state。

## Navigation Helpers

业务代码不应直接拼复杂路径。优先使用 helper：

- `navigateToVideoDetail`: 从当前上下文打开影片详情。
- 桌面详情页共用窗口顶栏的后退和前进，优先按真实历史逐项浏览。直接打开且没有上一项时，`getDetailBackFallback` 通过对应的导航函数以 `replace` 回到父详情或所属列表，避免反复进入刚离开的详情。
- 从嵌套演员返回影片时仅清除该演员的 `actressVideoOffset`。离开顶层详情时清除关联作品位置和详情专属筛选或排序，保留父列表搜索和分页位置。
- `navigateToActressFromVideoDetail`: 在影片详情中打开演员详情。
- `navigateToOrganizationDetail` / `navigateToDirectorDetail` / `navigateToSeriesDetail`: 打开稳定分类实体详情。
- `navigateToVideoListSurface`: 回到当前媒体库列表；没有库作用域时回首页。
- `navigateToActressList` / `navigateToFacetList` / `navigateToPlaylistList`: 回到对应一级列表。

新增路由时，按职责分层：

- route patterns: 供 `Route` 和 `useMatch` 使用。
- route builders: 生成 pathname。
- route parsers: 从 pathname 恢复上下文。
- navigation helpers: 表达用户意图，不暴露路径细节。

## Scroll And Refetch

列表面滚动位置需要绑定到稳定 key。key 应包含列表作用域和影响结果集的筛选 hash，例如 `library:${libraryId}:${queryHash}`、`global-search:${queryHash}` 或 `organization:${role}:${organizationId}:${queryHash}`。

详情关闭或嵌套层关闭后，列表面应静默刷新数据，而不是重新挂载列表。`useListSurfaceRefetch` 用于这个场景。

## Adding A New Surface

新增列表/详情组合时遵循这个顺序：

1. 在路由 pattern 中定义匹配规则。
2. 增加 path builder 和 parser。
3. 用 `ListDetailShell` 包裹列表面。
4. 列表筛选进入 URL query。
5. 列表滚动使用作用域化 memory key。
6. 为没有历史记录的直接入口补充顶栏后退目标和返回参数测试。
7. 详情嵌套时使用 `DetailPane stacked` 和 `DetailPaneOverlay`，不恢复旧全局样式类。

同一个页面组件可同时出现在父层和末层时，其角色由路由声明确定，不能只按整条 location 推断。`ActressDetailPage` 的影片子路由显式传 `fromVideo`，读取 `actressId`；演员列表父路由不传此值，读取自身 `id` 并继续渲染影片 Outlet。待确认直接演员入口没有 `id`，使用该入口的 `actressId`。嵌套 `useParams` 会包含后代参数，不能让末层演员 ID 覆盖父演员身份。

## Route Change Checklist

- `App.tsx` route tree、route match pattern、path builder、path parser 同步更新。
- reload reset 逻辑复用 parser 或 route helper，不新增孤立 regex。
- route match 常量维护在 `apps/desktop/src/renderer/src/listView/routePaths.ts`（`ROUTE_MATCH`）。
- 打开详情时保留 `location.search`，除非明确进入另一类资源。
- 关闭详情时回到打开来源，而不是统一回到媒体库。
- 新增嵌套详情时同时补充 background scope、scroll/refetch 行为和返回按钮行为。

## Settings History

设置工作区使用 Data Router 的 hash history。`NavigationGuardProvider` 持有唯一 `useBlocker`，组合设置未保存表单和插件未安装更改的离开保护；各功能只注册当前条件和确认决策，不创建额外 blocker 或 history trap。应用根由 `createHashRouter` / `RouterProvider` 提供，原有 `App` 内嵌路由树继续负责页面布局。

插件开发工作区使用窗口顶栏后退。从设置进入时返回原页签，直接打开且没有上一页时回到「刮削来源」的影片页。

设置子页统一写入路径：`models/usage`（用途配置）、`models/providers`、`models/local`；`plugins/video`、`plugins/actress`。`appearance/theme`、`appearance/avatar`、`appearance/privacy` 分别对应界面外观、头像构图和隐私与窗口。存储与导出使用 `storage/mode`、`storage/player`、`storage/assets`、`storage/backup`、`storage/export`。旧 `network/mode` 入口用 replace 跳转至 `storage/mode`，旧 `models/advanced` 跳转至 `models/providers`，能力与上限在提供商的模型详情中编辑。媒体库作用域继续使用现有 query，构建目标路径时保留该作用域，不在子面板维护第二套页签状态。

AI 服务三页签之间保留已挂载的用途草稿；下载跳转用 `model`、`variant` query 定位文件，返回用途配置删除这两个定位参数并保留其余作用域。用途表单仅对这些确实保持挂载的目标声明 `preserveOnNavigate`；离开 AI 服务、关闭窗口及保存中的导航仍执行原离开保护。播放器的字幕模型入口定位 `models/usage#ai-subtitles`。

## Overlay History

需要响应系统后退、鼠标返回键或 macOS 返回手势的全屏 overlay，不能在组件 Effect cleanup 中直接调用 `history.back()`。本节统一维护 History 所有权、实例 token、关闭来源和遍历失败恢复；历史复现与平台边界见[观看历史回归记录](reviews/viewing-history-2026-10.md)。

`interaction/overlayHistory.ts` 是图片预览和内置播放观看层的唯一临时历史写入器，`OverlayHistoryProvider` 提供稳定应用级所有者。`avOverlay` 只包含 `kind/token`，`avOverlayParents` 仅记录同路由父层的匿名 `kind/token` 位置，保留 Router 的 `key/idx/usr`；图片层兼容保留 `avImagePreview`，播放层不带入该标记。不得把回调、影片来源或授权写入浏览器状态。

- 打开由显式图片动作或 main 已提交的播放展示变化触发；订阅、普通时钟更新和 React cleanup 不导航。
- 前进到已结束的观看 marker 后重新打开，复用该无人持有的同类历史位置而非再压入一个空步骤，仍保留 Router 字段；不同类型的匿名位置保留为父层，不能在其重新接管之前被覆盖，活跃父子层继续正常叠加。播放界面重建时，初始快照只接管已记录且无人持有的同类位置，包括仍在图片层下的父层，不创建历史、导航或替换活跃回调；卸载释放旧回调但保留匿名位置。整页重载后不复活图片内容，用户返回时一次消费已消失的临时子层与当前恢复的观看层，不留下空返回步骤。
- 恢复已有播放面板不代表新的打开动作。交互层按稳定所有者保留重建前的相对次序，图片原来在上或在下都不颠倒；没有旧次序时置于已有弹层之下。普通时钟更新不重排层级；早于初始快照响应的通知先显示，临时保留会话／展示转换并合并时钟更新。快照与通知携带主进程共享的单调观测修订，停止为空和更换会话也继续递增；只结算严格晚于快照修订的通知，不把已包含的旧收起动作再次写入历史。快照失败时用首通知建立基线，仍结算之后的显式转换。新的播放会话或从底栏显式展开仍按用户动作处理，每次激活都保持历史位置与模态所有权同步，旧匿名位置不能留下空返回步骤。
- 系统 pop 只关闭已弹出的层，不再后退。主动关闭一次消费所属层及子层；旧异步遍历未完成前，新 token 排队，不能被迟到的旧事件关闭。事件 marker 必须与实时游标一致，fallback 已结算后到达的旧事件不能确认新的遍历。超时检查不发起第二次后退。
- 观看激活身份由 `playbackHistory` 与历史 token 一起提供，播放面板只消费同一份快照及激活信息；初始 RPC、提前通知、订阅清理和恢复次序由该控制器统一协调。一次激活在时钟、全屏和设置变化中保持不变，收起后重开及替换会话创建新的激活。
- 遍历等待明确返回 `completed`／`cancelled`／`failed`。300 ms 检查漏送事件；2 s 截止检查仍未移动游标或调用被拒绝时结束等待，已关闭位置退为匿名槽位，取消排队观看面，后续显式打开可复用槽位；不自动重试后退。失败不继续字幕设置或受保护的业务跳转，不放弃草稿；路由离开取消旧等待，调用方只能在 `completed` 后继续。超时无法撤销 Chromium 已受理的遍历，迟到事件仍按实时游标校验。
- 系统后退、鼠标返回键及历史导航快捷键在播放界面统一等同“收起到底栏”，一次收起展开或全屏播放并关闭播放设置，保留同一会话和当前业务页面；播放设置和全屏共用一个观看历史项。Esc 保持原有逐层行为：先关闭播放设置，再退出全屏，最后收起展开播放。底栏不拦截业务页面返回。离开业务路由只释放旧观看层，不额外后退，也不由前进标记复活已结束的层。
- `NavigationGuardProvider` 忽略同一 pathname/search 的临时观看历史；真正离开时顺序组合草稿保护。主动关闭的遍历尚未完成时，业务跳转等待其结算，避免返回两次。待处理的业务目标与已确认草稿独立于 Router 的临时 blocker 状态保存；只继续当前有效 blocker，重放必须保留 PUSH／REPLACE／POP 的原始语义、目标 state 和历史游标，不能把 POP 降级为 PUSH。取消、卸载和新的业务目标使旧等待失效。

主进程 `windowNavigation.ts` 将 Windows/Linux Alt+Left/Right、macOS ⌘[/⌘]、系统 app-command 和 Electron 的 legacy swipe 统一导向真实浏览器历史，使用 `canGoToOffset(±1)` / `goToOffset(±1)` 精确遍历一项。不能使用 Chromium UI 的 `canGoBack/goBack` 或 `canGoForward/goForward`：原生小窗点击不激活页面用户手势，这些 API 会跳过脚本创建的观看位置，甚至在确有上一项时报告不可返回。macOS Option+Left/Right 保留系统文本按词编辑行为。原生播放器分别提交受限 back/forward 与 Escape 动作，前者进入浏览器历史，后者透传至页面键盘处理以保留逐层关闭；策略仍由 renderer 的历史、交互层与离开保护所有者决定。macOS 原生键位识别兼容中文输入源的【/】字符。[Electron legacy swipe](https://raw.githubusercontent.com/electron/electron/v43.4.1/docs/api/browser-window.md) 不是现代双指手势的支持承诺；后者及物理鼠标返回键仍需实机验收。

macOS 全屏焦点交接以 AppKit `NSWindowDidEnterFullScreenNotification` 完成通知补充一次确认，不能仅根据提前设置的 fullscreen style bit 判断动画结束；仅当前原生播放窗口且仍在全屏展示时请求交接，不在普通帧中反复抢占控制焦点，销毁播放实例时解除观察。

Linux 侧键按下会先触发原生窗口的 `app-command`，随后鼠标事件仍可能让 Chromium 在松开时默认再遍历一次（本机 X11／XWayland 已复现）。由 `app-command` 统一处理导航，同时在主进程 `before-mouse-event` 消费 `back`／`forward` 鼠标事件；被前景任务禁止的导航也不能放行浏览器默认动作。Electron 43 的运行时已返回这两个按钮名，类型声明尚未列出。不能用时间去抖吞掉用户连续返回；Windows／macOS 不增加这层鼠标拦截。`npm run test:playback:navigation` 在 Linux 使用真实 Chromium 鼠标事件配合原生命令重放，检查播放收起、业务页返回／前进及前景任务保护；物理事件注入和平台结果见[验收记录](reviews/linux-mouse-navigation-2026-10-25.md)。

Linux 专用键盘 `BrowserBack`／`BrowserForward` 在 `before-input-event` 接管，只在有效的非重复 `keyDown` 精确遍历一项；其 `keyUp`、重复和组合键事件仍消费，避免未处理的按下／松开再次进入 Electron 的 `app-command`。前景任务或更早的事件处理者否决时不能绕过保护。普通 Alt+方向键及 macOS 文本按词移动规则不变。

### 清单、分类与关联影片连续浏览

清单、导演、系列和机构主列表使用后端分页与 `ContinuousGrid`。清单影片、分类关联影片和演员作品使用 `ContinuousPosterGrid`，在详情已有的滚动容器中计算可见区域，不再设置第二层影片滚动条。接口仍按现有页大小读取；每个挂载列表只留最近需要的三页。

`playlistOffset`、`facetOffset`、`relatedVideoOffset` 兼容已有链接，作为初始条目位置。滚动同步使用 replace；偏移不参与列表数据会话标识，不能因为位置更新重建窗口。搜索与排序改变时回到列表起点；分类 role 切换同时清空旧搜索。搜索草稿绑定 navigation key、pathname 和 query，导航后旧 debounce 不得改写新 URL。

滚动同步的规范化偏移与 URL 相同时不发起 replace，避免无效导航改变 location key。清单与分类列表存在待提交搜索草稿时暂缓锚点写回，由搜索提交归零；实际排序、作用域切换和前进／后退仍丢弃旧草稿。关联影片的 move／align 回调只能使用当前路由的 writer，卸载后或 writer 更新后的旧回调必须失效，不能让迟到滚动覆盖新 query 或重新打开已离开的详情。

列表在详情返回时按条目位置与行内偏移恢复；窗口列数变化时重新计算位置。读取错误保留列表高度和已加载页，由列表区域提供重试。删除、合并导致总量下降时校正到有效范围并刷新保留页。旧会话请求即使不能取消，也不能写入新列表。

待确认中心的 `scanOffset`、`scrapeOffset`、`actressOffset`、扫描历史、审计明细及演员写真仍使用显式分页。本次不改变 Web 路由或写真跨页预览。验证方法与范围见[连续浏览验证记录](performance/desktop-continuous-browsing.md)。

### 主网格窗口与跨页选择

媒体库、演员、首页搜索及全局搜索使用 `useWindowedCatalog`。网格高度和事件索引按服务端总量及绝对位置计算，不能用当前保留的 `items.length` 推导下一页偏移或选择索引。每个挂载列表保留最多3页，不活跃页 `gcTime: 0`；滚动及读取锚点各最多20个轻量条目。返回旧位置时按需补读，后续页失败不能卸载整个网格，首屏失败提供明确重试。

卡片数据在进入查询缓存前投影并检查单页1 MiB JSON编码预算；宽详情仍由GET读取。仅选中ID独立于卡片缓存。Shift采用半开绝对范围，逐页获取ID并比较读取修订、总数和端点；取消或结果变化不提交部分范围。只读返回仅刷新活动且过期的查询，不遍历已淘汰历史页。

导演、系列、机构、演员作品和清单详情的关联影片使用独立 `relatedVideoOffset` 保存条目位置。连续滚动按 60 项更新 URL，分页按所选页大小记录页首偏移。筛选或排序变化归零，非法参数规范化、总数缩小后回到有效页。导航到嵌套影片时保留该参数。该偏移不参与外层分类的 `facetOffset` 或清单主列表的 `playlistOffset`，避免混用列表位置。实现及验收见 [DG报告](performance/large-library-window-selection-results.md)。

影片内打开的末层演员使用 `actressVideoOffset`，不读取或校正父层的 `relatedVideoOffset`。两人的作品总数不同时，末层归零不能重置父层位置，父层也不能裁切末层偏移。打开另一位末层演员或关闭末层时只清除 `actressVideoOffset`，保留父层关联影片位置与其余筛选。

从演员作品卡片进入影片详情时，历史上一项保留原演员页、筛选和分页。作品页使用该演员的 `relatedVideoOffset`，详情返回和系统后退都回到原演员页。独立打开作品链接时，详情返回进入该演员的作品页。

影片详情顶栏显示当前媒体库。多库影片可在下拉菜单中选择目标库，打开该库中的同一影片，侧栏和资源作用域同步切换。切换写入一条历史记录并清空原列表 query。顶栏或系统后退回到切换前的详情。直接打开某一库的影片且没有上一项时，顶栏后退回到该库列表。

## 任务中心

`/tasks` 为概览，`tab=scan|scrape|subtitles|translation|notes` 选择分类。字幕和翻译均使用 `status=active|attention|finished` 记录状态筛选，缺省或未知值显示“进行中 / 暂停”。翻译页直接展示当前资料库中的影片翻译任务，字段勾选可跨页。分类切换由 `tasks/taskCenterRoutes.ts` 构建地址，未知分类回到概览。已有 `/pending` 及其影片／演员详情栈作为任务中心“待确认”分类继续使用，候选定位、分组分页和返回栈保持原合同；侧栏在两种路径下均高亮任务中心。角标点击固定进入概览，不继承上次的字幕筛选。

扫描列表使用 `/tasks?tab=scan`。从「最近扫描」或媒体库「来源与扫描」进入明细时，`scanTaskDetailPath(libraryId)` 生成 `/tasks?tab=scan&library=<id>`，展示该库最近一次扫描结果。无效的库 ID 回到扫描列表，已归档的库可从设置进入。「查看影片」进入 `/tasks/scan/:libraryId/video/:videoId`，演员详情再追加 `/actress/:actressId`。影片按路径中的媒体库读取。`ListDetailShell` 保留同一媒体库的明细视图，返回时保持分类、搜索、筛选、页码和滚动位置。没有可用历史记录时，返回对应库的扫描明细。新扫描结果按运行 ID 重置视图。进入待确认时，扫描项保留媒体库范围，刮削项按候选 ID 定位。

概览复用当前任务状态与待确认计数；“运行中”不计入排队或主动暂停，“需处理”包含资料确认组、字幕 failed／awaiting-save 与存在待处理字段或写入回执的影片翻译任务，每项只计一次。扫描不推测总文件数。首次进入页面通过只读快照获取正在执行的扫描；该快照不触发扫描。各任务服务持有执行与持久化，任务中心读取各自的状态。

字幕分类使用带计数的状态筛选与紧凑任务行。`status=finished` 对应“已完成”，只展示完成记录。每行对齐影片、生成进度、状态和主操作；另存、导出与移除收进更多菜单，完整错误和输出文件名在行内详情查看。删除字幕及移除任务在所属行确认，操作错误不显示到其他任务；默认标题缺失时优先用已有字幕文件名识别影片。
