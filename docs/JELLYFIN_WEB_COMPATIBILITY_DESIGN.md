# Javdex 网页服务的 Jellyfin API 兼容方案

桌面本地模式与独立服务端共用 Jellyfin API 适配层。播放器使用 Javdex 网页访问账密登录，可以浏览电影库和海报、播放本地原片并拖动进度条。首版以 Jellyfin 12.4.0 为接口对照，以 Infuse Direct Mode 实机验证为发布条件。 [固定版本 OpenAPI](https://ams1.mirror.jellyfin.org/main/files/releases/openapi/stable/jellyfin-openapi-12.4.json) · [架构决策](adr/0035-provide-jellyfin-access-on-web-endpoint.md) · [Infuse 实机验收](reviews/jellyfin-infuse-direct-mode.md)

跨设备续播、收藏、播放历史、多版本选片、转码和 HLS 属于后续范围。兼容范围覆盖电影库浏览、原片播放和同目录 SRT、ASS 外挂字幕。

## 入口和配置

| 宿主 | 播放器入口 | 对应改动 |
| --- | --- | --- |
| 桌面本地模式 | 现有网页服务端口的局域网 HTTP 地址 | 在「设置 → 网络 → 网页服务」加入播放器授权管理 |
| 独立服务端 | 现有托管网关同一端口的局域网 HTTP 或 HTTPS 地址 | 同步更新网关与业务层路由合同，通过现有可信桌面管理入口管理播放器授权 |

Jellyfin API 是网页服务的固有能力，在桌面本地模式和独立服务端均随网页服务一起启停。网页服务开启后，播放器可在现有入口手动填写主机和端口接入。Jellyfin 方法挂载在现有入口的根路径。

管理器按当前已激活业务发行的路由清单匹配 HTTP 方法与路径，业务进程继续校验局域网来源、Host、维护状态及播放器权限。HTTP 允许网页和 Jellyfin 只读访问，桌面管理、桌面播放凭据和更新接口继续使用现行 HTTPS 与凭据规则。路由清单从运行环境版本 2 开始随签名业务包发布。已有环境 1 的部署保留原卷并使用新镜像重建容器，镜像内业务程序会随网关切换。HTTPS 的证书须获播放器信任，默认自签名部署可通过局域网 HTTP 接入。 [服务端入口合同](SERVER_MODE_CONTRACT_INVENTORY.md) · [托管网关 ADR](adr/0031-manage-server-releases-inside-one-container.md) · [Firecore 证书校验说明](https://community.firecore.com/t/jellyfin-share-address-http-301-302-307-308-redirect-like-the-official-app-correctly-does/49956/5)

## 影片与媒体库映射

- 每个活动媒体库映射为一个电影库视图。视图列出未隐藏、且在该库登记了本地影片资源或受管理的 HTTP／HTTPS STRM 资源的成员。
- 每个媒体库成员拥有自己的 Jellyfin 影片 ID。同一部影片在两个媒体库都符合条件时，可以在跨库结果里出现两次。每条的 `ParentId`、详情、封面和串流权限都绑定所属媒体库。两条记录使用全局目录中的同一份影片资料。
- 以当前资料库 `catalogId` 为命名空间，按对象类型和内部标识派生符合 Jellyfin 格式的稳定 UUID。影片使用媒体库和影片的内部 ID，媒体源再加入所选影片资源 ID。反查走可重建索引，冷启动无需先浏览列表，文件请求按当前成员关系重新授权。
- 影片合并或移除后，按当前媒体库成员关系判断旧 ID 是否仍可访问。覆盖恢复切换资料库命名空间，旧影片和播放资源 ID 失效。普通重启、升级和资料编辑保留对应 ID。 [影片身份](adr/0015-separate-video-record-identity-from-business-identity.md) · [媒体库成员关系](adr/0023-share-catalog-metadata-across-media-libraries.md)
- 每个影片条目公开一个播放版本。有本地文件时优先选本地文件，否则选该成员登记的 STRM。两类资源分别按主资源优先、资源 ID 升序选择。选中的文件暂时离线时保留影片条目，播放请求返回资源暂不可用。
- 列表以数据库中的成员和资源记录为依据。访问详情、海报、播放信息和文件时重新核对可见成员及资源归属。本地串流复用根目录身份、文件描述符校验和 Range 传输。STRM 在同一边界内校验指针及其当前目标，认证后的取流请求以 307 转到源地址。播放器设备须可访问该地址；源站负责传输及字节范围支持。 [根目录身份](adr/0024-preserve-media-library-root-identity-continuity.md) · [局域网网页的资料与文件规则](LAN_WEB.md#浏览范围与播放)

## 播放器授权

`POST /Users/AuthenticateByName` 沿用网页账号校验和登录尝试预算，签发独立的随机只读令牌。Jellyfin 接口首版以 Jellyfin 12.4 的 `Authorization: MediaBrowser …` 为基线。播放器令牌只在 Jellyfin 路由验证，浏览器 Cookie、可信设备凭据和桌面播放凭据各自按原作用域验证。客户端上报的设备信息用于管理界面展示，授权身份以服务端签发的令牌为准。 [Jellyfin 12 认证变更](https://jellyfin.org/posts/jellyfin-release-12.0/) · [服务端认证实现](https://github.com/jellyfin/jellyfin/blob/v12.4/Jellyfin.Server.Implementations/Security/AuthorizationContext.cs)

- 提供独立的持久令牌摘要和播放器授权记录，沿用现有会话的原子写入与撤销机制。普通重启恢复播放器授权。退出登录或在可信桌面逐台撤销时，该设备后续的 Javdex 请求失效，宿主提供的在途文件流也会关闭。已重定向到源站的连接由源站控制。授权记录留在签发宿主。
- 具备设备 ID 的播放器重新验证密码后，按客户端和设备 ID 的摘要替换其旧授权。缺少有效设备 ID 时使用有期限的临时会话。旧版保存的授权仍可使用。播放器记录内容损坏时自动重置该记录，并保留普通网页与管理服务。
- 停用网页服务、修改网页账号密码及覆盖恢复资料库时，撤销全部播放器授权并关闭对应在途串流。恢复流程覆盖在线恢复和启动时补交已提交的恢复事务。
- 独立服务端需要持久凭据版本。环境变量密码每次启动都会生成新的随机盐，版本检查根据当前账号和可以跨重启比较的凭据校验材料判定配置是否变更。对配置中的显式密码摘要也要定义版本更新规则。持久化和日志仅使用所需的校验材料与令牌摘要。 [服务端配置](../apps/server/src/config.ts) · [会话实现](../packages/http/src/auth.ts) · [资料库恢复](../packages/library/src/catalog/catalogBackup.ts)
- 兼容 Windows 版网易爆米花在原片 URL 中传入的 `X-Emby-Token` 查询参数。仅 `/Videos/{id}/stream[.{container}]` 和 `/Items/{id}/File` 的 `GET` 和 `HEAD` 可在没有 `Authorization` 令牌时使用该参数，继续验证播放器会话和影片、片源权限。Javdex 生成的 URL 不包含播放器会话令牌。
- 外挂字幕下载接受播放器会话，以及字幕 `DeliveryUrl` 附带的单轨 `ApiKey`。该凭证绑定影片、片源、轨道、格式和字幕文件版本，播放器授权撤销后随之失效。同时提交会话令牌和单轨 `ApiKey` 时，两者须对应同一有效会话。为兼容原版 Jellyfin 的取流方式，局域网客户端也可不带凭据下载字幕，仅限下表的字幕路由。服务仍会校验影片可见性、片源归属和字幕文件身份。字幕地址不公开宿主路径或完整会话令牌。
- 桌面网页服务和托管网关按方法及路径识别 Jellyfin 请求。跨站 Jellyfin 请求进入业务层，由播放器凭据和资源权限控制访问。局域网、Host、网页来源及管理入口校验照常执行。字幕响应使用 `Cross-Origin-Resource-Policy: same-origin`。公开连接探测可在登录前使用，媒体资源中仅字幕下载支持无凭据访问。
- 已部署旧环境 2 网关时，本次兼容需要替换一次 Docker 镜像。保留资料卷和程序卷。业务版本相同且运行环境仍为 2 时，换镜像会启动新网关并继续使用原业务发行，需同时通过更高业务版本的镜像或签名包切换业务代码。后续常规 Jellyfin 路由继续随签名业务包更新。

## API 范围

下表是按 Jellyfin 12.4.0 定义选出的实现基线。Infuse 真机使用的路径和请求顺序以对照服务的实际观察为准。 [Jellyfin 12.4.0 OpenAPI](https://ams1.mirror.jellyfin.org/main/files/releases/openapi/stable/jellyfin-openapi-12.4.json) · [Firecore Direct Mode](https://support.firecore.com/hc/en-us/articles/360006462093-Streaming-from-Plex-Emby-and-Jellyfin)

| 链路 | 方法与路径 | Javdex 行为 |
| --- | --- | --- |
| 识别实例 | `GET` 和 `POST /System/Ping`、`GET /System/Info/Public`、`GET /System/Info`、`GET /Users/Public` | 公共探测返回实例信息和空的可选账号列表。详细实例信息要求播放器登录。默认 PascalCase，声明 CamelCase JSON profile 时切换字段格式。实例 ID 按资料库命名空间生成，地址基于经校验的请求入口 |
| 登录、识别当前用户、退出 | `POST /Users/AuthenticateByName`、`GET /Users/Me`、`GET /Users/{userId}`、`POST /Sessions/Logout` | 返回协议所需的只读用户与会话，使用独立播放器令牌。路径中的用户 ID 须与当前用户一致 |
| 浏览媒体库 | `GET /UserViews` 或 `GET /Users/{userId}/Views`，`GET /UserViews/GroupingOptions` | 返回当前可见的电影库视图。分组选项返回这些库的名称和 ID |
| 虚拟目录探测 | `GET /Library/VirtualFolders` | 按原版普通用户行为返回 `403`，保护宿主的目录配置 |
| 显示偏好 | `GET /DisplayPreferences/usersettings` | 校验当前用户及 `client`，返回只读的默认显示偏好 |
| 列表和详情 | `GET /Items`、`GET /Items/{itemId}` 及带 `/Users/{userId}` 前缀的对应路径 | 支持在当前可见范围按发行年份、发行日期、片商、标签、演员、影片 ID、最低社区评分、图片类型及只读观看状态筛选。社区评分采用资料库选定的默认站点评分，统一换算到 10 分制并用于展示、排序和筛选。筛选先于总数统计和分页。标题包含番号，`Path` 和 `MediaSources` 内只提供站内取流地址。原片缺失时仍返回影片资料 |
| 搜索与筛选选项 | `GET /Search/Hints`、`GET /Items/Filters`、`GET /Items/Filters2`、`GET /Items/Counts`、`GET /Studios`、`GET /Persons`、`GET /Genres` | 搜索联想返回匹配的电影。筛选选项和计数基于当前可见电影。片商、演员和导演来自目录关系。Javdex 标签通过 `Tags` 提供，`Genres` 类型列表目前为空 |
| 详情关联 | `GET /Items/{itemId}/Ancestors`、`GET /Items/{itemId}/Similar`、`GET /UserItems/{itemId}/UserData` | 返回所属媒体库、同库中共享系列或标签或演员的可见电影、影片的只读默认观看状态 |
| 人物和片商详情 | `GET /Items/{itemId}`、`GET /Persons/{name}`、`GET /Studios/{name}` | 使用目录已有的人物、片商名称和简介，演员带已有头像。详情和对应列表遵循同一可见本地电影范围 |
| 首页内容 | `GET /Items/Latest`、`GET /UserItems/Resume`、`GET /Items/Resume`、`GET /Users/{userId}/Items/Resume`、`GET /Shows/NextUp` | 最近添加返回当前可见电影库按入库时间倒序的影片数组。继续观看和下一集返回空列表，首版观看历史留在客户端 |
| 图片 | `GET /Items/{itemId}/Images`，`GET` 和 `HEAD /Items/{itemId}/Images/{type}[/{index}]` | 提供 `Primary`、`Backdrop` 和 `Screenshot`。横版主图从右侧裁成 2:3，已有竖版封面沿用原构图。背景优先使用在桌面选定的本地样张，其次使用第一张样张。单张图片可凭播放器令牌或短时 `tag` 读取。`tag` 绑定条目、图片类型、索引和素材版本，并随播放器授权撤销而失效 |
| 演员头像 | `GET` 和 `HEAD /Items/{personId}/Images/Primary` 及 `/Persons/{name}/Images/Primary`，均支持图像索引 `0` | 影片详情以 `People[].PrimaryImageTag` 提供头像信息，人物列表提供 `ImageTags.Primary`。仅提供可见本地影片所关联的现有演员头像。按 ID 可用播放器令牌或短时 `tag`，按名称使用播放器令牌 |
| 播放信息 | `GET` 和 `POST /Items/{itemId}/PlaybackInfo` | 返回选定片源的媒体信息与原片访问方式。本地资源探测轨道，STRM 提供直播放信息与同目录字幕。片源定位由服务端按资源身份完成 |
| 外挂字幕 | `GET` 和 `HEAD /Videos/{itemId}/{mediaSourceId}/Subtitles/{index}[/0]/Stream.{format}` | 在影片详情和播放信息中列出所选原片同目录的同名 SRT、ASS，包括 `*.zh-ja.ai.ass`、`*.ja.ai.ass`。允许无凭据只读下载，客户端提交凭据时仍需校验。环境 2 的路由清单随业务包更新 |
| 原片串流 | `GET` 和 `HEAD /Videos/{itemId}/stream[.{container}]` 及 `/Items/{itemId}/File` | 校验片源归属。对本地文件返回授权的原片字节，支持 `206`、`416` 和 HEAD。对 STRM 返回到源地址的 307 |
| 播放事件回执 | `POST /Sessions/Playing`、`POST /Sessions/Playing/Progress`、`POST /Sessions/Playing/Stopped` | 校验播放器令牌后返回 `204`。观看进度由客户端维护 |

站点评分缺失或超出可用范围时省略社区评分。历史导入中高于 5 且不超过 10 的评分保留原值。显示、筛选和排序使用同一结果。

列表接受 Jellyfin 12.4.0 的全部 30 个 `ItemSortBy` 值。默认、片名、入库时间、首映日期、社区评分、时长、发行年、片商和随机共 11 个键映射到实际排序，其中 `Default`、`Name` 与 `SortName` 共用片名顺序，`DateCreated` 与 `DateLastContentAdded` 共用入库顺序。其余键（包括 `CriticRating` 和 `VideoBitRate`）在当前适配中视为同分。并列时沿用请求中的后续排序键，只有同分键时按片名升序。随机排序使用播放器会话作为种子，目录内容一致时跨页顺序保持稳定，重新登录会生成新的种子。 [上游排序枚举](https://github.com/jellyfin/jellyfin/blob/v12.4/Jellyfin.Data/Enums/ItemSortBy.cs) · [Javdex 列表查询](../packages/http/src/jellyfin/catalogQuery.ts)

### 2026-12-04 API 缺口排查

使用 Jellyfin 12.4.0 实例导出的 OpenAPI 扫描全部 294 个路径模板和 364 个方法与路径组合。接入搜索、筛选、详情和备用取流接口前，有 27 个代表取值可进入适配层。匹配数包含返回只读默认值或 `403` 的路由，也包含仅支持一部分参数取值的模板。使用普通播放器账号在原版参考实例和 Windows 上的 Javdex 桌面调试服务对照状态码、响应形状和原片 Range。 [Jellyfin 12.4.0 OpenAPI](https://ams1.mirror.jellyfin.org/main/files/releases/openapi/stable/jellyfin-openapi-12.4.json)

| 链路 | 已确认的剩余差异或缺口 |
| --- | --- |
| 发现和连接探测 | 详细实例信息提供播放器需要的状态字段，省略宿主目录和内部配置 |
| 浏览、搜索与筛选选项 | `/Search/Hints` 覆盖电影结果。暂未提供按音轨和字幕语言筛选或基于 Jellyfin 独立类型的分类。`/Genres` 返回空集合 |
| 详情和图片 | 相似影片使用 Javdex 目录关系计算。图片使用当前资料库已有的封面和样张。章节图、标志和其他图片类型未覆盖 |
| 原片路径和播放模式 | `/Items/{id}/File` 与 `/Videos/{id}/stream[.{container}]` 共享原片传输。SRT 和 ASS 外挂字幕按文件原样交付。额外片段、字幕转换、Trickplay、转码和 HLS 未实现。离线下载禁用 |
| 授权和用户状态 | 保留 `MediaBrowser` 请求头，以及原片路由专用的 `X-Emby-Token` 查询参数。普通接口的 `ApiKey` 查询参数在原版可用，在 Javdex 返回 `401`。逐台撤销和只读权限仍适用。最近添加可用，续播、下一集和播放事件回执未持久化用户状态 |
| 媒体类型和管理 | 当前适配以本地电影为范围。剧集、音乐、直播、节目单、播放列表、多版本选片、用户和系统管理不在现有实现范围 |

`GET /Items` 的 88 个上游查询参数按当前行为归类。重复或逗号分隔的年份、ID、类型、排序和筛选枚举共用解析。`Ids` 和 `ExcludeItemIds` 只匹配当前可见的电影条目，媒体库范围和其他筛选同时生效。`IsPlayed=true`、`IsFavorite=true` 及要求收藏、续播、点赞、踩或影评人评分的条件返回空结果，符合当前只读状态与缺少影评人评分的目录。`Limit` 允许 `0` 至 `1000`，原版接受的 `-1` 在 Javdex 返回 `400`。

| 行为 | 参数 |
| --- | --- |
| 已处理 | `userId`、`parentId`、`startIndex`、`limit`、`searchTerm`、`sortBy`、`sortOrder`、`isMovie`、`includeItemTypes`、`excludeItemTypes`、`mediaTypes`、`filters`、`isPlayed`、`isFavorite`、`ids`、`excludeItemIds`、`years`、`minCommunityRating`、`minCriticRating`、`enableUserData`、`tags`、`person`、`personIds`、`personTypes`、`studios`、`studioIds`、`minPremiereDate`、`maxPremiereDate`、`hasOverview`、`nameStartsWithOrGreater`、`nameStartsWith`、`nameLessThan`、`imageTypes`、`imageTypeLimit`、`enableImageTypes`、`enableTotalRecordCount`、`enableImages` |
| 部分处理 | `fields` 支持目录映射中已有的字段。类型筛选以当前适配暴露的电影与视频为范围。`recursive` 随扁平电影目录处理，指定为 `false` 也不会改走物理目录树 |
| 当前目录无匹配类型 | `genres`、`genreIds`、`isSeries=true`、`isNews=true`、`isKids=true`、`isSports=true` 返回空结果 |
| 尚未处理的元数据和时间条件 | `maxOfficialRating`、`minOfficialRating`、`hasOfficialRating`、`hasParentalRating`、`officialRatings`、`hasImdbId`、`hasTmdbId`、`hasTvdbId`、`artists`、`excludeArtistIds`、`artistIds`、`albumArtistIds`、`contributingArtistIds`、`albums`、`albumIds`、`minDateLastSaved`、`minDateLastSavedForUser` |
| 尚未处理的媒体和层级条件 | `hasThemeSong`、`hasThemeVideo`、`hasSubtitles`、`hasSpecialFeature`、`hasTrailer`、`adjacentTo`、`indexNumber`、`parentIndexNumber`、`isHd`、`is4K`、`locationTypes`、`excludeLocationTypes`、`isMissing`、`isUnaired`、`videoTypes`、`isLocked`、`isPlaceHolder`、`collapseBoxSetItems`、`minWidth`、`minHeight`、`maxWidth`、`maxHeight`、`is3D`、`seriesStatus`、`audioLanguages`、`subtitleLanguages` |

Windows 桌面调试服务使用一个 397 部影片的库验证了全部 30 个排序选项。随机顺序分 8 页读取与一次性读取一致，397 个条目 ID 均唯一。按 ID 纳入或排除、只读状态和评分条件也已验证。桌面请求回归还检查筛选先于计数及分页、跨库 ID 与隐藏条目的可见性。iPad Infuse 上本轮排序修复、独立服务端实机连接与不同容器的播放和拖动仍需验收。 [Infuse 实机记录](reviews/jellyfin-infuse-direct-mode.md)

## 实施顺序

1. **固定对照用例。** 运行固定版本 Jellyfin，用合成影片、海报和多个测试媒体库构造真实响应。通过 Infuse Direct Mode 验证基线，记录登录、浏览、海报、播放及拖动涉及的接口、令牌传递和格式要求。
2. **实现共享适配。** 在 `packages/http` 加入独立路由、请求验证、只读 DTO、授权及文件传输接入。目录查询复用现有查询 worker 与可见性规则。图片和资源访问复用共享目录与文件校验。
3. **装配宿主。** 桌面本地和独立服务端注入当前资料库身份及授权存储。将 Jellyfin 路由接入现有网页服务启停流程，在网页服务设置中提供播放器授权管理。托管网关使用共享的精确匹配规则，并同步更新构建产物及公开路由测试。
4. **验证并发布。** 运行接口对照、共享测试、桌面回归、独立服务端容器检查和 Infuse 实机验证。发布前把已验证的操作、支持范围及连接方式并入公开文档。 [网页服务入口](LAN_WEB.md) · [服务端验证入口](SERVER_MODE_NEXT_STEPS.md#验证入口与证据边界) · [界面规范](UI_DESIGN_GUIDELINES.md)

## 发布验收

| 层级 | 必须保存的结果 |
| --- | --- |
| 协议对照 | 固定的 Jellyfin 12.4.0 参考实例与测试数据。比对方法、状态、JSON 字段语义、分页、海报、媒体信息与 Range。对照包括未授权、无效参数和无效范围 |
| 目录与文件 | A 库可见而 B 库隐藏、两库各有本地资源、只有 STRM、主资源为 STRM 但有本地副本、磁盘离线。验证冷启动直接请求既有 ID、资源删除及覆盖恢复后旧 ID 失效 |
| 授权与网关 | 新旧部署均验证 Jellyfin API 随网页服务一起启停。相同环境变量账密下正常重启保留授权，退出、逐台撤销、停用网页服务、实际修改账密和恢复后失效。撤销中止相关串流。验证浏览器配对、不同令牌的作用域，以及托管版 HTTPS 与 HTTP 白名单 |
| 真实播放器 | Infuse Direct Mode 在桌面本地与独立服务端各跑通手动添加、登录、库浏览、海报、本地原片起播和前后拖动。至少测试可由设备解码的 MP4 与 MKV 样本，记录设备、系统、Infuse 版本、Javdex 构建及传输方式。独立服务端的 HTTPS 路径另用受客户端信任的证书验收 |
| 工程验证 | 从根目录运行 `npm run typecheck`、`npm run check:http-boundaries`、`npm run check:http-node-load`、相关桌面 HTTP 测试、`npm run server:test` 和 `npm run server:updater:test`。用同一源码构建实际容器做发布验收，并记录镜像及安装产物版本 |

在发布记录中分别标明协议验证、测试覆盖和实机结果。Infuse 任一首版主链路受阻时，先记录实际请求与缺口，处理后再声明支持该部署。 [Javdex 发布规范](VERSIONING_AND_RELEASE.md) · [Firecore 发布记录](https://firecore.com/releases)

### 容器回归

从仓库根目录构建 Linux 镜像，再用 Docker 和 FFmpeg 运行 Jellyfin API 回归。脚本会生成 MP4、MKV 和海报，启动独立的临时容器，通过管理接口入库，并用实际公开网关检查 HTTP、HTTPS、原片读取、授权撤销与统一停用。

```sh
npm run server:build
docker build -t javdex-jellyfin-validation .
node --require ./scripts/register-test-paths.cjs --import tsx scripts/jellyfin-container-smoke.mjs javdex-jellyfin-validation
```

传入环境 1 的旧镜像作为第二个参数，增加同一业务版本的换镜像回归。脚本先由旧网关拒绝签名的环境 2 业务包，再用同一组测试卷重建容器，核对资料库身份、影片 ID、网页授权和管理配对，并验证 Jellyfin 首次连接。

### 2026-12-02 协议核对记录

- 固定 Jellyfin 12.4.0 参考镜像摘要为 `sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771`。使用两个电影库、JPEG 海报和 H.264/AAC 的 MP4、MKV 样本核对登录、当前用户、媒体库、列表分页、详情、主图、播放信息、串流与退出。公开发现响应使用 camelCase，授权接口返回 PascalCase。两种影片都返回 `206`，超出范围都返回 `416`，HEAD 无响应体。参考服务对 `Limit=-1` 返回 `200`，Javdex 对越界分页返回 `400`。
- 基于 `b25c32ec` 的 Javdex 开发构建已通过 Linux arm64 容器回归。本地镜像 ID 为 `sha256:9a35d6049825264a82885be9fe15d3ea3dd3d2b203271b9f24f6e0be43d91c60`。回归通过实际 HTTP 网关和证书固定的 HTTPS 连接运行，覆盖媒体读取、授权重启保留、逐台撤销、统一停用和环境变量密码变更。
