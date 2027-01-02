# 桌面片段页开发验证

2027-01-02 在 `dev` 分支 `7c35a2803fd8099dd0c057d2802321a93a998115` 之上的开发工作区验证[桌面片段页](../CLIPS_PAGE_DESIGN.md)。对应[八阶段计划](../CLIPS_PAGE_PLAN.md)。测试使用隔离的本机库、同机独立 Node 服务端、配对的桌面测试配置和合成片源。平台为 macOS 26.5 arm64、Node 22.23.2。结果限于开发构建。

## 数据与交互

| 验证入口 | 结果 |
| --- | --- |
| `npm test` | 通过。Electron 测试阶段 5,679 项通过、38 项跳过、0 项失败。下列收尾修改另做定向复测。 |
| `node scripts/run-electron-tests.mjs packages/library/src/db/migrations.test.ts packages/library/src/catalog/catalogBackup.test.ts` | 112 项通过，1 项跳过。覆盖 0.10.2 的 Schema 26 升至 27、本机与远程恢复、拒绝不完整快照。带软删除列的旧开发库保持原样，避免历史删除项重新可见。 |
| `node scripts/run-electron-tests.mjs apps/desktop/src/renderer/src/notes/VideoNoteEditor.test.tsx apps/desktop/src/renderer/src/components/settings/BackupSettingsPanel.test.tsx` | 83 项通过。包括跨窗口 Shift 多选、读取取消后重试、中间页延迟、批量上限及备份提示。 |
| `npm run typecheck`、`npm run desktop:build`、`npm run server:build`、`npm run pages:test` | 通过。修改文件另做 ESLint 和 `git diff --check`。 |
| `npm run server:test`、`npm run server:smoke:node` | 通过。重新构建后复测独立宿主的生产安装、SQLite、HTTP、Range、写入授权、图片与重启。服务端测试共 95 项通过、6 项跳过。 |
| `npm run test:ui`、`npm run test:ui:matrix`、`npm run test:playback:navigation` | 通过。通用界面矩阵通过 486 项，窗口宽度涵盖 1,440、1,000、640 和 480 像素。用下列桌面场景另查片段页宽窄窗口、面板、菜单、返回和键盘焦点。 |
| `npm run test:playback:queue`、`npm run test:playback:queue:scale` | 通过。影片队列覆盖 12、605、10,000 部，含跨页、取消、搜索、重开和保存。 |
| `npm run test:playback:remote -- --queue` | macOS 支持的子集通过，含配对和撤权。 |

### 桌面实测

```sh
node scripts/video-notes-acceptance.mjs
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-acceptance.mjs --remote
node scripts/video-notes-acceptance.mjs --enhancements --case=center
node scripts/video-notes-performance.mjs
node --require ./scripts/register-test-paths.cjs --import tsx scripts/video-notes-performance.mjs --remote
```

- 基础场景本机与远程均通过。覆盖书签、I/O 和反向拖选、重叠标记、终点暂停、返回原位置、跨片跳过、观看记录隔离、并发另存、Markdown 和 ZIP 往返、键盘筛选和批量收藏。
- 增强场景按 `--case` 单独执行。本机与远程均通过 `center`、`deleteImpact`、`collect`、`smart`、`saveQueue`、`resume`。验证了删除影响、部分已收录、去重、智能条件、保存临时队列、续播与切换随机后立即停止的模式记忆。
- 本机另通过 `attention`、`panel`、`editLatest`、`sameRange`、`discardRemoved`、`detail`、`sort`、`arrange`、`move`、`manage`、`pinFrame`、`exportClips`、`exportFrames`、`drafts`、`rangeShots`、`privateMotion`、`inlineMotion`、`copyTime`、`displayShot`。未逐一复测其余增强脚本。
- 复测前修正了悬停工具互相遮挡、卡片操作焦点路径、快速拖动的重复查询以及切换模式后立即停止的记忆时机。旧脚本中的混合首页、书签互转、恢复和外部随机操作已按新入口调整。

## 大列表和切换

测试库有 100,000 条笔记、100,000 条标签关联和单片 1,000 条标记。查询验证 60,066 条片段的完整标识集合及首尾两页顺序。另取 201 段验证实播，创建一份 10,000 段手动清单，逆序重排后逐项比对顺序队列和随机队列的成员。耗时为一次工作区采样，包含测试进程间通信，不能作为性能承诺。

| 指标 | 本机 | 远程 |
| --- | ---: | ---: |
| 进入片段页到首批可见 | 297 ms | 340 ms |
| 快速滚动后搜索到内容可见 | 772 ms | 1,017 ms |
| 完整结果读取并核对成员与首尾 | 842 ms | 1,811 ms |
| 读取结果、取前 201 段并起播 | 758 ms | 1,070 ms |
| 10,000 段清单顺序起播 | 591 ms | 889 ms |
| 10,000 段清单随机起播 | 707 ms | 682 ms |
| 浏览前和浏览预览后桌面工作集 | 669 → 1,977 MiB | 500 → 626 MiB |

工作集取 Electron 各进程工作集之和，可能重复计算共享内存。远程列不含独立服务端进程。不同轮次有波动，本机大库的内存增量仍需单独剖析。滚动样本中，本机和远程各收集 60 帧，均未出现超过 50 ms 的间隔。未做长时间内存稳定性测试。

本次实现与原计划有一处差异。列表按视区分页，开始结果连播时在一次 SQLite 读事务内取得完整的有序片段摘要，避免翻页期间修改引起遗漏或重复。取消或更改条件后丢弃迟到的响应，启动后隐藏取消读取。已发出的查询及传输仍可能完成，峰值内存和传输量随匹配数增加。

## 跨视频切换

运行 `node scripts/video-notes-acceptance.mjs --enhancements --case=clipStart` 及追加 `--javdex-cpu` 的同一场景。两轮采样均复用了预加载的下一段，未采到片头或空白画面。交接到下一段目标色首次可见，VideoToolbox 为 80、124 ms，CPU 为 59、39 ms。末轮从上一段最后一次采到绿色画面到下一段首次采到蓝色画面的间隔分别为 29、16 ms。结果仅描述这两轮合成视频的画面切换，不能证明音画无缝。

## 尚未覆盖

- macOS 只验证开发构建。未验证安装包、真实异机网络或长时间播放。切换使用静音合成样本，音频连续性未测。
- Windows 和 Linux 的实际解码、跨片切换及安装包均未测。
- 本机无法连接 Docker 守护进程。容器安装及 `npm run server:smoke:backup` 双向备份恢复未测。宿主进程与库级测试的结果单独列在上方。
