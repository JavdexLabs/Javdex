# Javdex 网页服务的 Jellyfin API 兼容方案

桌面本地模式与独立服务端共用 Jellyfin API 适配层。播放器使用 Javdex 网页访问账密登录，可以浏览电影库和海报、播放本地原片并拖动进度条。首版以 Jellyfin 12.4.0 为接口对照，以 Infuse Direct Mode 实机验证为发布条件。 [固定版本 OpenAPI](https://ams1.mirror.jellyfin.org/main/files/releases/openapi/stable/jellyfin-openapi-12.4.json) · [架构决策](adr/0035-provide-jellyfin-access-on-web-endpoint.md) · [Infuse 实机验收](reviews/jellyfin-infuse-direct-mode.md)

跨设备续播、收藏、播放历史、多版本选片、外挂字幕交付、转码和 HLS 属于后续范围。首版兼容承诺覆盖本方案的电影库浏览和原片播放流程。

## 入口和配置

| 宿主 | 播放器入口 | 对应改动 |
| --- | --- | --- |
| 桌面本地模式 | 现有网页服务端口的局域网 HTTP 地址 | 在「设置 → 网络 → 网页服务」加入播放器授权管理 |
| 独立服务端 | 现有托管网关同一端口的局域网 HTTP 或 HTTPS 地址 | 同步更新网关与业务层路由合同，通过现有可信桌面管理入口管理播放器授权 |

Jellyfin API 是网页服务的固有能力，在桌面本地模式和独立服务端均随网页服务一起启停。网页服务开启后，播放器可在现有入口手动填写主机和端口接入。Jellyfin 方法挂载在现有入口的根路径。

管理器和业务进程分别匹配明确的 HTTP 方法与路径，沿用局域网来源、Host、维护状态及转发校验。HTTP 允许网页和 Jellyfin 只读访问，桌面管理、桌面播放凭据和更新接口继续使用现行 HTTPS 与凭据规则。托管版首发包含新网关的容器镜像及匹配的业务构建，运行环境版本为 2。HTTPS 的证书须获播放器信任，默认自签名部署可通过局域网 HTTP 接入。 [服务端入口合同](SERVER_MODE_CONTRACT_INVENTORY.md) · [托管网关 ADR](adr/0031-manage-server-releases-inside-one-container.md) · [Firecore 证书校验说明](https://community.firecore.com/t/jellyfin-share-address-http-301-302-307-308-redirect-like-the-official-app-correctly-does/49956/5)

## 影片与媒体库映射

- 每个活动媒体库映射为一个电影库视图。视图列出未隐藏、且在该库登记了至少一条本地影片资源的媒体库成员。STRM 和其他链接仍按各自资源类型处理。
- 每个媒体库成员拥有自己的 Jellyfin 影片 ID。同一部影片在两个媒体库都符合条件时，可以在跨库结果里出现两次。每条的 `ParentId`、详情、封面和串流权限都绑定所属媒体库。两条记录使用全局目录中的同一份影片资料。
- 以当前资料库 `catalogId` 为命名空间，按对象类型和内部标识派生符合 Jellyfin 格式的稳定 UUID。影片使用媒体库和影片的内部 ID，媒体源再加入所选影片资源 ID。反查走可重建索引，冷启动无需先浏览列表，文件请求按当前成员关系重新授权。
- 影片合并或移除后，按当前媒体库成员关系判断旧 ID 是否仍可访问。覆盖恢复切换资料库命名空间，旧影片和播放资源 ID 失效。普通重启、升级和资料编辑保留对应 ID。 [影片身份](adr/0015-separate-video-record-identity-from-business-identity.md) · [媒体库成员关系](adr/0023-share-catalog-metadata-across-media-libraries.md)
- 每个影片条目只公开一个本地播放版本。优先选同库的本地主影片资源。主影片资源为 STRM 等链接或尚未设置时，在该成员的本地资源中按资源 ID 升序选第一条。选择只影响 Jellyfin 播放。选中的文件暂时离线时保留影片条目，播放请求返回资源暂不可用。
- 列表以数据库中的成员和资源记录为依据。访问详情、海报、播放信息和文件时重新核对可见成员及资源归属。串流使用现有媒体库根目录身份和打开后文件描述符校验，成功后交给现有 Range 传输逻辑。 [根目录身份](adr/0024-preserve-media-library-root-identity-continuity.md) · [局域网网页的资料与文件规则](LAN_WEB.md#浏览范围与播放)

## 播放器授权

`POST /Users/AuthenticateByName` 沿用网页账号校验和登录尝试预算，签发独立的随机只读令牌。Jellyfin 接口首版以 Jellyfin 12.4 的 `Authorization: MediaBrowser …` 为基线。播放器令牌只在 Jellyfin 路由验证，浏览器 Cookie、可信设备凭据和桌面播放凭据各自按原作用域验证。客户端上报的设备信息用于管理界面展示，授权身份以服务端签发的令牌为准。 [Jellyfin 12 认证变更](https://jellyfin.org/posts/jellyfin-release-12.0/) · [服务端认证实现](https://github.com/jellyfin/jellyfin/blob/v12.4/Jellyfin.Server.Implementations/Security/AuthorizationContext.cs)

- 提供独立的持久令牌摘要和播放器授权记录，沿用现有会话的原子写入与撤销机制。普通重启恢复播放器授权。退出登录或在可信桌面逐台撤销时，只撤销对应播放器授权并关闭其在途串流。授权记录留在签发宿主。
- 停用网页服务、修改网页账号密码及覆盖恢复资料库时，撤销全部播放器授权并关闭对应在途串流。恢复流程覆盖在线恢复和启动时补交已提交的恢复事务。
- 独立服务端需要持久凭据版本。环境变量密码每次启动都会生成新的随机盐，版本检查根据当前账号和可以跨重启比较的凭据校验材料判定配置是否变更。对配置中的显式密码摘要也要定义版本更新规则。持久化和日志仅使用所需的校验材料与令牌摘要。 [服务端配置](../apps/server/src/config.ts) · [会话实现](../packages/http/src/auth.ts) · [资料库恢复](../packages/library/src/catalog/catalogBackup.ts)
- 兼容 Windows 版网易爆米花在原片 URL 中传入的 `X-Emby-Token` 查询参数。仅原片路由的 `GET` 和 `HEAD` 可在没有 `Authorization` 令牌时使用该参数，继续验证播放器会话和影片、片源权限。Javdex 生成的 URL 不包含播放器会话令牌。

## API 范围

下表是按 Jellyfin 12.4.0 定义选出的实现基线。Infuse 真机使用的路径和请求顺序以对照服务的实际观察为准。 [Jellyfin 12.4.0 OpenAPI](https://ams1.mirror.jellyfin.org/main/files/releases/openapi/stable/jellyfin-openapi-12.4.json) · [Firecore Direct Mode](https://support.firecore.com/hc/en-us/articles/360006462093-Streaming-from-Plex-Emby-and-Jellyfin)

| 链路 | 方法与路径 | Javdex 行为 |
| --- | --- | --- |
| 识别实例 | `GET /System/Info/Public` | 仅在网页服务启用时返回兼容所需的公开实例信息。实例 ID 按当前资料库命名空间生成，地址基于经校验的请求入口 |
| 登录、识别当前用户、退出 | `POST /Users/AuthenticateByName`、`GET /Users/Me`、`GET /Users/{userId}`、`POST /Sessions/Logout` | 返回协议所需的只读用户与会话，使用独立播放器令牌。路径中的用户 ID 须与当前用户一致 |
| 浏览媒体库 | `GET /UserViews` 或 `GET /Users/{userId}/Views` | 返回当前可见的电影库视图 |
| 列表和详情 | `GET /Items`、`GET /Items/{itemId}` 及带 `/Users/{userId}` 前缀的对应路径 | 列表支持搜索、排序、分页和 `Years` 发行年份筛选。多个年份可用逗号分隔或重复传入 `Years`，筛选先于总数统计和分页。显示标题包含番号。单项详情返回影片资料、用户状态和可用原片的基本信息。原片缺失或媒体库目录不可用时仍返回影片资料 |
| 继续观看 | `GET /Items/Resume` 或 `GET /Users/{userId}/Items/Resume` | 校验当前用户后返回空列表。首版观看历史留在客户端 |
| 海报 | `GET` 和 `HEAD /Items/{itemId}/Images/Primary` | 主图读取允许跨站请求，继续校验播放器令牌或短时 `tag`。横版封面从右侧裁成 2:3 的影片主图，已有竖版封面沿用原构图。`tag` 只授权读取对应条目的当前主图，并随播放器授权撤销而失效 |
| 播放信息 | `GET` 和 `POST /Items/{itemId}/PlaybackInfo` | 返回选定本地影片资源的媒体信息与原片访问方式。轨道探测达到读取或时间限制时仍返回已知的直播放信息。文件定位由服务端按资源身份完成 |
| 原片串流 | `GET` 和 `HEAD /Videos/{itemId}/stream` 及 `/Videos/{itemId}/stream.{container}` | 按 `static=true` 的原片语义传输，使用无扩展名路径或原文件扩展名。支持 `206`、`416` 和 HEAD 无响应体。校验播放的资源属于该影片条目 |
| 播放事件回执 | `POST /Sessions/Playing`、`POST /Sessions/Playing/Progress`、`POST /Sessions/Playing/Stopped` | 校验播放器令牌后返回 `204`。观看进度由客户端维护 |

首版将 Jellyfin 的偏移量和页大小落实到共享查询层，保留稳定的排序次键和正确的总记录数。浏览器继续用现有固定分页。按支持清单实现查询参数和字段，使用上游对照确认边界和错误响应。当前查询及 DTO 可作为改动入口。 [浏览查询](../packages/http/src/catalogQueryReader.ts) · [浏览数据合同](../packages/contracts/src/webTypes.ts)

若实机还请求图片索引变体、库级快捷列表、在线播放所需的下载路径或会话上报，按用途确认是否属于首版主链路，再记入接口覆盖表。跨设备观看状态仍按已确定的首版范围处理。保留经脱敏的请求方法、路径、参数名及结果，便于固定版本回归。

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
node --import tsx scripts/jellyfin-container-smoke.mjs javdex-jellyfin-validation
```

### 2026-12-02 协议核对记录

- 固定 Jellyfin 12.4.0 参考镜像摘要为 `sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771`。使用两个电影库、JPEG 海报和 H.264/AAC 的 MP4、MKV 样本核对登录、当前用户、媒体库、列表分页、详情、主图、播放信息、串流与退出。公开发现响应使用 camelCase，授权接口返回 PascalCase。两种影片都返回 `206`，超出范围都返回 `416`，HEAD 无响应体。参考服务对 `Limit=-1` 返回 `200`，Javdex 对越界分页返回 `400`。
- 基于 `b25c32ec` 的 Javdex 开发构建已通过 Linux arm64 容器回归。本地镜像 ID 为 `sha256:9a35d6049825264a82885be9fe15d3ea3dd3d2b203271b9f24f6e0be43d91c60`。回归通过实际 HTTP 网关和证书固定的 HTTPS 连接运行，覆盖媒体读取、授权重启保留、逐台撤销、统一停用和环境变量密码变更。
