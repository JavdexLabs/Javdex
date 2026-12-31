import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { PlaybackSource } from '../playbackSource'
import { LOCAL_MODEL_ASSETS } from '../../services/localModels/runtimeManifest'
import { SUBTITLE_CHUNK_SECONDS, type SubtitleCue } from './subtitleDocument'
import type { SubtitleAudioQuality } from './subtitleAudioTimeline'

import { atomicWrite } from '../../utils/atomicWrite'

const AI_SUBTITLE_ASR_VERSION = 'kotoba-v2-q5-silero-v6.2-whisper-b5130-decode-v1'
const AI_SUBTITLE_TRANSLATION_VERSION = 'qwen3-1.7b-q4-llama-b11435-prompt-v1'

const cueSchema = z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().nonnegative(),
  japanese: z.string().min(1).max(1800), chinese: z.string().min(1).max(3600).optional() }).strict()
const chunkSchema = z.object({ version: z.literal(1), index: z.number().int().nonnegative(),
  audioQuality: z.enum(['estimated', 'partial']).optional(),
  translated: z.boolean(), translationVersion: z.string().max(128).optional(), cues: z.array(cueSchema).max(1000) }).strict()
export interface SubtitleChunk { index: number; translated: boolean; cues: SubtitleCue[]; audioQuality?: SubtitleAudioQuality }
export function subtitleCacheKey(source: PlaybackSource, audioIdentity: string, asrVersion = AI_SUBTITLE_ASR_VERSION): string {
  // Grant URLs are intentionally excluded. Local replacement and catalog/server identity invalidate caches.
  // Exact default weights keep the original cache identity across the model-store upgrade.
  const asrIdentity = asrVersion.startsWith('haas-') ? asrVersion
    : asrVersion === AI_SUBTITLE_ASR_VERSION || asrVersion === LOCAL_MODEL_ASSETS.find(asset => asset.id === 'kotoba')!.sha256
      ? AI_SUBTITLE_ASR_VERSION : [AI_SUBTITLE_ASR_VERSION, asrVersion]
  // resumeKey owns stable catalog/server/resource identity; identityKey also contains connection epochs.
  return createHash('sha256').update(JSON.stringify([source.resumeKey, source.revision, source.target,
    source.fileIdentity ?? source.resumeKey, audioIdentity, asrIdentity, 'ja'])).digest('hex')
}
export function createSubtitleCache(root: string, key: string, persist = true, translationVersion = AI_SUBTITLE_TRANSLATION_VERSION) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('字幕缓存身份无效')
  // Keep prompt/decoder changes authoritative even when a selected weight hash is supplied.
  const translationIdentity = translationVersion === AI_SUBTITLE_TRANSLATION_VERSION
    || translationVersion === LOCAL_MODEL_ASSETS.find(asset => asset.id === 'translation-model')!.sha256 ? AI_SUBTITLE_TRANSLATION_VERSION
    : createHash('sha256').update(JSON.stringify([AI_SUBTITLE_TRANSLATION_VERSION, translationVersion])).digest('hex')
  const directory = path.join(root, key)
  const memory = new Map<number, SubtitleChunk>()
  return {
    directory,
    async read(index: number): Promise<SubtitleChunk | null> {
      const entry = memory.get(index)
      if (entry) return structuredClone(entry)
      if (!persist) return null
      try {
        const file = path.join(directory, `${index}.json`)
        if ((await fs.stat(file)).size > 1024 * 1024) return null
        const parsed = chunkSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')))
        if (!parsed.success || parsed.data.index !== index) return null
        // A valid context cue can straddle a boundary, but its midpoint must belong
        // to this chunk. Reject only this checkpoint, leaving its neighbours intact.
        if (parsed.data.cues.some(cue => cue.end <= cue.start || !cue.japanese.trim()
          || Math.floor((cue.start + cue.end) / 2 / SUBTITLE_CHUNK_SECONDS) !== index)) return null
        const chunk: SubtitleChunk = { index, translated: parsed.data.translated, cues: parsed.data.cues,
          ...(parsed.data.audioQuality && { audioQuality: parsed.data.audioQuality }) }
        if (parsed.data.translationVersion !== translationIdentity) {
          chunk.translated = false; chunk.cues = chunk.cues.map(({ start, end, japanese }) => ({ start, end, japanese }))
        } else if (chunk.translated && chunk.cues.some(cue => !cue.chinese?.trim())) {
          chunk.translated = false
          for (const cue of chunk.cues) if (!cue.chinese?.trim()) delete cue.chinese
        }
        memory.set(index, chunk)
        return structuredClone(chunk)
      } catch { return null }
    },
    async write(chunk: SubtitleChunk): Promise<void> {
      const parsed = chunkSchema.parse({ ...chunk, version: 1, translationVersion: translationIdentity })
      if (persist) await atomicWrite(path.join(directory, `${chunk.index}.json`), JSON.stringify(parsed))
      memory.set(chunk.index, structuredClone(chunk))
    },
    async clear(): Promise<void> { memory.clear(); await fs.rm(directory, { recursive: true, force: true }) }
  }
}
