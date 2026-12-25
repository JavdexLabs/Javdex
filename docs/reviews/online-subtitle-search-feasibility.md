# 在线字幕搜索与下载可行性

2026-12-25，回应 [Issue 147](https://github.com/JavdexLabs/Javdex/issues/147) 和[讨论 123](https://github.com/JavdexLabs/Javdex/discussions/123#discussioncomment-20618687)。建议在桌面端「字幕管理」增加「在线搜索」，按具体资源手动搜索、选择并保存字幕。迅雷和字幕猫已验证能找到候选并读取 SRT 文件开头。三家都未查到完整说明第三方搜索和下载条件的公开接口文档，公开发布前仍需确认接入条件。

| 来源 | 已核实的能力 | 建议 |
| --- | --- | --- |
| [字幕猫](https://www.subtitlecat.com/) | 可通过网页搜索，在详情页区分已有字幕和按需翻译 | 作为补充来源，按需查询已有语言，解析失败时提供网页入口 |
| [JAV 字幕](https://javzimu.com/) | 支持番号查询，站方明确提供 API 咨询渠道 | 优先洽询正式接口，保留浏览器手动下载 |
| [迅雷](https://video.xunlei.com/aq_page.html) | 仅传关键词即可返回结构化候选，含语言、格式和链接 | 优先验证的实验性来源，允许单独关闭 |

## 取样与边界

在同一网络下用公开片名和从字幕猫首页选取的两个番号测试。没有使用本机资料库信息或账号。表中数字为当次原始候选数，含未核验的语言、同片不同版本和可能的误匹配。番号样本来自字幕猫，不能用来比较站点整体覆盖率。

| 关键词 | 迅雷查询 | 字幕猫查询 |
| --- | --- | --- |
| Big Buck Bunny | [11 条](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=Big%20Buck%20Bunny) | [0 条](https://www.subtitlecat.com/index.php?search=Big%20Buck%20Bunny) |
| JUFE-240 | [14 条，13 个 SRT 和 1 个 ASS](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=JUFE-240) | [4 条](https://www.subtitlecat.com/index.php?search=JUFE-240) |
| ROE-607 | [0 条](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=ROE-607) | [2 条](https://www.subtitlecat.com/index.php?search=ROE-607) |

下载检查分别取迅雷 Big Buck Bunny 第一条结果和字幕猫 [The Grandmaster 简中下载项](https://www.subtitlecat.com/subs/942/The%20Grandmaster%20%282013%29%201080p%20YTS.MX.html)。请求前 256 字节，迅雷返回 HTTP 200，字幕猫返回 HTTP 206。两者的开头均匹配 SRT 时间戳，响应类型都是 `application/octet-stream`。不能只看 Content-Type，下载也不能假定服务器会遵守 Range。未保存完整字幕，未验证字幕质量、同步效果或长期可用性。

## 迅雷

**官方范围。** [迅雷影音常见问题](https://video.xunlei.com/aq_page.html)说明播放器可列出匹配字幕、提取到本地，也提示可能错配或乱码。在[开放平台下载 SDK](https://open.xunlei.com/doc/download/guide/sdk-introduction)与[微应用平台能力](https://open.xunlei.com/doc/miniapp/platform-api)中未查到对外提供字幕库检索、文件下载的接口规范、调用配额或许可说明。

**社区实现。** [mpv-javsubs 的请求和解析](https://github.com/Bolov01/mpv-javsubs/blob/9c85ce7198b3efed09df55563de9397e19cc2e42/scripts/javsubs.lua#L798-L845)向 `/oracle/subtitle` 传入 `name`，留空 `gcid` 和 `cid`。它从返回的 `data` 读取候选，按 `cid` 或 URL 去重，将 `duration` 按毫秒换算，选定后再[请求候选 URL](https://github.com/Bolov01/mpv-javsubs/blob/9c85ce7198b3efed09df55563de9397e19cc2e42/scripts/javsubs.lua#L1159-L1169)。[另一项目的响应样例](https://github.com/Vector341/xunlei-subtitle#原理)包含 `name`、`ext`、`languages` 等字段，语言可能只标作“默认”，文件也可能由不同域名提供。候选字段和时间单位均取自第三方资料。

**空结果对照。** 另外发出三次无登录凭据的 HTTPS GET，只传合成文本。以下三次均收到 HTTP 200 和 `{"code":0,"data":[],"result":"ok"}`。

- [随机字符串，仅传 name](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=subtitle-check-92af381b-9cde-4eaa-8494-7732bbbfc611)
- [通用文件名 test.mp4](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=test.mp4)
- [通用词 test，留空 gcid 和 cid](https://api-shoulei-ssl.xunlei.com/oracle/subtitle?gcid=&cid=&name=test)

这些对照请求用于确认正常空列表的结构。实际接入时须将「无结果」与网络异常、限流、验证页和响应结构变化分开显示。

## 字幕猫

[首页](https://subtitlecat.com/)的搜索表单使用 `GET /index.php?search=…`，列表展示语言数量、大小和下载量。[社区脚本](https://github.com/Bolov01/mpv-javsubs/blob/9c85ce7198b3efed09df55563de9397e19cc2e42/scripts/javsubs.lua#L699-L792)还会访问各候选的 HTML 详情页，从已有文件链接中识别语言。结果列表中的语言数量无法说明是否已有目标语言的可下载文件。页面改版可能影响解析。

[账户方案](https://subtitlecat.com/plan.php)将已有译文、发起翻译和可见搜索结果数量分开说明。建议只列出已存在的目标语言文件，缺少时回到网页。不要替用户发起翻译，也不要上传媒体。

## JAV 字幕

[首页](https://javzimu.com/)说明可按番号查询，提供 SRT 和 ASS。[站方网页脚本](https://javzimu.com/assets/index-B2dJilyU.js)的页脚列出 API 合作邮箱 `admin@javzimu.com`。同一脚本包含人机验证提示、查询请求和带可选时间戳及签名参数的下载链接。仅据这些前端分支，无法确定哪些请求会触发验证，也无法据此推断站方允许第三方使用网页内部接口。

建议向站方确认第三方应用能否搜索、下载和在用户资料库中保存文件，以及认证方式、配额和链接有效期。尚未联系站方，未尝试绕过验证或从该站下载字幕。

## Javdex 首版建议

1. **入口和目标。** 沿用[影片资源菜单](../../apps/desktop/src/renderer/src/components/VideoDetailMeta.tsx)与[播放设置](../../apps/desktop/src/renderer/src/playback/SubtitleTrackSettings.tsx)的[字幕管理弹窗](../../apps/desktop/src/renderer/src/playback/SubtitleTasksDialog.tsx)，页签依次为「字幕文件」「在线搜索」「AI 生成」。默认仍打开字幕文件。顶部固定展示版本、盘号和目标文件名，保存仅作用于[当前资源](../../CONTEXT.md)，同盘备用来源也各自独立。沿用[经典和液态玻璃的共享控件](../UI_DESIGN_GUIDELINES.md)。
2. **主动查询。** 常规库预填可编辑的番号。无番号或个人拍摄库默认留空，由用户输入。点搜索或回车才向勾选来源发送可见关键词。切换页签、输入、扫描、刮削和播放均不触发检索。无需读取影片、计算视频指纹或发送文件路径、STRM 地址和凭据。支持中文优先及切换全部语言。
3. **候选。** 两站分别返回、分别重试。每行给出文件名、来源、语言、格式和可用的时长信息。先看完整番号和盘号，再比较语言和时长。缺盘号标注「未标明分盘」，明确与当前盘冲突的候选不推荐。字幕猫按需展开语言，仅已有文件可下载。没有可靠证据时不标记为人工字幕或精确匹配。用户自行选择，首版不做自动配字幕、批量下载或整片字幕切分。
4. **保存和播放。** 默认「下载到同目录」，例如 `Film-CD2.zh-CN.srt`。同名同内容提示已存在，同名不同内容可取消或另存为带 `external-<12 位摘要>` 的文件，沿用[已有的同目录匹配规则](../../packages/library/src/sidecarSubtitles.ts)，不改写现有字幕或占用 AI 文件名。成功后刷新「字幕文件」。播放中仅刷新[相同资源的轨道](../../apps/desktop/src/main/player/desktopPlayback.ts)，提供显式「立即使用」。若正在显示 AI 字幕，先说明将切到外挂。下载完成本身不改变当前选轨、AI 开关、暂停状态或进度，切盘后不沿用旧操作。

## 工程边界和验收

- 在桌面主进程提供按来源分开的搜索、查询语言和下载能力。现有[刮削插件](../SCRAPER_PLUGIN_FORMAT.md)只处理影片或演员元数据，首版用内置实现即可。渲染进程只持有短时有效、绑定资料库和资源的候选 ID。由主进程选择下载目标，走[现有代理设置](../../packages/contracts/src/networkProxy.ts)和[公网地址校验](../../packages/library/src/net/publicHttpUrl.ts)，限制各来源的 HTTPS 域名和重定向，支持取消、超时、限流和独立停用。禁止执行网页脚本或委托服务器获取任意网址。
- 下载端按流限制为 [4 MiB](../../packages/contracts/src/protocol/subtitles.ts)，仅接受通过格式检查的 SRT / ASS。拒绝 HTML、压缩包、空文件和伪装的二进制文件。利用[现有编码支持](../BUILTIN_PLAYBACK.md)检查旧编码，保存时保留原字节。文件名由片源名、受支持的语言和格式生成。
- [本机关联](../../apps/desktop/src/renderer/src/playback/SubtitleFilesPanel.tsx)只记住原文件路径。在线下载应核对[片源身份](../../apps/desktop/src/main/player/playbackSource.ts)和目录归属后用 `publishSubtitleFile` 独占写入。STRM 以 .strm 文件为锚点。纯视频直链没有同目录，首版沿用手动加载本机字幕。浏览器 Web 端暂不扩展。
- 服务端库仍由桌面端查询和下载。将[桌面端关联逻辑](../../apps/desktop/src/main/player/aiSubtitles/subtitleStorage.ts)中提交字节的步骤抽出，复用[普通关联接口](../../apps/server/src/manageSubtitles.ts)及其修订校验、网络盘中断恢复和只读提示。首版预计无需新资料库表或改服务端协议。旧服务端缺少关联能力时禁用相关写入。
- 开发验收用合成响应和字幕文件做自动化回归，在线样本单独手测。覆盖单站失败、过期链接、错误格式、重复和并发保存、换库与换盘、AI 字幕开关、同盘多来源、只读目录和断线重试。按[网络目录既有验收方法](network-subtitle-publication.md)验证本机、服务端、SSHFS、SMB、NFS 的视频与 STRM，检查跨设备可见性和重启后可发现性。本次调研未执行这些产品验收。
