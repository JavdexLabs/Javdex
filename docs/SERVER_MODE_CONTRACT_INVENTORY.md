# 服务端实现与合同

已发布的 0.10.2 使用资料库 Schema 26。视频笔记增强与影片清单手动排序共用开发版 Schema 27，桌面云端模型文档格式仍为 4。本页集中维护架构、功能接线及合同导航；部署步骤见 [操作说明](SERVER_MODE.md)，功能与验收边界见 [当前状态](SERVER_MODE_NEXT_STEPS.md)，原始发行及一次整套替换见[发布记录](reviews/README.md)。合同描述不自动构成任何新增 GUI 或硬件验收结论。

0.9.0 的维护改动包括影片来源分页及生命周期预览／提交结果运行时校验，以及桌面/服务端共用 `videoQueryService`；既有输入、授权、事务与本地/远程路径策略继续有效。单容器托管更新采用独立协议，不扩大普通管理接口的跨版本兼容范围。

权威实现是 TypeScript，而不是本文件：

- IPC 去向：[`packages/contracts/src/inventory/ipcDisposition.ts`](../packages/contracts/src/inventory/ipcDisposition.ts)
- 管理用例元数据：[`packages/contracts/src/manage/operations.ts`](../packages/contracts/src/manage/operations.ts)
- 管理输入 schema：[`packages/contracts/src/manage/inputs.ts`](../packages/contracts/src/manage/inputs.ts)
- 桌面端口：[`apps/desktop/src/main/application/catalogBackend.ts`](../apps/desktop/src/main/application/catalogBackend.ts)

字段级请求以输入 schema 为准，权限、版本依赖和完成边界以 operations 为准；不手工复制完整端点表。原 S01 清点及研究背景保留在 [历史归档](archive/server-mode/README.md)。

## 版本与升级合同

| 对象 | 约定与权威入口 |
|---|---|
| 资料库 | [migrations.ts](../packages/library/src/db/migrations.ts) 的 `CURRENT_SCHEMA_VERSION = 28`。历史升级见[开发指南](DEVELOPMENT.md#数据格式与数据库迁移)。不接受更高版本或不完整开发快照，不允许手降 `user_version` |
| 模型配置 | [modelManagementTypes.ts](../packages/contracts/src/modelManagementTypes.ts) 的 `MODEL_MANAGEMENT_SCHEMA_VERSION = 4`；属于桌面配置，不是服务端 schema，也不包含在资料库备份中 |
| 普通业务会话 | 桌面与当前服务端业务/网页包同源码版本；不匹配时不打开本机权威库、不自动回退连接 |
| 独立更新协议 | 协议 1，`node22-bookworm-v1`，Linux amd64/arm64；可跨业务版本使用；与业务共用统一 HTTPS 入口，按可信设备授权 |
| 镜像环境门禁 | 镜像管理器通过 HTTPS 公开只读 `GET /runtime/v1/info`。当前源码 `environmentVersion = 2`，须与客户端及签名升级清单严格相等。业务版本或镜像标签无法代替环境查询 |
| 业务更新附件 | 每架构一个 `Javdex-server-<version>-linux-<arch>.javdex-update`；签名约束迁移来源/目标、构建、平台、运行环境、大小、摘要及期限，信任根来自管理器而非上传包 |
| 版本选择 | 在线读取当前客户端版本的 Release tag（含预发布）；离线、准备和安装须匹配同一版本。SemVer 只接受更高版本，同版本重装与降级拒绝，正式 0.8.0 的来源 schema 必须为 19 |

0.9.0 发布脚本为目标 schema 21 声明来源 schema 19/20/21；实际安装仍须通过版本、结构与身份检查。0.8.0 镜像先由管理员更换运行外壳并新增 `/program`，空卷从镜像种子初始化；已有托管程序卷则保留业务选择，再经签名更新切换。基础镜像标签不等于实际业务版本，管理器不能通过业务包自更新。升级前备份与回退边界见 [服务端更新](SERVER_UPDATE.md#部署与首次采用)。

## 工程默认（可实测后调整，不得静默截断）

限额来源：[protocol/limits.ts](../packages/contracts/src/protocol/limits.ts) 与 [protocol/backup.ts](../packages/contracts/src/protocol/backup.ts)。

| 限额 | 值 |
|---|---|
| JSON 请求 | 1 MiB UTF-8 |
| 分页 | 默认 50，最大 200 |
| 直接 ID 数组 | 最大 200；更大选择先建服务端 target list |
| 图片上传流 | 每图 32 MiB |
| 已存资源读取 | 仍为现有 64 MiB 编码上限 |
| 像素预算 | 现有 64M 像素 |
| 领取凭据 / 计划 | 10 分钟 |
| 播放凭据 | 12 小时固定 |
| 未消费上传 | 24 小时 |
| 备份包 / 展开内容 / 传输块 | 分别最大 64 GiB / 64 GiB / 8 MiB |
| 设备管理秘密 | ≥32 字节系统安全随机，服务端只存摘要；桌面主进程加密保存。更新查询实时设备状态，不再生成或使用独立更新 token |

本地 `VIDEO_LIST` 已有每页 200 条上限，与管理分页上限对齐。现有刮削批次 IPC 可带最多 10000 个 ID；远程管理改为 target list，不把该 IPC 上限搬上 HTTP。

## 合同分层

托管管理器的单一公共端口按首包识别 HTTP 与 TLS。环境 2 的 HTTP 网关按当前已激活业务发行的 `browser-routes.json` 放行网页和 Jellyfin 请求。清单由 [Web 与 Jellyfin 路由定义](../packages/http/src/browserRoutes.ts) 生成，签名业务包的发行描述记录其摘要，网关只接受指定方法和有限的路径模板。业务进程完成验证和激活后，管理器才启用该发行的清单。网关对清单中的 Jellyfin 路由转发跨站请求，业务服务继续验证播放器凭据和资源权限。部署了旧环境 2 网关时，需要更换镜像并切换到支持此规则的业务发行。

管理、客户端播放、令牌领取、运行环境及更新接口均由网关固定为 HTTPS。管理器清理外部转发头，按真实 socket 协议注入带内部令牌的协议元数据。业务层验证后再次限制 HTTP 路由，不能借 Cookie、设备凭据或伪造头扩权。内部业务监听为回环端口。Web 两种协议共用会话及不带 `Secure` 的 Cookie，保留 `HttpOnly`、`SameSite=Strict`、有效期与撤销语义。桌面配置的公共地址继续使用 HTTPS。

桌面字幕队列的检查、读取和保存沿用 HTTPS `/manage/v1/` 入口。服务端校验资源归属、媒体根及文件修订。普通视频和 STRM 的字幕管理可在片源同目录列出、读取、关联和删除 SRT／ASS，上传时保存副本。单个文件上限 4 MiB，上传操作采用独立的 JSON 传输上限以容纳编码开销。已存在同名文件且字节相同时可重试关联或发布，删除和替换必须核对用户确认的修订。桌面读取握手能力决定普通视频是否能管理字幕文件，旧业务包沿用已有成品操作。Jellyfin 继续通过环境 2 的只读接口提供字幕。

| 层 | 位置 | 调用方 |
|---|---|---|
| 桌面 API | 现有 `*IpcContract.ts` + `desktop/session|capabilities|settings` | renderer / preload |
| 后端端口 | `apps/desktop/src/main/application/catalogBackend.ts` | 桌面 application / workflows |
| HTTP 管理 | `manage/operations.ts` + `manage/inputs.ts` | RemoteCatalogBackend、server |
| HTTP 浏览 | `webTypes.ts` / `browser/dto.ts` | 只读网页；独立白名单 |
| 托管更新 | `serverUpdateTypes.ts` + 统一 HTTPS 入口 | 桌面主进程；按同一设备凭据授权业务与更新；网页凭据不授权 |

页面只提供业务目标、原版本和用户选择。writer token、HTTP 头、任意服务地址不进入 renderer。本地适配器直接调 library，不创建 localhost HTTP，也不模拟 writer token。

服务端来源目录选择使用 `libraries.browseMount` 只读操作，仅列出部署配置 `mediaMounts` 的挂载及其中的普通子目录。`libraries.addRoot` 接收挂载名与相对路径，服务端再次解析、拒绝越界和符号链接目录后写入根标记；客户端路径不作为服务端主机路径使用。

## 媒体库类型、播放版本与补图（0.10.0）

- 个人拍摄库由服务端扫描时直接导入符合条件的新文件。缺失记录保留原绑定。桌面本地扫描与远程扫描使用同一套规则。
- `playback:probeResolution` 仅供桌面按需探测单个资源。远程库文件复用会话级原文件播放授权。STRM 和 HTTP(S) 外部链接使用现有 `videos.getResource` 取得的地址，由桌面 libmpv 直接读取，无需服务器转发或解码。探测只更新草稿，仍通过 `videos.organize` 保存。
- 清晰度为空时，`videos.getResource` 同时返回影片版本 `videoVersion`。内置播放用打开时的 V 调用 `videos.fillMissingResourceQuality`，仅提交库、影片、资源 ID、资源地址摘要和视频宽高。资料库在写入事务中检查版本、有效归属、资源状态和地址摘要，按尺寸生成标签，仅补空值，成功后递增 V。旧服务端未返回版本时跳过补齐，正常播放不受影响。
- `videos.organize` 按影片版本 V 和编辑开始时的播放快照校验。提交内容必须完整覆盖当前库内这部影片的资源，主资源指向默认版首盘。个人拍摄影片通过 `videos.importResource` 手动新建时必须提供标题和播放资源。
- 个人拍摄影片选帧时，桌面主进程可通过 `videos.getResource` 的 `includeFileRevision` 请求受管文件的版本摘要。保存前再次比对摘要，文件被替换、STRM 目标变化或无法核验时拒绝保存旧帧。普通直链只校验资源和地址。
- 新建个人拍摄库或将空库切换为个人拍摄时，省略 `autoPersonalCover` 会默认开启自动补图并绑定当前可信设备。显式传入 `false` 可关闭。其他编辑保留原设置和执行设备。
- `libraries.coverTargets` 不指定库时只读取分配给当前可信设备的待补影片，指定库时供手动补图使用。`libraries.fillCover` 使用影片版本 V，支持准备、跳过和提交上传结果。桌面通过授权流取帧，服务器复核来源、封面和自动任务归属。手动清空封面沿用 `videos.edit` 的 `cover.kind = 'clear'`。详见[首版操作与验收](MEDIA_LIBRARY_FIRST_RELEASE.md)。

## 视频笔记（开发版）

> [片段页](CLIPS_PAGE_DESIGN.md)与全局笔记搜索共用查询与永久删除合同。标签、收藏、删除等批量修改仍限 200 条，完整结果连播和多选连播不受此限制。权限边界保持不变，删除规则见 [ADR-0044](adr/0044-keep-note-types-stable-and-delete-explicitly.md)。

[管理操作](../packages/contracts/src/manage/operations.ts)中的 `notes.*` 只对可信桌面设备开放。影片笔记归属影片，片段笔记额外绑定一条资源和盘内毫秒位置。标签词库与影片共用，关联与计数分开。浏览 Web 与 Jellyfin 不提供笔记、笔记计数或仅用于笔记的标签。

- [读写服务](../packages/library/src/catalog/videoNoteService.ts)由本机与远程后端共用。单条更新与永久删除用 `expectedVersions.N` 校验代次和修订。批量操作逐条检查选中时的版本，最多 200 条。[操作回执](../packages/library/src/catalog/catalogVideoNotes.ts)只保留标识和版本或操作结果，避免留存笔记正文。
- [影片队列选片](../packages/library/src/db/videoSelectionPage.ts)通过 `videos.selectionPage` 按同一读取修订分页取得影片和所属库，队列搜索可按 ID 读取番号和片名。`videos.selectionCards` 按当前窗口返回卡片、版本和可用性。两项均需要管理读取权限。队列、当前位置和播放模式留在桌面，Web 与 Jellyfin 无对应查询。
- [保存为清单](../apps/desktop/src/main/player/saveFilmQueue.ts)使用 `playlists.saveSelection`，仅提交按编排顺序选择的影片 ID。每批最多 200 部，追加时核对清单的代次与修订。已收录影片不重复追加，过期写入停止，已提交批次保留。整库备份仅包含资料库清单。
- [片段清单](../packages/library/src/catalog/clipPlaylistService.ts)按清单修订号检查写入。手动清单保存去重的有序成员，智能清单与片段页共用[筛选查询](../packages/library/src/catalog/videoNoteQuery.ts)。结果连播在同一读事务内取得全量有序身份和区间。取消后丢弃过期响应，不提交部分队列。`notes.source` 返回不含文件路径的来源身份，时间引用由桌面校验后播放。
- [正式截图](../packages/library/src/catalog/videoNoteScreenshots.ts)通过 `noteScreenshot` 上传，提交时与笔记及清单变更一起校验并写入。同一份上传只能绑定一次。保存原图时记录明文 SHA-256，导出笔记和校验整库备份时再次核对，避免把已损坏的原图当成完整副本。`note_screenshots/` 中的文件和使用它们的封面仅供可信桌面端读取。设备切换、撤权或恢复后需重新核对权限。笔记截图草稿不通过管理 API 共享。
- 校时和 ZIP 导入按预览摘要复核，导入不会覆盖冲突项。移除资源和删除影片均在提交前校验笔记影响范围。导出文件和选择文件的对话框由[桌面主进程](../apps/desktop/src/main/ipc/videoNoteFiles.ts)管理。大文件分批传输，导入前重新核对所有批次，每批独立提交。[ZIP 读写](../apps/desktop/src/main/ipc/videoNoteArchive.ts)仅处理清单与笔记数据和附件，写入前复核清单文件和图片内容。
- 整库备份保留正式笔记、截图、资源身份、手动清单顺序、智能清单规则，不含本机草稿、偏好和缩略图。恢复生成新的资料库身份，已有草稿和导入预览与新库隔离。缺失文件和目录映射规则见 [ADR-0039](adr/0039-protect-video-notes-during-cleanup.md)。

## 共享用例与结果校验

本地与服务端共用以下用例与结果合同：

- 影片详情由 [videoDetailProjection.ts](../packages/library/src/catalog/videoDetailProjection.ts) 统一拼装；本地与服务端只分别提供路径展示策略。播放仍使用资源 ID/定位摘要，不执行展示路径。
- 演员编辑由 [catalogActressEdit.ts](../packages/library/src/catalog/catalogActressEdit.ts) 统一版本检查、头像准备、单次资料更新与回执。旧本地 IPC 无 A 的兼容只在本地适配器启用，HTTP 的 A 保护不变。
- [catalogDetailSchemas.ts](../packages/contracts/src/catalogDetailSchemas.ts) 定义影片/演员详情字段并推导类型；[actressEditContract.ts](../packages/contracts/src/actressEditContract.ts) 定义共用编辑字段与结果。远程适配器校验这些实际 JSON，错误报告字段位置，不使用默认值掩盖缺失必填字段。

- 清单正式应用共同调用 [playlistImportWrite.ts](../packages/library/src/catalog/playlistImportWrite.ts)，桌面 Repository 保留工作状态与预览校验，不再自行写正式清单/影片/链接。宿主固定保留本地追加/自动建片与远程限制，以及复用影片的归属策略差异。
- 清单详情和分页字段见 [playlistSchemas.ts](../packages/contracts/src/playlistSchemas.ts)，导入结果见 [playlistImportCommit.ts](../packages/contracts/src/playlistImportCommit.ts)，远程均解析实际 JSON。

其余操作按本文各领域合同执行。工作库运行时 SQL 改写已移除，连接归属和恢复顺序见下节。

## 桌面工作存储与恢复

桌面启动显式绑定 `AgentRunStore` 和 `AgentMetadataDraftRepo` 到 workStore；本地模式另行绑定 catalog 提交协调器，远程模式不打开本机 catalog。未配置工作连接时拒绝访问，退出时解除绑定。Agent 对话、草稿、证据和暂存图片只保存在桌面；服务端的 `agentMetadata.preview` 对桌面候选做权威预览，`agentMetadata.apply` 接收最终候选和已选图片上传并重新校验后应用或转入待确认，不保存桌面运行状态。

- [agentWorkCopy.ts](../apps/desktop/src/main/desktop/agentWorkCopy.ts) 仅在首次复制旧工作记录时使用 ATTACH；复制校验内容、关系及加密数据，ready 后不再覆盖工作记录。旧 catalog 源记录保留。正常运行不附加 work 库，不替换 prepare/exec，也不改写 SQL 表名。
- [draftApplyCommit.ts](../apps/desktop/src/main/services/agentMetadata/draftApplyCommit.ts) 先保存不可变提交意图和 catalog 身份，再提交正式资料及回执，最后更新工作草稿并清理暂存资源。重试优先读取原回执，不重复更新正式版本；清理失败保留待恢复状态。
- [draftDiscardCommit.ts](../apps/desktop/src/main/services/agentMetadata/draftDiscardCommit.ts) 同样先取得 catalog 回执再丢弃工作草稿。启动时只在同 catalog、无回执且草稿仍为原状态/版本时释放未提交意图；未知读取错误或状态不一致不能当作未提交成功处理。
- 远程 Agent 应用不使用本地 catalog 提交协调器：桌面保存服务端预览，提交成功后才终结本地草稿并清理暂存文件。连接结果不确定时依靠服务端 operation receipt 重试同一 operationId。
- 影片删除在 catalog 回执中保留工作草稿快照，由桌面在正式删除后清理；草稿变化或 catalog 身份不符时拒绝清理，重复恢复不误删新草稿。暂存图片清理显式读取工作仓储，备份导出脱敏使用独立导出连接。

这些流程是有持久回执的分步提交，不是两个 SQLite 数据库之间的原子事务。调用者不得重新建立全局表名前缀或依靠 catalog 连接读取桌面工作表。

## 通用包络

查询：`serverId`、`catalogId`、`input`。

修改：`operationId`、`serverId`、`catalogId`、`writerEpoch`、`expectedVersions`、`input`。

预览提交另加 `planId` + `planDigest`。版本键仅为 `V/R/A/F/P/L/C/G/Q/N`；未知键拒绝。

成功短写回执含 `operationId`、结果 ID/计数、变更后版本。任务受理回 `operationId + taskId`。错误为 `StructuredError`（code / message / 受控 details / recovery）。桌面 IPC 的兼容投影与 HTTP 错误包络分层处理，不能把旧 S01 的迁移步骤当成当前待办。

## 无 IPC 祖先的新用例

| 用例 | 权限 | 事务/任务 |
|---|---|---|
| `handshake.get` | 公开握手 | 无资料写入 |
| `writer.claim` / `claimStatus` | 领取凭据 | 领取与 epoch 切换同事务 |
| `writer.handoffBegin` / `recoverIssue` | 当前 writer / 部署侧恢复（环回限制） | 签发一次性令牌；不是立即撤销旧 writer |
| `uploads.create` / `inspect` | 管理写/读 | 上传完成 ≠ 业务受理 |
| `play.grant` | 管理读 | 12 小时资源凭据 |
| `catalog.storageInfo` | 管理读 | 返回当前服务端图片目录，供桌面存储页只读显示 |
| `agentMetadata.preview` | 管理读 | 对桌面候选生成权威影响、令牌与当前版本；不持久化草稿 |
| `agentMetadata.apply` | 管理写 | 再校验候选/预览并应用，或转入待确认；Agent runtime 留在桌面 |
| `tasks.*` / `operations.get` / `targetLists.*` | 读或写 | 取消只到安全边界 |
| `backup.control` | 当前 writer | 备份、检查、目录映射、恢复与任务记录；提交阶段不可取消 |

二进制 PUT `/manage/v1/uploads/:id` 不是 JSON 用例；JSON 只允许 purpose 与 contentType。

## 网络媒体目录（开发版）

资料库 schema 25 新增 `catalog_network_roots` 和 `catalog_network_root_history`。旧根不会自动登记。普通可移植导出剥离部署绑定，原地转换在现有资料库完成。服务端运行环境仍为 2。

- 仅配对管理端使用 `libraries.networkPreview` 和 `libraries.networkCommit`。新增只接受挂载选择及相对路径，已有目录使用库 ID 与根 ID。预览令牌绑定设备、请求、配置、影响记录、标识和挂载实例，保留目录描述符两分钟。提交走维护互斥、版本检查和原有幂等回执。
- 旧目录先登记本地身份与 UUID，再核对网络来源。确认已有目录变更前，服务端通过 SQLite 快照、完整性、外键和版本检查保护原库。标记写入与数据库提交异常时尝试还原本次标记，保留原绑定。原始设备号和 inode 仅用于核验本地回退。
- 网络校验使用 Linux 挂载命名空间和目录描述符，要求宿主机可信且报告实际挂载来源。检查覆盖目录、文件、改名和 NFO。监听挂载点卸载以作废旧计划，避免复用的挂载号被当成原实例。复扫期间持有目录描述符，清理及其最终复核使用同一事务。扫描逐文件提交，先前已成功导入的文件由后续复扫核对。启动或重挂后按受影响目录调度复扫，突然清空需按挂载实例与记录范围单独确认。
- SSHFS 保持原来源格式。SMB 2.1 与 3.x、NFS 3 与 4.x 复用 schema 25 的来源列，分别核对服务器、共享或导出路径、挂载内子目录。版本号用于显示和挂载实例校验。原始挂载参数不进入绑定和管理响应。
- SMB、NFS 由独立 Node 子进程探测挂载和标识读取，单次预算 3 秒，最多同时运行 8 个，相同目录的并发探测合并。探测成功后仍须核对主进程所见的挂载实例、目录标识和文件边界。探测超时会使已有计划失效，无法中断内核已接收的所有文件操作。
- [操作说明](../website/src/content/docs/server/deploy.md) · [SSHFS 验收](reviews/network-roots-sshfs.md) · [SMB、NFS 验收](reviews/network-roots-smb-nfs.md)

## 图片与路径

正式图片引用是 `{kind:'upload', uploadId}`、`{kind:'asset', assetId}` 或 `{kind:'clear'}`。桌面另有不透明 `desktopTemp` handle，renderer 不能指定主机路径。远程根添加使用 `mountSelectionId`，不能提交任意宿主路径。详情 DTO 使用根名称 + 相对路径；绝对路径不作为可执行票据返回。

远程原文件可由桌面内置播放器解码，也可显式选择支持网络流的外部播放器；两者均使用服务端授权，服务端不转码。内置播放由 [playbackSource.ts](../apps/desktop/src/main/player/playbackSource.ts) 按资源 ID/定位版本获取限时 grant，实际地址留在主进程，不将 writer 或任意路径传给 renderer。链接类资源仍外部打开，平台运行库要求见 [播放影片](USER_GUIDE.md#播放影片)。最近播放、续播进度、模型与字幕缓存属于此电脑，不存入服务端或资料库备份。

## 设置拆分

`SETTINGS_GET/UPDATE` 拆成此电脑（模式、地址、播放器、代理、模型、窗口）与当前资料库（overview、网页配对）。`SETTINGS_LIBRARY_PATH_*` 是旧全局路径清理，远程禁用；目录管理走 `libraries.*`。加密与资产目录搬迁远程禁用。

正式 0.8.0 的已保存 HTTP 地址由 [legacyServerConnection.ts](../apps/desktop/src/main/desktop/legacyServerConnection.ts) 在启动及手动重连时迁移：优先探测同主机同端口 HTTPS，业务版本匹配后以原 writer 秘密调用 HTTPS `writer.status`，验证通过才补齐加密设备连接记录并保存 HTTPS 地址，不领取新令牌、不新增设备或轮换秘密。HTTP 仅在旧连接的 HTTPS 不可用时请求无凭据的公开 `handshake.get`，严格识别正式 0.8.0/schema 19；不发送 Cookie、bearer 或业务读写。已识别的旧实例/资料库身份加密保存在此电脑，跨重启及同地址手动改为 HTTPS 时继续核对，成功写入设备连接后清理；目标变化、取消、授权失败或保存中断不覆盖原配置及 writer 凭据，部分保存可重试完成。HTTP 识别结果进入现有镜像升级卡片，“重新检测”显式触发重连；新输入的客户端地址仍只接受 HTTPS，服务端不恢复 HTTP 管理接口，该迁移沿用当时的环境版本 1。

## IPC 去向摘要

| 去向 | 含义 |
|---|---|
| `manageQuery` / `manageMutation` / `catalogTask` | 正式资料在当前 CatalogBackend |
| `desktopRetain` | 插件、模型、OS、更新等留在此电脑 |
| `desktopWorkflow` | 桌面采集/计算，正式提交走管理用例 |
| `desktopEvent` | 非 HTTP 写；由任务轮询在桌面投影 |
| `remoteUnavailable` | 远程明确禁用并给原因 |
| `compatMerged` | `VIDEO_UPDATE` → `videos.edit` |

IPC 去向以 inventory 及其覆盖检查为准。兼容入口不要求一对一 HTTP 路由。

## 宿主职责与代码导航

| 边界 | 当前职责与实现入口 |
|---|---|
| Node 宿主 | [runtime.ts](../apps/server/src/runtime.ts) 装配数据库、worker、图片与 HTTP；[config.ts](../apps/server/src/config.ts) / [index.ts](../apps/server/src/index.ts) 负责配置和 CLI |
| HTTP | [manage.ts](../packages/http/src/manage.ts) 校验管理面；[manageDispatch.ts](../apps/server/src/manageDispatch.ts) 分派授权与业务；[server.ts](../packages/http/src/server.ts) 提供浏览静态资源、会话和 Range |
| 共享业务 | [catalog](../packages/library/src/catalog/) 承担权威资料读写；[catalogVideoCommands.ts](../packages/library/src/catalog/catalogVideoCommands.ts)、[catalogScrapeCommands.ts](../packages/library/src/catalog/catalogScrapeCommands.ts) 共用版本、事务与回执；[catalogFileMaintenance.ts](../packages/library/src/catalog/catalogFileMaintenance.ts) 共用文件维护生命周期 |
| 双后端 | [CatalogBackend](../apps/desktop/src/main/application/catalogBackend.ts) 为桌面端口；[本地适配器](../apps/desktop/src/main/backends/local/localCatalogBackend.ts) 直调 library，[远程适配器](../apps/desktop/src/main/backends/remote/remoteCatalogBackend.ts) 调管理 HTTP 并归一化返回值 |
| 桌面启动与工作存储 | [createDesktopRuntime.ts](../apps/desktop/src/main/bootstrap/createDesktopRuntime.ts) 在开库前选择模式；[workStore.ts](../apps/desktop/src/main/desktop/workStore.ts) 保存桌面工作记录，远程不打开本机权威 library.db |
| 桌面采集 | 插件、Playwright、模型和交互留在桌面；[catalogRemoteScrape.ts](../apps/desktop/src/main/services/catalogRemoteScrape.ts) 上传候选图片并提交，[catalogRemoteBatch.ts](../apps/desktop/src/main/services/catalogRemoteBatch.ts) 冻结远程批量目标 |
| writer / 回执 | [catalogWriter.ts](../packages/library/src/catalog/catalogWriter.ts) 管身份与交接，[catalogOperations.ts](../packages/library/src/catalog/catalogOperations.ts) 管幂等回执；忙时拒绝，不排队 |
| 图片 / 播放 | [catalogUploads.ts](../packages/library/src/catalog/catalogUploads.ts)、[catalogImageApply.ts](../packages/library/src/catalog/catalogImageApply.ts)、[catalogPlay.ts](../packages/library/src/catalog/catalogPlay.ts)；上传成功不等于正式应用，播放有独立限时凭据 |
| 备份与恢复 | [catalogBackup.ts](../packages/library/src/catalog/catalogBackup.ts)、[catalogBackupArchive.ts](../packages/library/src/catalog/catalogBackupArchive.ts)、[catalogBackupTransforms.ts](../packages/library/src/catalog/catalogBackupTransforms.ts)；快照、校验、路径转换与恢复保护 |

## 托管更新

[updater/index.ts](../apps/server/src/updater/index.ts) 是官方单容器管理入口，以非 root 子进程运行当前发行目录的业务入口。内部通过 [UpdateDeployment](../apps/server/src/updater/deployment.ts) 隔离持久任务编排与进程、发行目录及失败保留现场的细节；不安装宿主机助手、不控制 Docker daemon，也不让业务包自更新管理器。固定运行环境和签名完整发行包合同见 [serverUpdateTypes.ts](../packages/contracts/src/serverUpdateTypes.ts)。

管理入口的 `start`、`token` 均经 `/opt/javdex-manager/index.js`。`token` 输出有效期十分钟的一次性令牌，首次授权与新增设备共用，并运行 `/program` 当前选中的业务 CLI。管理器需容器内 root，业务 UID 禁止为 0。业务网页从当前发行目录加载。容器重建后，镜像内较新发行进入停服、升级、验证和提交事务。镜像内的业务版本相同且运行环境版本高于当前发行时，也执行该事务。其他同版或较旧的镜像保留当前业务。数据与程序卷不得互相包含。 [发行选择与校验](../apps/server/src/updater/releaseStore.ts)

[updateBundle.ts](../packages/http/src/updateBundle.ts) 定义 `JVDXUPD1` 单文件运输格式：8 字节魔数、4 字节大端 JSON 长度、签名 JSON、原始程序 tar.gz，清单最多 65536 字节。清单绑定内层归档，`SHA256SUMS.txt` 绑定整个文件；归档最大 4 GiB、展开最大 8 GiB。离线上传偏移只计算归档内容；在线检查读取有界前缀，准备时重新验证文件内签名与目标一致。旧 JSON/裸归档不受支持，包内不得提供任意公钥建立信任。

更新与业务共用 HTTPS 根地址及证书固定配对，使用独立协议，凭据保存在桌面主进程安全存储，与业务连接和资料库身份绑定；可跨业务应用版本调用。renderer 只发用户操作，不持有已保存的更新凭据或任意上传路径。安装须人工确认；待验证业务仅开放健康检查，持久提交前核对真实 worker、应用/schema 和资料库身份，提交后只继续激活，不恢复旧数据。实现入口是 [updateManager.ts](../apps/server/src/updater/updateManager.ts)、[processDeployment.ts](../apps/server/src/updater/processDeployment.ts)、[updateGuard.ts](../apps/server/src/updateGuard.ts) 和 [桌面更新服务](../apps/desktop/src/main/desktop/serverUpdateService.ts)。操作与两层更新边界见 [服务端更新](SERVER_UPDATE.md)，验证边界见 [当前状态](SERVER_MODE_NEXT_STEPS.md#验证入口与证据边界)。

安装前检查维护任务、程序暂存空间、配置和资料库身份；停止整个业务进程组后再次核对维护状态与资料库身份。升级不遍历或复制资料库/图片，不创建、覆盖或轮换升级备份；重要资料应先用与当前服务端版本一致的客户端通过现有备份功能保存。持久 `current.json` 决定上传偏移和提交阶段；安装未开始且原部署未变时可继续运行原服务，安装/验证失败或中断进入 `recoveryRequired` 并阻止后续升级，提交后只继续激活。成功后保留当前/上一版程序，未知或损坏记录不自动清理。签名、期限、架构、运行环境、闭包/原生依赖及 schema 检查在正式和预发布中同样有效。不兼容旧管理器。

### 运行环境兼容门禁

环境门禁从 Beta.6 开始提供。同端口双协议与可信协议转发使用环境版本 1，随业务包更新的 Web 和 Jellyfin 路由清单使用环境版本 2。镜像内的管理器直接响应 HTTPS `GET /runtime/v1/info`，报告镜像运行环境。环境 1 的管理器会拒绝要求环境 2 的业务升级包。替换镜像并保留原卷后，环境 2 的管理器可从镜像安装同一业务版本的新发行。已有旧环境签名包在准备或上传阶段会被标记为失败，已安装或已提交的事务继续按原恢复规则处理。 [环境入口](../apps/server/src/updater/environmentHttp.ts) · [环境常量](../packages/contracts/src/serverUpdateTypes.ts) · [兼容状态](../packages/contracts/src/serverEnvironment.ts)

查询无需配对、设备凭据或业务 AppVersion；客户端不发送这些信息，仍执行既有 HTTPS 信任、来源与重定向限制。返回 `Cache-Control: no-store`，成功响应仅包含公开的粗粒度镜像元数据，不包含业务版本、目录、资料库身份、设备信息或凭据：

```json
{
  "format": 1,
  "environmentVersion": 2,
  "runtimeId": "node22-bookworm-v1",
  "platform": "linux/amd64"
}
```

`environmentVersion` 是正安全整数的兼容编号，不是应用 SemVer、镜像标签或 Docker Engine 版本。只有管理器协议、运行库／ABI 或系统依赖变化需要更换镜像才能兼容新业务包时才提升该编号；普通业务发布保持编号不变。`platform` 仅为 `linux/amd64` 或 `linux/arm64`。客户端按以下规则处理实际查询结果，不以业务版本一致跳过检查：

| 结果 | 状态与升级处理 |
|---|---|
| 环境版本等于本版要求，运行库兼容 | `compatible`，继续原有业务版本、授权、架构及安装校验；相等不代表允许同版本重装 |
| 已确认的 Javdex 地址 GET 返回 404／405，或有效环境版本低于本版要求 | `imageRequired`，禁用在线和离线升级，提示“需要升级服务端Docker镜像” |
| 有效环境版本高于本版要求 | `clientRequired`，禁用两个升级入口，提示升级客户端，不建议降级镜像 |
| 超时、连接／证书错误、401／403、503 或其他异常状态 | `unavailable`，暂禁两个入口，保留原因及重新检测，不判定镜像过旧 |
| 响应格式／字段无效，或相等版本下运行库不兼容 | `unavailable`，暂禁两个入口，提示核对镜像、客户端及代理配置 |

404／405 在尚无 Javdex 握手证据的未知地址上只表示 `unavailable`，不能把错误站点认作旧镜像；有效的新环境响应本身无需业务握手或配对。

TLS 网关在业务 bootstrap 及恢复前开始监听。业务初始化失败时不关闭网关，环境查询仍可返回镜像元数据；不可用的业务／更新请求保持 503 维护响应，不伪装为服务已就绪。环境不匹配不额外阻断 `status` 或已提交任务恢复；授权、身份、维护状态与人工恢复规则仍生效，不取消或回退已经执行的事务。

新发行描述和官方签名升级清单均由共享常量写入 `environmentVersion`，签名前须拒绝缺失或不等于当前构建要求的发行描述。客户端提前限制在线检查、离线导入、准备及安装；服务端验证签名后再次要求签名清单、镜像实际环境和本版要求严格相等，不能相信任意客户端要求值，也不能通过直接调用或上传文件绕过。业务目标仍等于客户端版本且高于当前服务端；原有 Ed25519 信任根、期限、runtime、架构、schema、归档完整字节及原生闭包约束保留。

`releaseDescriptorSchema` 对旧程序卷的 `environmentVersion` 保留可选读取，仅为已安装程序启动与已提交日志恢复提供兼容，不补造或改写旧环境声明。新 `updateManifestSchema` 的环境版本必填；读取旧已安装发行或已提交任务日志，不代表接受无环境声明、旧传输格式或未签名的新更新。此边界不自更新管理器、不恢复旧管理器在线兼容路径。

镜像维护须由管理员自行选择已发布固定版本并重建容器；只拉取镜像或重启旧容器不应用新镜像。保留 `/data`、`/program`、图片卷及部署配置，不强制操作 Docker、不删除卷、不自动降级。镜像与 Docker Engine 是不同对象；备份继续由管理员手动完成，不创建升级专用快照或自动资料回退。

## 已接线的功能补齐（C1–C7）

以下是当前实现，不是待决定清单；测试入口表示覆盖位置，不表示完整 GUI 或故障验收已完成。

| 编号 | 现行行为 | 主要实现 / 定向测试 |
|---|---|---|
| C1 远程重命名 | `files.renamePreview` 在服务端解析资源及活文件指纹，提交校验版本与根保护；桌面不操作服务端绝对路径，保留改名后重新识别 | [catalogFileMaintenance.ts](../packages/library/src/catalog/catalogFileMaintenance.ts)、[scanHandlers.ts](../apps/desktop/src/main/ipc/scanHandlers.ts)、[维护测试](../packages/library/src/catalog/catalogFileMaintenance.test.ts) |
| C2 队列定位 | `pendingScan.queuePage` 传递 anchor，失效锚点沿用本地回退语义 | [manageCatalogRemainder.ts](../apps/server/src/manageCatalogRemainder.ts)、[C1–C7 集成测试](../apps/server/src/manageCatalogC1C7.test.ts) |
| C3 精确存在查询 | `pendingAudit.presence` 按媒体库和指定 group/identity/scrape IDs 查询，不再组合列表求交 | 同上 |
| C4 审计筛选 | `scans.auditPage` 传递 section/outcome/attention | [manageCatalogMaintenance.ts](../apps/server/src/manageCatalogMaintenance.ts)、[C1–C7 集成测试](../apps/server/src/manageCatalogC1C7.test.ts) |
| C5 来源查询 | `videos.sources` 分页返回真实来源；空结果是未匹配，非法响应是查询失败 | [catalogVideoSources.ts](../packages/library/src/catalog/catalogVideoSources.ts)、[匹配适配](../apps/desktop/src/main/services/playlistImport/playlistImportCatalogLookup.ts)、[来源测试](../packages/library/src/catalog/catalogVideoSources.test.ts) |
| C6 单条/批量刮削 | 桌面采集，服务端正式应用或持有待确认；原版本提交，工作记录按 catalog 隔离 | [远程刮削](../apps/desktop/src/main/services/catalogRemoteScrape.ts)、[批量适配](../apps/desktop/src/main/services/catalogRemoteBatch.ts)、[刮削测试](../apps/desktop/src/main/services/catalogRemoteScrape.test.ts)、[批量测试](../apps/desktop/src/main/services/catalogRemoteBatch.test.ts) |
| C7 清单影片链接 | `playlists.applyImport.videoLinks` 与清单应用一并写入并去重，不扩大自动建片或追加清单范围 | [catalogPlaylistImport.ts](../packages/library/src/catalog/catalogPlaylistImport.ts)、[应用适配](../apps/desktop/src/main/services/playlistImport/playlistImportCatalogApply.ts)、[清单测试](../packages/library/src/catalog/catalogPlaylistImport.test.ts) |

C6 的最终语义集中如下，不再采用旧实施记录中的中间状态：

- `targetLists.create` 接受互斥的 ids / videoFilter / actressFilter，启动时冻结目标与版本；分页 entries 保留已删除占位，队列报告不存在且不缩减总数。直接已选 ID 上限 200，更大范围使用筛选。
- `targetLists.count` 只读计数，不创建目标记录。`scrape.fields` 在权威宿主判断 fillEmpty（含头像可用性与来源），不通过 DTO 近似判断。
- 取消停止桌面采集，不撤回服务端已受理写入。断线后的受理结果按 operationId 查询，不靠重新生成操作号猜测。
- main 合并后的预登录会话贯穿远程单条/批量采集；远程图片获取传来源 referer。服务器仍不运行插件或 Playwright。

## main 0.7.1 合同对齐

`videos.importResource` 的 url 可选，支持仅资料、最多 20 条 resources 及相关 links；每项资源仍由严格 schema 校验。见 [inputs.ts](../packages/contracts/src/manage/inputs.ts)、[合同测试](../packages/contracts/src/manage/schemas.test.ts) 与共享 [videoMaintenanceService.ts](../packages/library/src/catalog/videoMaintenanceService.ts)。客户端和服务端必须同版本；新增字段不意味着兼容旧客户端。

远程媒体库设置将桌面 `expectedRevision` 转成 HTTP 信封中的 L/C 版本；不把桌面兼容字段送入严格 HTTP 输入，也不以刷新后的版本覆盖用户提交的旧版本。添加来源目录的 IPC 接受互斥的本机路径或服务端挂载名称，远程只接受后者。

## 扫描与 NFO 的版本边界

手动、启动、定时和唤醒扫描共用同一任务生命周期。新扫描的任务 ID 即扫描运行 ID，扫描记录与任务终态在同一事务更新。远程桌面用 `tasks.list` 的 `kind` 和 `activeOnly` 查询活跃扫描，用 `tasks.get` 读取指定任务及完成计数。服务端在结果中将文件位置投影为相对路径或文件名。媒体库列表的 `completedScanRevision` 供桌面识别后台扫描完成并刷新资料。

影片 V 保护正式元数据，文件维护 R 由资源定位、指纹等状态生成摘要。扫描刷新 STRM 目标会使旧文件维护版本失效；仅新增/刷新资源、不改影片元数据时，不额外递增 V。

桌面与服务端共用 [libraryLocalNfoScanService.ts](../packages/library/src/nfo/libraryLocalNfoScanService.ts)、NFO 来源解析与图片交割。正式应用 NFO 时，在元数据和审计同一事务中递增 V；待确认候选和跳过不递增。候选确认同时交割封面、样张和演员头像；NFO 导出写文件而不修改影片资料，因此不递增 V。

远程 `manageBrowserPairing` 在可用会话中开放；冻结、断开及权限错误时禁用。现有 `browser.*` 管理接口承接配对和设备管理，浏览 Cookie 不能替代 writer 凭据。

## 保留的边界与限制

- 当前为局域网、多可信桌面同权限、无资料库同步。网页只读账号/Cookie 不授予管理、管理图片或授权播放权限；桌面主进程保存秘密。
- 服务端使用固定挂载标记保护离线/卸载，不识别换卷，不提供已绑定挂载目录重绑；本机物理目录身份仍遵循 ADR-0024。
- 远程不能打开服务端本机文件夹、选择桌面目录当服务端根、重绑本地根、加密图片或搬迁图片目录。正式图片为明文；无转码、无任意 URL 代理。
- 能力按会话状态控制，见 [desktopCapabilities.ts](../apps/desktop/src/main/application/desktopCapabilities.ts)。远程可用会话开放 `manageBrowserPairing`；本机目录能力按原因禁用。维护期间不能编辑，备份任务查询和取消由任务阶段及当前 writer 授权控制。
- 工作存储准备未完成、凭据失效、版本不符或断线，不自动回退本地权威库。桌面工具可保留可用状态，正式查询/提交仍受远程会话约束。
- 远程正式查询、写入、图片上传/读取和备份控制/传输统一处理 `AUTH_REQUIRED` / `WRITER_REVOKED`：锁定 `authInvalid`、中止在途客户端请求并通过会话事件更新界面，后续请求不再发送旧凭据。服务端已经提交的操作不会因客户端中止而回滚；恢复授权后由用户核对结果，失败写入不自动重放。旧连接迟到的响应不能覆盖恢复后的状态。
- 重连不能只凭公开握手报告成功；存储信息接口的认证错误必须保留，旧服务端缺少该可选接口时用 `writer.status` 校验。认证失效时提示并提供连接设置入口，首次授权与恢复授权统一在设置页处理，不在业务页面展示令牌表单。成功领取后安全保存新凭据、更新会话代次并刷新查询。一次性令牌错误只显示在授权表单，不把它误认为当前 writer 被撤销。
- 完整验收缺口和暂缓范围只维护在 [当前状态](SERVER_MODE_NEXT_STEPS.md)，不以“接口存在”替代验收。

清单分页的管理输入保留桌面使用的 `search`、`videoId`、`locale`，并沿用有界分页；清单详情、元数据和影片分页接受 `sortBy` / `sortDir`，影片分页同时接受 `resourceKinds`，服务端将排序传给共享查询。远程清单导入使用逐条 `entries` 契约，既可复用已有影片，也可在目标媒体库中自动创建无资源影片；追加到已有清单仍保持禁用。

`videos.get` 返回与桌面详情一致的资源展示字段 `display_locator` 和解析时长；本地文件显示挂载内相对路径（无可用媒体库根时只显示文件名），外部链接按既有规则遮蔽。详情资源不携带原始 `locator`、`resource_key`、`source_identity`。实际播放仍通过资源 ID 读取定位摘要并签发播放凭据，不能将展示路径作为文件权限。

内置远程播放的本机代理地址由播放会话持有，视频、音轨探测和 AI 字幕分段读取复用同一地址；字幕每段仍校验资源与资料库身份。代理在上游凭据接近到期时合并并发续期，更新上游地址而不改变播放器持有的本机地址。暂停、收起与关闭字幕不释放播放会话地址；切换、停止、失败或断开资料库时取消旧字幕任务，移除旧本机地址并中止其读取及续期，迟到结果不能恢复旧地址。内置会话保留独立的 64 条容量保护，已释放的会话不再占用额度。

外部播放使用独立的 64 条本机代理池，满额时淘汰最久未打开／读取的地址并中止其请求，不占内置会话额度，也不随内置影片切换回收。相同连接、资料库、资源和定位修订的重复打开先以带超时的上游 HEAD 检查验证缓存，确认可读且有效期充足后复用；401／403／404 时移除失效本机地址并重新签发，网络错误或其他服务错误保留缓存并报错，不盲目新增授权。并发验证和重建合并执行，取消单个调用不影响其他调用，断开连接后的迟到结果不能重建旧地址。不足一分钟时新建地址，旧地址保留至原定期限或被淘汰。启动失败或启动前取消时回收未交付的新本机地址；并发启动以及已成功交付的共享地址不被其他失败启动误回收。代理 URL 以编码后的原始文件名结尾，响应携带 `Content-Disposition` 文件名，不携带服务端目录或管理凭据。外部地址沿用 12 小时固定有效期，不自动续期；被淘汰或过期后须从桌面重新打开，客户端退出或连接变化也会使本机地址失效。

64＋64 的数量限制仅在客户端执行。服务端不区分内外播放，不设数量上限、不按容量淘汰，只在启动、每分钟及签发时清理过期凭据和对应令牌索引、关闭过期流。客户端释放或淘汰本机地址不会立即撤销服务端凭据，服务端允许保留超过客户端额度的有效授权，直到原定的 12 小时有效期结束；本机代理每分钟清理过期外部地址，内置会话保留按需续期能力。现有设备撤销与资源身份校验规则不变，不新增释放接口、会话租约或内外分类协议字段；存储使用现有设置表，无数据库迁移，该次变更沿用当时的协议与运行环境版本 1。

满额行为保留：内置播放先准备新来源再释放旧来源，达到 64 条时新开或替换可能被拒绝，既有会话不被自动淘汰；外部播放先分配地址并执行容量淘汰，再交付播放器，启动失败不恢复已淘汰的旧地址。两池各满 64 条时，新外部地址仍可分配，只淘汰一条本机外部地址，内置地址不受影响，服务端有效授权也不因本机淘汰而失效。


## 桌面发起的备份与恢复

`backup.control.previewRemoval/removeRecord` 仅允许当前任务所有者及写入授权操作终态（completed/failed/cancelled）的记录，运行中与 recoveryRequired 禁止删除；桌面阻止整个传输期间的删除，服务端下载租约覆盖响应流及分块间的短暂间隔。预览返回范围摘要、文件数、字节数、目录、所在设备及保护备份依赖。默认只删除记录；`deleteFiles: true` 必须携带预览 `digest`，仅清理 `backups/:id.javdex-backup` 及该任务操作目录中的托管产物，拒绝符号链接和越界路径。来源包、手动另存副本不作为删除目标。恢复记录不连带清理其自动保护备份；仍被未结束恢复任务使用的保护备份不能清理。

文件清理前持久化意图，清理成功后才隐藏记录；部分失败保留记录，同一请求可在重启后重试。始终保留最小操作日志用于恢复和幂等，删除后重试同一已完成恢复仍返回原结果，不重复覆盖。桌面同步清理对应传输索引；隔离本机导出失败/取消且未上传的临时记录仅支持删除记录，明确说明本机导出副本保留。

备份来源图片不完整时进入 `awaitingImages`，释放维护锁；`missingImages` 提供去重路径和摘要。`confirmMissingImages` 必须带匹配摘要，重查后清单变化则再次等待确认。确认只影响备份副本，包摘要 `missingImages` 保留缺失清单；目标保护备份不继承确认。桌面隔离导出转发同一确认命令，失败历史不阻止新任务，启动中的并发导出仍被拒绝。

导出进度报告数据库快照、图片复制与解密、路径整理、校验和打包阶段及实际完成量；桌面显示耗时和状态读取错误。数据库结构校验忽略 SQL 排版及历史迁移造成的列顺序差异，仍比较字段约束、默认值、索引和触发器；恢复按列名复制数据。

格式 1 接受同版或更旧应用生成、数据库版本 17 至 `CURRENT_SCHEMA_VERSION` 的备份。应用版本按 SemVer（含预发布顺序）比较；更高版本拒绝，无法比较的不同开发版本不猜测兼容性。先验证归档、成员校验值及实际 `user_version`。同版本先核对完整结构和外键，再检查原摘要与正式图片引用，无需升级。旧版本在核对外键、原摘要与图片引用后，仅在隔离解包副本上调用共享 `migrateDatabase`，保留开发快照拦截和事务回滚。升级后校验结构、外键及图片引用，重新读取目录、数量和无来源资源数。摘要保留来源版本，任务 `upgrade` 记录升级前后数据库版本。检查阶段不替换当前库、不改原包；重试重新解包，未知包格式不自动转换。格式 1 的未知可选顶层清单字段忽略，必需字段仍严格校验。

- `backup.control` 是备份恢复任务协议（`packages/contracts/src/protocol/backup.ts`）。`create/receive/inspect/preview/restore/status/cancel/list` 使用当前有效 writer，无额外迁库授权。即使当前资料库处于本任务维护状态，也可查询任务；来源 serverId、catalogId、writer epoch 和 secret digest 共同约束操作。完成后的同任务、同确认摘要返回原结果，不重复执行。
- `GET/PUT /manage/v1/backups/:id?offset=` 使用鉴权流式传输；每块最多 8 MiB，上传偏移落盘，重复块须逐字节相同。总包和展开内容分别限 64 GiB。压缩包、展开文件均校验 SHA-256；检查可用磁盘空间及备份版本兼容性。备份摘要对照数据库目录/数量和正式图片引用验证。
- 数据库使用 SQLite backup 一致性快照；正式图片和分类封面按引用导出，排除临时候选和孤立文件。加密图片仅在副本解密。归档无登录凭据、catalog 任务/回执、桌面工作记录；源资料库最终解除维护状态。桌面从本机直接导入使用隔离 worker 和 SQLite 写锁，不把本机数据库绑定到远程会话。
- 覆盖前阻止未完成任务及待确认事项，暂停自动扫描/图片维护，生成并验证目标自动备份。每个任务在 `backups/operations/:id/job.json` 保存数据库之外的日志。新图片写入独立路径并同步后，单次数据库事务发布资料与图片引用；旧图片不覆盖。事务保留目标 serverId/writer credential，生成新 catalogId 和新的实体代次，撤销播放与浏览器会话。
- 启动先恢复日志，再恢复扫描/图片维护并开放服务。通过数据库中的新 catalogId 判断事务是否已提交：已提交则完成会话衔接，未提交则保持旧库并记录中断。任务记录不随数据库覆盖丢失。桌面以原凭据索引恢复查询，在验证任务完成后将当前凭据衔接至新 catalogId。
- `backups/` 中的自动备份不自动清理，桌面允许下载。配置、挂载和认主关系属于目标宿主，不从来源包导入；自动扫描按恢复后配置及有效路径运行。原始视频始终不包含在备份，也不由恢复复制或删除。
- 验证入口：`catalogBackup.test.ts`、`catalogBackupArchive.test.ts`、`npm run server:smoke:backup`。Docker 检查要求先构建 `out/server` 及 `javdex-server:backup-verification` 镜像，使用唯一测试容器/卷，不复用本地自测资料卷。另需先构建桌面导出 worker；该检查覆盖本机加密图片导出、Windows/Linux 来源路径至 Docker 子目录映射。进程退出回归覆盖自动备份、图片暂存、数据库提交前和提交后四个阶段。合成验证不等于实际用户库的容量和耗时测量。

### NFO 导出预览的版本约定

NFO 预览跨多部影片、资源和目录，不要求单条聚合的 C/V/R/G 版本占位。桌面与服务端使用空 expectedVersions；预览由服务端读取当前资料生成，执行必须携带匹配的 planId 与 planDigest。保持 writer 授权、计划有效期、重启失效、单次消费及执行时资源目录授权检查。旧客户端携带版本字段仍兼容；不能以虚构版本值绕过请求检查。

### 新建媒体库向导

桌面端向导包含基本信息、根目录、扫描配置和首次扫描四步，目录与首次扫描可跳过。向导和已有媒体库添加来源时通过 `libraries.browseMount` 的 `includeStorage` 获取当前目录的类型和 `selectionRevision`。点击选择或添加网络目录时自动执行 `libraries.networkPreview`，核验失败停留在原目录。向导使用 `action: 'create'`，无需媒体库 ID，返回的 `networkConfirmation` 仅供建库使用。已有媒体库使用 `action: 'add'`，通过后直接以返回的令牌和版本执行 `libraries.networkCommit`。

`libraries.create` 一次提交基本信息、`config` 和 `remoteRoots`。远程来源用 `mountSelectionId` 与 `relativePath` 定位，拒绝本机绝对路径。服务端重新校验挂载授权、子目录边界、选择时的目录身份、网络来源确认和目录重叠。媒体库、各目录及网络绑定在同一事务内创建，失败清理本次新增的目录标记，重复 operationId 返回原结果。
