---
title: Docker 服务端部署指南
description: 详解 Javdex 独立服务端容器部署、三卷模型（/data、/program、/media）、网络门禁与权限配置。
---

将 Javdex 部署在 NAS（群晖、威联通、Unraid、TrueNAS、极空间、绿联）或常开的家用 Linux 服务器上，可以让服务器 24 小时在后台持续监控文件夹并提供局域网访问，电脑无需整天开机。

Javdex 采用 **容器内托管管理器架构**，只需单个 Docker 容器即可提供完整服务、网页与 Jellyfin 只读接入以及应用内托管升级。`0.10.1` 镜像沿用 0.9.4 的托管运行环境 **版本 2**。

---

## 容器架构与三卷模型

Javdex 官方镜像（`ghcr.io/javdexlabs/javdex-server:0.10.1`）内部采用双层进程设计，并严格依赖三个独立的数据卷挂载：

```mermaid
flowchart TB
  subgraph DockerContainer["Docker 容器 (ghcr.io/javdexlabs/javdex-server:0.10.1 · 运行环境 v2)"]
    direction TB
    Manager["/opt/javdex-manager (UID 0: root 守护网关)<br/>监听外部 8096 单端口 · TLS/HTTP 双协议分流"]
    Business["/program/releases/0.10.1/ (UID 1000: 业务子进程)<br/>监听回环 127.0.0.1:8098 · SQLite 业务读写"]
    Manager -->|setpriv 降权启动与进程守护| Business
  end

  subgraph HostVolumes["宿主机数据卷挂载 (Volumes)"]
    DataVol["/data 卷 (持久化数据)<br/>library.db, media_assets, instance.lock<br/>⚠️ 必须为本地文件系统 (严禁 NFS/SMB/FUSE)"]
    ProgVol["/program 卷 (托管程序卷)<br/>.javdex-program, TLS证书, release闭包<br/>⚠️ 0.9.0 及以上必须挂载独立持久卷"]
    MediaVol["/media 卷 (影片资源目录)<br/>挂载你的电影文件夹 (:rw 读写权限)"]
    ConfigVol["/config/server.json (只读配置文件)"]
  end

  DataVol <-->|读写| Business
  ProgVol <-->|更新管理| Manager
  MediaVol <-->|读取视频与写回 .javdex-root| Business
  ConfigVol -.->|启动时读取| Manager
```

### 为什么 0.9.0 必须挂载 `/program` 卷？
在早期的 0.8.0 版本中，服务程序直接固定在只读镜像内部。从 **0.9.0** 开始，为了支持直接在桌面客户端一键上传 `.javdex-update` 包执行零停机无缝升级，容器管理器需要将可执行程序闭包部署在独立的 `/program` 卷中。**未挂载 `/program` 卷的容器将无法保存升级状态和 TLS 自签名证书**。

---

## 挂载目录与文件系统硬性要求

:::danger[核心安全红线：/data 卷严禁使用网络挂载]
Javdex 在服务端底层使用 SQLite WAL 高性能并发模式。网络文件系统（如 NFS、CIFS、Samba、FUSE、9P 等）在处理底层文件锁（POSIX `flock` / `fcntl`）时存在严重的延迟与不一致缺陷，极易造成数据库死锁或永久性损坏。
源码在启动时通过系统调用 `statfs` 进行了代码级强校验：
- 若检测到 `/data` 所在文件系统为 NFS (`0x6969`)、CIFS (`0xff534d42`)、SMB (`0x517b`)、FUSE (`0x65735546`) 或 9P (`0x1021997`)，**服务将直接报错拒绝启动**！
- `/data` 必须挂载在 NAS 或宿主机的**本地物理磁盘分区**（如 ext4、btrfs、ZFS、APFS、NTFS 等本地存储池）上，且要求至少有 `64 MiB` 的剩余空间。
:::

### 媒体目录权限

本地存储默认沿用真实路径、设备号、目录编号和 `.javdex-root` 标记校验。首次创建标记、改名、导出 NFO 和保存外挂字幕都需要对应目录的写权限。只读网络共享可预置标识后用于扫描和播放。

### 网络存储的影片目录

:::note[适用范围]
请同步更新桌面客户端和 Linux 服务端。0.10.1 不支持网络存储。数据库和程序卷仍须放在独占的本地磁盘。
:::

先在 Linux 宿主机挂载共享，再将影片目录映射给服务端。账号、密码及挂载参数由宿主机管理。Javdex 会读取服务端实际可见的挂载信息，自动识别下列来源。

| 协议 | 容器内文件系统 | 确认时核对 |
| --- | --- | --- |
| SSHFS | `fuse.sshfs` | `用户@主机:/绝对路径` 和共享内目录 |
| SMB 2.1、3.x | `cifs` 或 `smb3` | 协议版本、服务器、共享名和共享内目录 |
| NFS 3、4.0 至 4.2 | `nfs` 或 `nfs4` | 协议版本、服务器、导出路径和共享内目录 |

不要自定义或隐藏挂载来源。可在服务端用 `findmnt -T /media/影片目录` 检查挂载，或查看 `/proc/self/mountinfo` 中对应的记录。不要公开包含账号信息的完整挂载参数。需要在线重挂时，可把已配置共享传播的稳定父目录以 `rslave` 方式映射进容器，并将媒体路径指向其下的共享。只绑定挂载点本身时，容器可能仍看到旧挂载。

建议为 SSHFS 配置保活和断线超时。SMB 和 NFS 在扫描、播放和写入前会检查共享是否响应。断线或 NFS 服务重启后的恢复期内，系统会暂时跳过不可用的目录，保留已有记录。已开始的文件操作仍可能等待宿主机恢复。重挂后如果服务器、共享名、导出路径或共享内目录发生变化，先核对实际挂载，确需更换来源时再重新确认。

**选择目录**时，新建媒体库向导和「设置 → 媒体库 → 来源与扫描 → 添加目录」会自动识别当前目录的存储类型。进入子目录后，以当前目录旁的标识为准。

- 点击「选择此目录」或「添加此目录」即可。系统会自动核验网络共享的来源、权限和目录标识。核验通过后直接加入，失败时保留当前目录并提示原因。修复问题后可在原处重试。
- 新建媒体库时可混选本地和网络目录。点击「创建媒体库」时才会再次核验并按需写入目录标识。取消向导不会改动目录。

使用 0.10.2-beta.1 或 beta.2 时，先创建媒体库，再到「添加目录」中手动选择「网络存储」。

每个网络目录都使用独立的 `.javdex-root`。首次添加时，服务端可以初始化可写目录的标识。只读目录须由管理员在存储端预置这个文件，内容为一行 JSON，例如 `{"version":1,"rootUuid":"<小写 UUID v4>"}`，请将占位符替换为新生成的随机值。已登记目录应保留原文件，不要复制其他目录的标识或重新生成。

**原库切换存储**时，保持容器内原目录路径不变。

1. 在原挂载仍可信时，停止扫描及文件操作，备份数据和程序卷。对每个要转换的目录点击「登记网络迁移」，核对文件样本和记录数量后登记。取消预览不会改动标记。若已换挂载且只剩旧空标记，须先恢复原环境登记。
2. 停止原服务。只迁移这一套数据和程序状态，保留原目录中的标识。确认只有一个服务实例使用这套资料库，且新端能看到正确的网络共享。
3. 用原来配对的客户端打开「确认网络来源」，核对来源、子目录、样本和原有记录。确认后原库、资源、收藏、待确认项及扫描历史继续使用原来的记录。进度仍保存在各自的播放设备上。
4. 查看任务中心的复扫结果。共享临时离线或标识不符时先恢复原挂载，系统会定期核验并复扫。非空目录突然变空时暂停清理。确认文件确已移除后，才使用「核对空目录」允许下次完整扫描按当前策略清理。

**需要回退**时，先停写并核对迁移后的所有变化。使用当前唯一的资料库，恢复原来的物理目录，再在「存储模式」中选择「恢复原本地存储」并重新核验。不要同时运行两份资料库，也不要用旧副本覆盖新端写入。转换前的数据库保护备份保存在数据目录的 `network-root-backups`，含设备授权信息，应限制访问。它不包含媒体文件和程序卷，不能替代停服备份。

### 用户权限匹配（UID / GID）
- 容器内的业务进程默认降权至 UID `1000`、GID `1000`（`node:node`）运行。
- 请确保宿主机上映射到 `/data` 与 `/media` 的文件夹，允许 UID `1000` 执行所需的读写操作。你也可以通过环境变量 `JAVDEX_SERVER_UID` 与 `JAVDEX_SERVER_GID` 自定义目标用户 ID。

---

## 标准配置范例

建议使用 `docker-compose` 进行编排部署。

### 1. `docker-compose.yml` 配置文件
新建一个目录（如 `/opt/javdex`），创建 `docker-compose.yml`：

```yaml
services:
  javdex:
    image: ghcr.io/javdexlabs/javdex-server:0.10.1
    container_name: javdex-server
    restart: unless-stopped
    stop_grace_period: 150s # 预留充裕时间让容器优雅停服保存数据库
    ports:
      - "8096:8096"
    volumes:
      # 1. 核心数据卷（必须位于本地存储池，严禁 NFS/SMB）
      - ./data:/data
      # 2. 托管程序管理卷（存放业务程序闭包与 TLS 证书）
      - ./program:/program
      # 3. 配置文件目录
      - ./config:/config:ro
      # 4. 你的视频媒体目录（根据实际路径修改，确保拥有读写权限）
      - /volume1/video:/media/movies:rw
    environment:
      # 必填：改为桌面客户端可访问且在 accessHosts 中的 HTTPS 根地址
      - JAVDEX_PUBLIC_URL=https://192.168.1.100:8096
      # 可选：指定宿主机文件所有者 UID/GID
      - JAVDEX_SERVER_UID=1000
      - JAVDEX_SERVER_GID=1000
      # 可选：媒体目录另有组权限时，填写实际附加 GID；空配置不继承管理器组
      # - JAVDEX_SERVER_GROUPS=101,100
      # 首次配置局域网 Web 登录密码（12 ~ 128 位）
      - JAVDEX_WEB_PASSWORD=YourStrongPassword123
```

### 2. `/config/server.json` 配置文件
在 `./config` 目录下创建 `server.json`：

```json
{
  "listenHost": "0.0.0.0",
  "port": 8096,
  "accessHosts": [
    "127.0.0.1",
    "localhost",
    "192.168.1.100",
    "nas.local"
  ],
  "dataDir": "/data",
  "imagesDir": "/data/media_assets",
  "mediaMounts": {
    "movies": "/media/movies"
  },
  "web": {
    "username": "admin"
  }
}
```

#### 关键字段释义：
- **`accessHosts`**（必填）：允许通过 HTTP/HTTPS 访问此服务的主机名或局域网 IP 列表。请务必将你的 NAS 局域网 IP（如 `192.168.1.100`）填入，否则跨设备请求会被反代网关安全拦截。
- **`mediaMounts`**：容器内媒体目录的映射标识字典。将 `movies` 映射至容器路径 `/media/movies`，后续桌面端远程建库时即可直接点选。

---

## 启动容器与健康检查验证

在 `docker-compose.yml` 所在目录执行：

```bash
docker compose up -d
```

### 检查运行日志
查看服务启动日志：
```bash
docker logs -f javdex-server
```
正常情况下，你会看到守护管理器顺利接管、TLS 自签名证书自动生成并输出类似日志：
```text
[manager] Listening on 0.0.0.0:8096 (Dual TLS/HTTP Gateway)
[business] Database initialized at /data/library.db (Schema 23)
[business] Server ready.
```

### 验证健康检查探针
在局域网内任意终端执行验证：
- **环境探针（HTTPS）**：
  ```bash
  curl -k https://192.168.1.100:8096/runtime/v1/info
  ```
  应返回包含 `{"format":1,"environmentVersion":2,"runtimeId":"node22-bookworm-v1"}` 及当前平台架构的 JSON 响应。
- **存活探针**：
  ```bash
  curl http://192.168.1.100:8096/live
  ```
  应返回 `ok`。
