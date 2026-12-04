---
status: accepted
---

# 在网页服务的统一入口提供 Jellyfin 兼容访问

桌面本地模式与独立服务端共用 HTTP 适配层。Jellyfin 兼容访问是网页服务的固有能力，由网页服务开关统一控制。播放器沿用网页访问账密登录，获得仅用于 Jellyfin 兼容接口的只读令牌。目录、图片和原片读取沿用媒体库可见性与根目录身份校验。 [ADR-0027](0027-isolate-read-only-lan-web-access.md) · [ADR-0029](0029-server-mode-extends-root-and-web-isolation.md)

两种模式沿用现有局域网端口。桌面本地提供 HTTP，独立服务端提供 HTTP 与 HTTPS。现有部署的自签证书信任保存在 Javdex 桌面端，第三方播放器独立校验证书，因此保留局域网 HTTP 直连。托管网关和业务层分别按方法与路径限定 Jellyfin 路由。管理、桌面播放授权和更新继续受现有 HTTPS 与凭据规则约束。 [ADR-0031](0031-manage-server-releases-inside-one-container.md) · [服务端入口合同](../SERVER_MODE_CONTRACT_INVENTORY.md)

独立服务端首版随包含新网关的容器镜像与匹配的业务构建一同发布，验收两层路由规则及既有接口的授权边界。 [实现与验收方案](../JELLYFIN_WEB_COMPATIBILITY_DESIGN.md)
