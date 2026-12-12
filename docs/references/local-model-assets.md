# 本地模型固定资产来源

模型目录由 [modelCatalog.ts](../../apps/desktop/src/main/services/localModels/modelCatalog.ts) 与资产表维护；下载、导入和用途选择共用该身份，不从本页生成清单。操作与支持范围见[本地模型管理](../../website/src/content/docs/guides/ai-subtitles-and-models.md)。

## 固定上游身份

Kotoba 与 Qwen 的发布元数据于 2026-10-07 核查，Qwen 的精度范围于 2026-10-10 确定。Hy-MT3-1.8B 的两档文件于 2026-12-12 对照腾讯的发布元数据核查。代码中固定的字节数和 SHA-256 对应上游的 LFS 文件内容。

| 模型与当前精度 | 固定 revision 与依据 |
| --- | --- |
| Kotoba Whisper v2.0，Q5_0／原始 GGML | [e3a0cf6a62b95911703cfb97d819292e058f12c3](https://huggingface.co/api/models/kotoba-tech/kotoba-whisper-v2.0-ggml/revision/e3a0cf6a62b95911703cfb97d819292e058f12c3?blobs=true) |
| bartowski Qwen3 1.7B，Q4_K_M／Q5_K_M／Q6_K | [dcb19155b962dbb6389f4691a982043a8e651022](https://huggingface.co/api/models/bartowski/Qwen_Qwen3-1.7B-GGUF/revision/dcb19155b962dbb6389f4691a982043a8e651022?blobs=true) |
| Qwen 官方 Qwen3 1.7B，Q8_0 | [90862c4b9d2787eaed51d12237eafdfe7c5f6077](https://huggingface.co/api/models/Qwen/Qwen3-1.7B-GGUF/revision/90862c4b9d2787eaed51d12237eafdfe7c5f6077?blobs=true) |
| 腾讯 HY-MT2 7B，Q4_K_M／Q6_K／Q8_0 | [独立模型与许可依据](hy-mt2-model-evidence.md) |
| 腾讯 Hy-MT3 7B，Q4_K_M | [固定文件与摘要](https://huggingface.co/api/models/tencent/Hy-MT3-7B-GGUF/revision/4447cb3fa166b0a9b7219fe942a7fa979ac46423?blobs=true) · [Apache-2.0 许可](https://huggingface.co/tencent/Hy-MT3-7B-GGUF/blob/4447cb3fa166b0a9b7219fe942a7fa979ac46423/LICENSE.txt) · [生成配置](https://huggingface.co/tencent/Hy-MT3-7B/blob/769b1a2c00af445807aa1b623a43f21549b9feae/generation_config.json) |
| 腾讯 Hy-MT3-1.8B，Q4_K_M／Q8_0 | [固定文件与摘要](https://huggingface.co/api/models/tencent/Hy-MT3-1.8B-GGUF/revision/02969629feae5b30a9c084179517a5de188f8862?blobs=true) · [采样参数](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/blob/02969629feae5b30a9c084179517a5de188f8862/README.md) · [结束标记](https://huggingface.co/tencent/Hy-MT3-1.8B/blob/3e6f986e50bc409f31168973183bf653b236174d/generation_config.json) · [对话模板](https://huggingface.co/tencent/Hy-MT3-1.8B/blob/3e6f986e50bc409f31168973183bf653b236174d/chat_template.jinja) |

Kotoba 原始 GGML 的 F16 标签来自[发布者默认转换指令](https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-ggml/blob/e3a0cf6a62b95911703cfb97d819292e058f12c3/README.md)，不是逐张量类型实测。bartowski 和 Qwen 官方的 Q8_0 文件名、大小和摘要不同，不能只按精度名称互换发布者。bartowski 模型卡的部分显示名与实际文件名不同，应使用文件 API 的真实 `rfilename`。

2026-12-12 在 Windows x64 CPU 上通过应用分别导入 Hy-MT3-1.8B 的 Q4_K_M 和 Q8_0，校验两份文件的大小和 SHA-256。两档均使用 llama.cpp b11435 完成了日语文本和一条日语字幕的中文翻译。

早期调查列出的其它精度不属于当前应用目录，已移除的 Index-Translate 也不构成支持或迁移承诺。以往各模型与平台的推理结果见[历史验证记录](../archive/local-ai/implementation-and-validation-2026-10.md)。
