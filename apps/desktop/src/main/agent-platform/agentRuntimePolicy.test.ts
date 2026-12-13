import { it } from 'node:test'
import assert from 'node:assert/strict'
import { agentCompactionPolicy } from './agentRuntimePolicy'

it('bounds compaction buffers for small models and caps large model buffers', () => {
  assert.deepEqual(agentCompactionPolicy(4096), { enabled: true, reserveTokens: 1024, keepRecentTokens: 1024 })
  assert.deepEqual(agentCompactionPolicy(128000), { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 })
  assert.deepEqual(agentCompactionPolicy(192_001), { enabled: true, reserveTokens: 24_576, keepRecentTokens: 30_000 })
  assert.deepEqual(agentCompactionPolicy(256_000), { enabled: true, reserveTokens: 32_768, keepRecentTokens: 40_000 })
  assert.deepEqual(agentCompactionPolicy(1_000_000), agentCompactionPolicy(256_000))
  assert.throws(() => agentCompactionPolicy(0), /正整数/)
})
