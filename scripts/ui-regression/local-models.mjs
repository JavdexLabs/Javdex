const family = (id, name, publisher, bytes) => ({ id, name, purpose: id === 'kotoba' ? '日语语音转写' : '本地文本翻译', version: name,
  bytes, installed: false, inUse: false, selectedVariant: `${id}-q4_k_m`, variants: [{ id: `${id}-q4_k_m`, precision: 'Q4_K_M',
    format: id === 'kotoba' ? 'GGML' : 'GGUF', publisher, bytes, source: `https://huggingface.co/${publisher}/${id}`,
    installed: false, ready: false, readiness: 'missing-model', recommended: true, inUse: false, references: [] }] })
export const modelState = { revision: 'fixture', usage: { subtitleRecognition: { model: 'kotoba', variant: 'kotoba-q4_k_m' },
  subtitleTranslation: { model: 'hy-mt2-7b', variant: 'hy-mt2-7b-q4_k_m' },
  textTranslation: { mode: 'local', model: 'qwen3', variant: 'qwen3-q4_k_m' } }, downloadSource: 'official', supported: true,
  directory: 'D:/模型存储/测试目录/较长的模型管理路径/models', defaultDirectory: 'D:/models', operation: null,
  activeModel: null, activeVariant: null, downloadBytes: 0, downloadTotal: 0, downloadLabel: null, error: null,
  models: [family('kotoba', 'Kotoba Whisper', 'kotoba-tech', 1520000000), family('qwen3', 'Qwen3 1.7B', 'bartowski', 1280000000),
    family('hy-mt2-7b', 'HY-MT2 7B', 'tencent', 4624648896)] }
