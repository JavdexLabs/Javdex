0.9.4 首个 Beta 带来后台批量元数据翻译和按文件名导入。请手动下载安装，正式版更新提示仍指向 0.9.3。

## 主要变化

- 批量翻译影片标题和简介。任务支持后台运行和逐片暂停或继续，可对照原文、编辑译文、单字段重译，以及单条或批量应用。发起时可选择翻译后直接应用，默认关闭。
- 刮削任务可按次启用自动翻译，只处理本次实际写入的标题和简介。
- 媒体库新增「直接用文件名作为番号导入」，默认关闭。开启后手动和自动扫描使用不含扩展名的完整文件名。也可以在未识别记录里点击「使用文件名」填入番号，核对后手动导入。

## 升级说明

- 从 0.9.3 升级时，现有资料库会在首次打开时自动从 schema 21 升到 22。本次只在媒体库配置表增加一个默认关闭的字段。请在退出应用或停止服务端后备份数据。如需退回 0.9.3，恢复升级前的备份。
- 桌面与服务端须一起使用 **0.9.4-beta.1**。更换 Docker 镜像时，请保留原有 `/data`、`/program` 和媒体挂载。
- 翻译任务和未应用译稿保存在发起设备的桌面工作数据库中。需要保留这些记录时，请备份完整的桌面用户数据目录。模型管理文档继续使用格式 4。


### 下载与部署

桌面用户选择对应系统的安装包即可，无需下载源码。`Javdex-Playback-Sources-0.9.4-beta.1.tar.gz` 为四个平台的总源码包，含摘要去重材料和恢复说明。

Docker 镜像：`ghcr.io/javdexlabs/javdex-server:0.9.4-beta.1`（Linux amd64 / arm64）。桌面与服务端须使用相同版本。

[Compose 示例](https://github.com/JavdexLabs/Javdex/blob/e34ef0b60c323e149ef52e4112c8a5ebb8f633ae/deploy/docker-compose.example.yml) · [JSON 配置示例](https://github.com/JavdexLabs/Javdex/blob/e34ef0b60c323e149ef52e4112c8a5ebb8f633ae/deploy/javdex-server.example.json) · [部署说明](https://github.com/JavdexLabs/Javdex/blob/e34ef0b60c323e149ef52e4112c8a5ebb8f633ae/docs/SERVER_MODE.md)。可信升级公钥已内置镜像，不需要下载公钥附件。
