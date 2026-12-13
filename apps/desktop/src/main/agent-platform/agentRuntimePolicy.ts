import { DEFAULT_MODEL_CONTEXT_TOKENS } from '@shared/modelManagementTypes'
import type { PiRuntimeSettingsProjection } from './types'

/** New runs use a bounded policy; restored runs keep their frozen settings. */
export function agentCompactionPolicy(contextWindow: number): PiRuntimeSettingsProjection['compaction'] {
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) throw new Error('模型上下文窗口必须是正整数')
  // Scale smoothly from the previous 128k budget to the full 256k budget.
  const scale = Math.min(1, Math.max(0.5, contextWindow / DEFAULT_MODEL_CONTEXT_TOKENS))
  const quarter = Math.floor(contextWindow / 4)
  return {
    enabled: true,
    reserveTokens: Math.min(Math.floor(32_768 * scale), quarter),
    keepRecentTokens: Math.min(Math.floor(40_000 * scale), quarter)
  }
}
