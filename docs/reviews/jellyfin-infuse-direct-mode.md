# Infuse Direct Mode 实机验收

2026-12-02 检查了 `dev` 上以 `b25c32ec` 为基线的本地开发构建。验证环境为 Apple Silicon、macOS 26.5（25F71）。本机未安装 Infuse，本轮没有可操作的 iOS 或 Apple TV 客户端。Infuse 版本与客户端请求尚未采集。

| 宿主和传输 | 客户端 | 结果 |
| --- | --- | --- |
| Javdex 桌面本地模式，局域网 HTTP | macOS、iOS、tvOS | 未执行 |
| Javdex 独立服务端，Docker 局域网 HTTP | macOS、iOS、tvOS | 未执行 |
| Javdex 独立服务端，客户端信任证书的 HTTPS | macOS、iOS、tvOS | 未执行 |
| Jellyfin 12.4.0，Direct Mode 对照 | 可用的真实 Infuse 客户端 | 未执行 |

实机验收仍是发布条件。每次验收应记录客户端型号、系统、Infuse 版本、宿主构建和传输方式，并逐项记录手动添加、账号登录、库浏览、海报、MP4 与 MKV 原片起播及前后拖动。出现兼容问题时，保留脱敏后的请求方法、路径、参数名、响应状态和令牌传递方式。[兼容方案与发布验收条件](../JELLYFIN_WEB_COMPATIBILITY_DESIGN.md#发布验收) · [Firecore Direct Mode](https://support.firecore.com/hc/en-us/articles/360006462093-Streaming-from-Plex-Emby-and-Jellyfin)
