import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { readTestUserDataPath } from '@shared/appIdentity'
import type { ModelCacheCompatibility } from '@shared/aiConfigurationTypes'
import {
  BUILT_IN_LLM_PROVIDER_BY_ID,
  BUILT_IN_LLM_PROVIDERS,
  BUILT_IN_LLM_CATALOG_VERSION,
  LLM_OUTPUT_32K,
  LLM_PROVIDER_PROTOCOLS,
  type LlmProviderProtocol,
  isLlmProviderProtocol,
  llmProtocolToRuntimeApi,
  llmRuntimeApiToProtocol,
  buildLlmProviderViewModels,
  inferLlmModelKind,
  isReservedLlmProviderId,
  isValidCustomLlmProviderId,
  normalizeDefaultLlmSelection
} from '@shared/llmProviders'
import type { AppSettings } from '@shared/settingsTypes'
import { llmRequestEndpoints } from '../services/llmClient'
import {
  DEFAULT_MODEL_CONTEXT_TOKENS,
  MODEL_MANAGEMENT_SCHEMA_VERSION,
  type ManagedModel,
  type ManagedModelConnection,
  type ManagedModelConnectionView,
  type ManagedModelView,
  type ManualModelOverrides,
  type ModelCandidate,
  type ModelManagementApplyInput,
  type ModelManagementCommand,
  type ModelManagementDocument,
  type ModelManagementErrorCode,
  type ModelManagementSnapshot,
  type ModelRuntimeMetadata,
  type ModelTestResult,
  type ModelWorkloadAssignment,
  type ModelWorkloadAssignmentView,
  type ModelWorkloadId,
  type SaveModelConnectionInput
} from '@shared/modelManagementTypes'
import { getPublicLlmProviderConfigs, getSettings } from '../settings/settingsStore'
import {
  deleteLlmApiKey,
  getLlmApiKey,
  hasLlmApiKey,
  saveLlmApiKeys
} from '../settings/llmSecretStore'
import {
  listResolvedLlmProviderModels,
  testResolvedLlmModelConnection
} from '../services/llmConnectionTest'
import type {
  ResolvedLlmModelRequestConfig,
  ResolvedLlmRequestConfig
} from '../services/llmClient'
import { llmFetch } from '../utils/llmFetch'
import type { CredentialLease, ResolvedModelAccess } from './types'

const CONFIG_FILE = 'ai-configuration.json'
const SETTINGS_BACKUP_FILE = 'settings.llm-v1.backup.json'
const LOCAL_MODEL_CONTEXT_TOKENS = 128_000
const MODEL_OUTPUT_DEFAULT = 16_384
const LEASE_TTL_MS = 5 * 60 * 1000
const DEFAULT_RUNTIME = {
  thinkingLevel: 'medium' as const,
  maxTokens: 0,
  timeoutMs: 120_000
}

const safePositiveInteger = z.number().int().positive().refine(Number.isSafeInteger)
const safeNonNegativeInteger = z.number().int().nonnegative().refine(Number.isSafeInteger)
const nonEmptyString = z.string().min(1)
const capabilityStateSchema = z.union([z.boolean(), z.literal('unknown')])
const probeEvidenceSchema = z.object({
  source: z.enum(['probe', 'manual', 'migration']),
  checkedAt: nonEmptyString,
  note: z.string().optional()
}).strict()
const cacheCompatibilitySchema = z.object({
  supportsPromptCache: capabilityStateSchema,
  supportsLongCacheRetention: z.boolean(),
  cacheControlFormat: z.literal('anthropic').optional(),
  sessionAffinityFormat: z.enum(['openai', 'openai-nosession', 'openrouter']).optional(),
  sendSessionAffinityHeaders: z.boolean(),
  evidence: probeEvidenceSchema
}).strict()
const capabilitiesSchema = z.object({
  tools: capabilityStateSchema,
  vision: capabilityStateSchema,
  reasoning: capabilityStateSchema
}).strict()
const runtimeMetadataSchema = z.object({
  api: z.enum(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']),
  contextWindow: safePositiveInteger,
  maxTokens: safePositiveInteger,
  capabilities: capabilitiesSchema,
  cache: cacheCompatibilitySchema
}).strict()
const manualOverridesSchema = z.object({
  contextWindow: safePositiveInteger.optional(),
  maxTokens: safePositiveInteger.optional(),
  capabilities: capabilitiesSchema.partial().strict().optional(),
  cache: cacheCompatibilitySchema.omit({ evidence: true }).partial().extend({
    evidence: probeEvidenceSchema
  }).strict().optional()
}).strict()
const connectionSchema = z.object({
  id: nonEmptyString,
  providerId: nonEmptyString,
  name: nonEmptyString,
  source: z.enum(['builtin', 'custom']),
  protocol: z.enum(LLM_PROVIDER_PROTOCOLS),
  baseUrl: nonEmptyString,
  proxyUrl: z.string().optional(),
  credentialRef: nonEmptyString,
  local: z.boolean(),
  agentCompatible: z.boolean(),
  enabled: z.boolean()
}).strict()
const modelSchema = z.object({
  id: nonEmptyString,
  connectionId: nonEmptyString,
  modelId: nonEmptyString,
  name: nonEmptyString,
  kind: z.literal('chat'),
  builtin: z.boolean(),
  baseline: runtimeMetadataSchema,
  manualOverrides: manualOverridesSchema.optional()
}).strict()
const workloadSelectionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('inherit-default') }).strict(),
  z.object({ mode: z.literal('explicit'), modelRef: nonEmptyString }).strict()
])
const assignmentSchema = z.object({
  workloadId: z.enum(['app-default', 'plugin-developer', 'library-curator']),
  model: workloadSelectionSchema,
  runtime: z.object({
    thinkingLevel: z.enum(['minimal', 'low', 'medium', 'high']),
    maxTokens: safeNonNegativeInteger,
    timeoutMs: safePositiveInteger
  }).strict(),
  limits: z.object({
    maxTurns: safeNonNegativeInteger,
    maxContextTokens: safePositiveInteger
  }).strict()
}).strict()
const modelManagementDocumentSchema = z.object({
  schemaVersion: z.literal(MODEL_MANAGEMENT_SCHEMA_VERSION),
  builtinCatalogVersion: safeNonNegativeInteger.optional(),
  revision: nonEmptyString,
  updatedAt: nonEmptyString,
  connections: z.array(connectionSchema),
  models: z.array(modelSchema),
  assignments: z.array(assignmentSchema)
}).strict()

// Released formats upgrade directly to the current document; no intermediate write.
const previousModelDocumentSchema = modelManagementDocumentSchema.omit({ builtinCatalogVersion: true }).extend({
  schemaVersion: z.literal(3)
})
const legacyModelDocumentSchema = previousModelDocumentSchema.extend({
  schemaVersion: z.literal(2),
  assignments: z.array(assignmentSchema.extend({
    runtime: assignmentSchema.shape.runtime.extend({ cacheRetention: z.enum(['none', 'short', 'long']) }),
    compaction: z.object({ enabled: z.boolean(), reserveTokens: safeNonNegativeInteger, keepRecentTokens: safeNonNegativeInteger }).strict()
  }))
})

export interface ModelConfigurationStore {
  read(): unknown | null
  write(document: ModelManagementDocument): void
  backupLegacySettings(settings: AppSettings): void
}

export interface CredentialVaultPort {
  has(providerId: string): boolean
  read(providerId: string): string
  write(providerId: string, value: string): void
  remove(providerId: string): void
}

export interface ProviderTransportPort {
  discover(config: ResolvedLlmRequestConfig, signal: AbortSignal): Promise<ModelCandidate[]>
  test(
    config: ResolvedLlmModelRequestConfig,
    signal: AbortSignal
  ): Promise<string>
}

export interface ModelManagementDependencies {
  store: ModelConfigurationStore
  credentials: CredentialVaultPort
  providerTransport: ProviderTransportPort
  readLegacySettings(): AppSettings
  now(): Date
  nextRevision(): string
}

export class ModelManagementError extends Error {
  constructor(
    readonly code: ModelManagementErrorCode,
    message: string,
    readonly usages?: ModelWorkloadId[]
  ) {
    super(message)
    this.name = 'ModelManagementError'
  }
}

function stableIdPart(value: string): string {
  return encodeURIComponent(value.trim()).replace(/%/g, '_').slice(0, 120)
}

function connectionId(providerId: string): string {
  return `connection:${stableIdPart(providerId)}`
}

function modelRef(providerId: string, modelId: string): string {
  return `model:${stableIdPart(providerId)}:${stableIdPart(modelId)}`
}

function cacheCompatibility(
  providerId: string,
  protocol: string,
  checkedAt: string
): ModelCacheCompatibility {
  if (providerId === 'anthropic' && protocol === 'anthropic-messages') {
    return {
      supportsPromptCache: true,
      supportsLongCacheRetention: true,
      cacheControlFormat: 'anthropic',
      sendSessionAffinityHeaders: false,
      evidence: { source: 'migration', checkedAt, note: 'Anthropic Messages 显式兼容配置' }
    }
  }
  if (protocol === 'anthropic-messages') {
    return {
      supportsPromptCache: 'unknown',
      supportsLongCacheRetention: false,
      sendSessionAffinityHeaders: false,
      evidence: { source: 'migration', checkedAt, note: 'Anthropic-compatible 连接未提供缓存证据' }
    }
  }
  if (providerId === 'openai' && (protocol === 'openai-chat' || protocol === 'openai-responses')) {
    return {
      supportsPromptCache: true,
      supportsLongCacheRetention: true,
      sessionAffinityFormat: 'openai',
      sendSessionAffinityHeaders: true,
      evidence: { source: 'migration', checkedAt, note: 'OpenAI 显式兼容配置' }
    }
  }
  if (providerId === 'openrouter' && protocol === 'openai-chat') {
    return {
      supportsPromptCache: true,
      supportsLongCacheRetention: false,
      sessionAffinityFormat: 'openrouter',
      sendSessionAffinityHeaders: true,
      evidence: { source: 'migration', checkedAt, note: 'OpenRouter 显式兼容配置' }
    }
  }
  return {
    supportsPromptCache: 'unknown',
    supportsLongCacheRetention: false,
    sendSessionAffinityHeaders: false,
    evidence: { source: 'migration', checkedAt, note: '未声明缓存能力，按未知处理' }
  }
}

function defaultOutputTokens(connection: ManagedModelConnection, modelId: string, reportedLimit?: number): number {
  if (connection.local) return MODEL_OUTPUT_DEFAULT
  let limit = reportedLimit
  if (limit === undefined) {
    const provider = BUILT_IN_LLM_PROVIDER_BY_ID.get(connection.providerId)
    // A custom gateway can expose the same model IDs with different limits.
    if (provider && URL.parse(connection.baseUrl)?.origin === new URL(provider.defaultBaseUrl).origin) {
      limit = provider.models.find(model => model.id === modelId)?.verifiedOutputTokens
    }
  }
  if (limit === undefined) return MODEL_OUTPUT_DEFAULT
  return limit >= LLM_OUTPUT_32K ? LLM_OUTPUT_32K : Math.min(limit, MODEL_OUTPUT_DEFAULT)
}

function defaultMetadata(
  connection: ManagedModelConnection,
  modelId: string,
  checkedAt: string,
  { protocol = connection.protocol, reportedLimit }: { protocol?: LlmProviderProtocol; reportedLimit?: number } = {}
): ModelRuntimeMetadata {
  return {
    api: llmProtocolToRuntimeApi(protocol),
    contextWindow: connection.local ? LOCAL_MODEL_CONTEXT_TOKENS : DEFAULT_MODEL_CONTEXT_TOKENS,
    maxTokens: defaultOutputTokens(connection, modelId, reportedLimit),
    capabilities: {
      tools: connection.agentCompatible,
      vision: 'unknown',
      reasoning: 'unknown'
    },
    cache: cacheCompatibility(connection.providerId, protocol, checkedAt)
  }
}

export function effectiveModelMetadata(model: ManagedModel): ModelRuntimeMetadata {
  const overrides = model.manualOverrides
  return {
    ...structuredClone(model.baseline),
    ...(overrides?.contextWindow !== undefined ? { contextWindow: overrides.contextWindow } : {}),
    ...(overrides?.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
    capabilities: {
      ...model.baseline.capabilities,
      ...overrides?.capabilities
    },
    cache: {
      ...model.baseline.cache,
      ...overrides?.cache,
      evidence: overrides?.cache?.evidence ?? model.baseline.cache.evidence
    }
  }
}

function formatSchemaIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const location = issue.path.length > 0 ? issue.path.join('.') : 'document'
    return `${location}: ${issue.message}`
  })
}

function selectionForProviderModel(
  models: readonly ManagedModel[],
  connections: readonly ManagedModelConnection[],
  providerId: string,
  requestedModelId: string
): string | undefined {
  const connection = connections.find((item) => item.providerId === providerId)
  return models.find(
    (item) => item.connectionId === connection?.id && item.modelId === requestedModelId
  )?.id
}

// Old assignments stored a number without recording whether it was explicitly chosen.
function upgradeContextLimit(tokens: number): number {
  return tokens === 128_000 ? DEFAULT_MODEL_CONTEXT_TOKENS : tokens
}

function workloadAssignment(
  workloadId: Exclude<ModelWorkloadId, 'app-default'>,
  settings: AppSettings
): ModelWorkloadAssignment {
  return {
    workloadId,
    model: { mode: 'inherit-default' },
    runtime: { ...DEFAULT_RUNTIME },
    limits: workloadId === 'plugin-developer'
      ? {
          maxTurns: settings.pluginDevAgentMaxTurns,
          maxContextTokens: upgradeContextLimit(settings.pluginDevAgentMaxContextTokens)
        }
      : { maxTurns: 0, maxContextTokens: DEFAULT_MODEL_CONTEXT_TOKENS }
  }
}

export function migrateModelManagementDocument(
  settings: AppSettings,
  revision: string,
  now: Date
): ModelManagementDocument {
  const checkedAt = now.toISOString()
  const publicSettings = {
    ...settings,
    llmProviderConfigs: getPublicSettingsWithoutSecrets(settings)
  }
  const providers = buildLlmProviderViewModels(publicSettings)
  const connections: ManagedModelConnection[] = providers.map((provider) => ({
    id: connectionId(provider.id),
    providerId: provider.id,
    name: provider.name,
    source: provider.source,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    credentialRef: `llm-provider:${provider.id}`,
    local: provider.local,
    agentCompatible: provider.agentCompatible,
    enabled: true
  }))

  const models: ManagedModel[] = []
  for (const provider of providers) {
    const connection = connections.find((item) => item.providerId === provider.id)
    if (!connection) continue
    for (const model of provider.models) {
      if (inferLlmModelKind(model) !== 'chat') continue
      models.push({
        id: modelRef(provider.id, model.id),
        connectionId: connection.id,
        modelId: model.id,
        name: model.name,
        kind: 'chat',
        builtin: model.builtin === true,
        baseline: defaultMetadata(connection, model.id, checkedAt, { protocol: model.protocol })
      })
    }
  }
  // A retired preset can still be the selected model in legacy settings.
  // Preserve that identity instead of silently selecting a new shipped model.
  const savedConnection = connections.find(item => item.providerId === settings.defaultLlmProviderId)
  if (savedConnection && settings.defaultLlmModelId) {
    const savedModel = models.find(item => item.connectionId === savedConnection.id && item.modelId === settings.defaultLlmModelId)
    if (savedModel) {
      savedModel.builtin = false
    } else {
      models.push({
        id: modelRef(savedConnection.providerId, settings.defaultLlmModelId),
        connectionId: savedConnection.id,
        modelId: settings.defaultLlmModelId,
        name: settings.defaultLlmModelId,
        kind: 'chat',
        builtin: false,
        baseline: defaultMetadata(savedConnection, settings.defaultLlmModelId, checkedAt)
      })
    }
  }
  const normalized = normalizeDefaultLlmSelection({
    ...settings,
    llmProviderConfigs: getPublicSettingsWithoutSecrets(settings)
  })
  const defaultRef = selectionForProviderModel(
    models,
    connections,
    settings.defaultLlmProviderId || normalized.providerId,
    settings.defaultLlmModelId || normalized.modelId
  ) ?? models[0]?.id ?? ''
  const assignments: ModelWorkloadAssignment[] = [
    {
      workloadId: 'app-default',
      model: { mode: 'explicit', modelRef: defaultRef },
      runtime: { ...DEFAULT_RUNTIME },
      limits: { maxTurns: 0, maxContextTokens: DEFAULT_MODEL_CONTEXT_TOKENS }
    },
    workloadAssignment('plugin-developer', settings),
    workloadAssignment('library-curator', settings)
  ]
  return {
    schemaVersion: MODEL_MANAGEMENT_SCHEMA_VERSION,
    builtinCatalogVersion: BUILT_IN_LLM_CATALOG_VERSION,
    revision,
    updatedAt: checkedAt,
    connections,
    models,
    assignments
  }
}

function getPublicSettingsWithoutSecrets(
  settings: AppSettings
): ReturnType<typeof getPublicLlmProviderConfigs> {
  return Object.fromEntries(
    Object.entries(settings.llmProviderConfigs).map(([id, config]) => [
      id,
      {
        ...(typeof config.baseUrl === 'string' ? { baseUrl: config.baseUrl } : {}),
        ...(isLlmProviderProtocol(config.protocol)
          ? { protocol: config.protocol }
          : {}),
        hasApiKey: false
      }
    ])
  )
}

export function buildLegacyLlmSettingsBackup(settings: AppSettings): Record<string, unknown> {
  const providerConfigs = Object.fromEntries(
    Object.entries(getPublicSettingsWithoutSecrets(settings)).map(([providerId, config]) => [
      providerId,
      {
        ...config,
        ...(config.baseUrl ? { baseUrl: rendererSafeBaseUrl(config.baseUrl) } : {})
      }
    ])
  )
  return {
    defaultLlmProviderId: settings.defaultLlmProviderId,
    defaultLlmModelId: settings.defaultLlmModelId,
    llmProviderConfigs: providerConfigs,
    customLlmProviders: settings.customLlmProviders.map((provider) => ({
      ...structuredClone(provider),
      baseUrl: rendererSafeBaseUrl(provider.baseUrl)
    })),
    llmCustomModels: structuredClone(settings.llmCustomModels),
    pluginDevAgentMaxTurns: settings.pluginDevAgentMaxTurns,
    pluginDevAgentMaxContextTokens: settings.pluginDevAgentMaxContextTokens
  }
}

export function validateModelManagementDocument(document: ModelManagementDocument): string[] {
  const structural = modelManagementDocumentSchema.safeParse(document)
  if (!structural.success) return formatSchemaIssues(structural.error)
  document = structural.data as ModelManagementDocument
  const errors: string[] = []
  const unique = (label: string, values: readonly string[]): void => {
    const seen = new Set<string>()
    for (const value of values) {
      if (!value.trim()) errors.push(`${label} ID 不能为空`)
      else if (seen.has(value)) errors.push(`${label} ID 重复：${value}`)
      seen.add(value)
    }
  }
  unique('Connection', document.connections.map((item) => item.id))
  unique('Provider', document.connections.map((item) => item.providerId))
  unique('Model', document.models.map((item) => item.id))
  unique('Connection model', document.models.map((item) => `${item.connectionId}\0${item.modelId}`))
  unique('Workload', document.assignments.map((item) => item.workloadId))
  const connections = new Set(document.connections.map((item) => item.id))
  const models = new Map(document.models.map((item) => [item.id, item]))
  for (const model of document.models) {
    if (!connections.has(model.connectionId)) errors.push(`Model ${model.id} 引用了不存在的 Connection`)
    if (model.kind !== 'chat') errors.push(`Model ${model.id} 不是生成模型`)
    const effective = effectiveModelMetadata(model)
    if (!Number.isSafeInteger(effective.contextWindow) || effective.contextWindow <= 0) {
      errors.push(`Model ${model.id} 的 contextWindow 必须是正整数`)
    }
    if (!Number.isSafeInteger(effective.maxTokens) || effective.maxTokens <= 0) {
      errors.push(`Model ${model.id} 的 maxTokens 必须是正整数`)
    }
  }
  for (const connection of document.connections) {
    if (connection.credentialRef !== `llm-provider:${connection.providerId}`) {
      errors.push(`Connection ${connection.id} 的 credentialRef 与 providerId 不一致`)
    }
    try {
      const url = new URL(connection.baseUrl)
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('unsupported protocol')
      if (url.username || url.password) errors.push(`Connection ${connection.id} 的 Base URL 不能包含凭据`)
    } catch {
      errors.push(`Connection ${connection.id} 的 Base URL 必须是 HTTP(S) URL`)
    }
    const builtIn = BUILT_IN_LLM_PROVIDER_BY_ID.has(connection.providerId)
    if (builtIn !== (connection.source === 'builtin')) {
      errors.push(`Connection ${connection.id} 的来源与 providerId 不一致`)
    }
  }
  const requiredWorkloads: ModelWorkloadId[] = ['app-default', 'plugin-developer', 'library-curator']
  for (const workloadId of requiredWorkloads) {
    if (!document.assignments.some((item) => item.workloadId === workloadId)) {
      errors.push(`缺少用途配置：${workloadId}`)
    }
  }
  for (const assignment of document.assignments) {
    if (assignment.workloadId === 'app-default' && assignment.model.mode !== 'explicit') {
      errors.push('app-default 必须显式选择模型')
    }
    if (assignment.model.mode === 'explicit' && !models.has(assignment.model.modelRef)) {
      errors.push(`用途 ${assignment.workloadId} 引用了不存在的模型`)
    }
    if (!Number.isSafeInteger(assignment.runtime.maxTokens) || assignment.runtime.maxTokens < 0) {
      errors.push(`用途 ${assignment.workloadId} 的 maxTokens 必须是非负整数`)
    }
    if (!Number.isSafeInteger(assignment.runtime.timeoutMs) || assignment.runtime.timeoutMs <= 0) {
      errors.push(`用途 ${assignment.workloadId} 的 timeoutMs 必须是正整数`)
    }
    if (!Number.isSafeInteger(assignment.limits.maxTurns) || assignment.limits.maxTurns < 0) {
      errors.push(`用途 ${assignment.workloadId} 的 maxTurns 必须是非负整数`)
    }
    if (!Number.isSafeInteger(assignment.limits.maxContextTokens) || assignment.limits.maxContextTokens <= 0) {
      errors.push(`用途 ${assignment.workloadId} 的 maxContextTokens 必须是正整数`)
    }

  }
  return errors
}

function workloadUsages(
  document: ModelManagementDocument,
  targetModelRef: string
): ModelWorkloadId[] {
  const defaultAssignment = document.assignments.find((item) => item.workloadId === 'app-default')
  const defaultRef = defaultAssignment?.model.mode === 'explicit'
    ? defaultAssignment.model.modelRef
    : ''
  return document.assignments
    .filter((assignment) => {
      const resolved = assignment.model.mode === 'explicit' ? assignment.model.modelRef : defaultRef
      return resolved === targetModelRef
    })
    .map((assignment) => assignment.workloadId)
}

function mergeOverrides(
  current: ManualModelOverrides | undefined,
  patch: ManualModelOverrides
): ManualModelOverrides {
  return {
    ...current,
    ...patch,
    capabilities: { ...current?.capabilities, ...patch.capabilities },
    ...(patch.cache ? { cache: { ...current?.cache, ...patch.cache } } : {})
  }
}

function rendererSafeBaseUrl(value: string): string {
  try {
    const url = new URL(value)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return value.split(/[?#]/, 1)[0] ?? ''
  }
}

export class ModelManagementModule {
  private cache: ModelManagementDocument | null = null

  constructor(private readonly dependencies: ModelManagementDependencies) {}

  read(): ModelManagementSnapshot {
    return this.snapshot(this.document())
  }

  apply(input: ModelManagementApplyInput): ModelManagementSnapshot {
    const current = this.document()
    if (input.expectedRevision !== current.revision) {
      throw new ModelManagementError(
        'REVISION_CONFLICT',
        '模型配置已被其他操作更新，请刷新后重试'
      )
    }
    const next = structuredClone(current)
    const credentialMutation = this.mutate(next, input.command)
    const errors = validateModelManagementDocument(next)
    if (errors.length > 0) {
      throw new ModelManagementError('VALIDATION_FAILED', errors.join('；'))
    }
    const previousSecret = credentialMutation
      ? this.dependencies.credentials.read(credentialMutation.providerId)
      : ''
    try {
      if (credentialMutation) this.applyCredentialMutation(credentialMutation)
      for (const workloadId of this.affectedWorkloads(next, input.command)) {
        this.assertWorkloadReady(next, workloadId)
      }
      next.revision = this.dependencies.nextRevision()
      next.updatedAt = this.dependencies.now().toISOString()
      this.dependencies.store.write(next)
      this.cache = structuredClone(next)
      return this.snapshot(next)
    } catch (error) {
      if (credentialMutation) {
        try {
          if (previousSecret) {
            this.dependencies.credentials.write(credentialMutation.providerId, previousSecret)
          } else {
            this.dependencies.credentials.remove(credentialMutation.providerId)
          }
        } catch (rollbackError) {
          throw new ModelManagementError(
            'MODEL_CONFIG_PARTIAL_WRITE',
            `${(error as Error).message}；恢复模型凭据失败：${(rollbackError as Error).message}`
          )
        }
      }
      throw error
    }
  }

  async discoverModels(connectionIdValue: string, signal: AbortSignal): Promise<ModelCandidate[]> {
    const connection = this.connection(this.document(), connectionIdValue)
    const config = this.providerRequestConfig(connection)
    return this.dependencies.providerTransport.discover(config, signal)
  }

  async testModel(modelRefValue: string, signal: AbortSignal): Promise<ModelTestResult> {
    const document = this.document()
    const model = this.model(document, modelRefValue)
    if (model.kind !== 'chat') throw new Error('嵌入模型不能执行生成测试')
    const connection = this.connection(document, model.connectionId)
    const config = {
      ...this.providerRequestConfig({
        ...connection,
        protocol: llmRuntimeApiToProtocol(effectiveModelMetadata(model).api)
      }),
      modelId: model.modelId,
      signal
    }
    const sample = await this.dependencies.providerTransport.test(config, signal)
    return { modelRef: model.id, sample }
  }

  resolve(workloadId: ModelWorkloadId): ResolvedModelAccess {
    return this.resolveAccess(workloadId)
  }

  resolveTranslation(pinnedModelRef?: string) {
    return this.resolveAccess('app-default', pinnedModelRef)
  }

  private resolveAccess(workloadId: ModelWorkloadId, pinnedModelRef?: string): ResolvedModelAccess & {
    modelRef: string; connectionId: string; local: boolean
  } {
    const document = this.document()
    const { assignment, model, connection, effective } = this.assertWorkloadReady(document, workloadId, pinnedModelRef)
    const maxTokens = assignment.runtime.maxTokens === 0
      ? effective.maxTokens
      : Math.min(effective.maxTokens, assignment.runtime.maxTokens)
    const contextWindow = Math.min(effective.contextWindow, assignment.limits.maxContextTokens)
    return {
      modelRef: model.id,
      connectionId: connection.id,
      local: connection.local,
      credentialRef: connection.credentialRef,
      model: {
        providerId: connection.providerId,
        modelId: model.modelId,
        name: model.name,
        api: effective.api,
        baseUrl: connection.baseUrl,
        contextWindow,
        maxTokens,
        reasoning: effective.capabilities.reasoning === true
      },
      routeRevision: `${document.revision}:${workloadId}`,
      preset: {
        thinkingLevel: assignment.runtime.thinkingLevel,
        maxTokens,
        timeoutMs: assignment.runtime.timeoutMs,
        cacheRetention: effective.cache.supportsPromptCache === true ? 'short' : 'none'
      },
      cacheCompatibility: structuredClone(effective.cache),
      getCredentialLease: async () => this.issueCredentialLease(connection),
      fetch: llmFetch
    }
  }

  private document(): ModelManagementDocument {
    if (this.cache) return structuredClone(this.cache)
    const raw = this.dependencies.store.read()
    if (raw !== null) {
      const legacy = z.union([legacyModelDocumentSchema, previousModelDocumentSchema]).safeParse(raw)
      const candidate = legacy.success ? {
        ...legacy.data,
        schemaVersion: MODEL_MANAGEMENT_SCHEMA_VERSION,
        revision: this.dependencies.nextRevision(),
        updatedAt: this.dependencies.now().toISOString(),
        assignments: legacy.data.schemaVersion === 2 ? legacy.data.assignments.map(({ compaction: _compaction, runtime, ...assignment }) => {
          const { cacheRetention: _cacheRetention, ...settings } = runtime
          return { ...assignment, runtime: settings }
        }) : legacy.data.assignments
      } : raw
      const parsed = modelManagementDocumentSchema.safeParse(candidate)
      if (!parsed.success) {
        throw new Error(`读取模型配置失败：${formatSchemaIssues(parsed.error).join('；')}`)
      }
      const document = parsed.data as ModelManagementDocument
      const catalogChanged = this.refreshBuiltInCatalog(document)
      const errors = validateModelManagementDocument(document)
      if (errors.length > 0) throw new Error(`读取模型配置失败：${errors.join('；')}`)
      if (catalogChanged && !legacy.success) {
        document.revision = this.dependencies.nextRevision()
        document.updatedAt = this.dependencies.now().toISOString()
      }
      if (legacy.success || catalogChanged) this.dependencies.store.write(document)
      this.cache = structuredClone(document)
      return structuredClone(document)
    }
    const settings = this.dependencies.readLegacySettings()
    const migrated = migrateModelManagementDocument(
      settings,
      this.dependencies.nextRevision(),
      this.dependencies.now()
    )
    const errors = validateModelManagementDocument(migrated)
    if (errors.length > 0) throw new Error(`迁移模型配置失败：${errors.join('；')}`)
    this.dependencies.store.backupLegacySettings(settings)
    this.dependencies.store.write(migrated)
    this.cache = structuredClone(migrated)
    return structuredClone(migrated)
  }

  /** Retire unused presets while keeping referenced models and user-managed choices. */
  private refreshBuiltInCatalog(document: ModelManagementDocument): boolean {
    const catalogVersion = document.builtinCatalogVersion ?? 0
    const refreshModels = catalogVersion < BUILT_IN_LLM_CATALOG_VERSION
    let changed = refreshModels
    const checkedAt = this.dependencies.now().toISOString()
    if (catalogVersion < 2) {
      const connections = new Map(document.connections.map(item => [item.id, item]))
      for (const model of document.models) {
        const connection = connections.get(model.connectionId)
        if (!connection || connection.local) continue
        model.baseline.contextWindow = upgradeContextLimit(model.baseline.contextWindow)
        if (model.baseline.maxTokens === MODEL_OUTPUT_DEFAULT) {
          model.baseline.maxTokens = defaultOutputTokens(connection, model.modelId)
        }
      }
      for (const { limits } of document.assignments) {
        limits.maxContextTokens = upgradeContextLimit(limits.maxContextTokens)
      }
    }
    if (refreshModels) {
      const referenced = new Set(document.assignments.flatMap(assignment =>
        assignment.model.mode === 'explicit' ? [assignment.model.modelRef] : []
      ))
      document.models = document.models.filter(model => {
        if (!model.builtin) return true
        const connection = document.connections.find(item => item.id === model.connectionId)
        const provider = BUILT_IN_LLM_PROVIDERS.find(item => item.id === connection?.providerId)
        if (provider?.models.some(item => item.id === model.modelId)) return true
        if (!referenced.has(model.id)) return false
        model.builtin = false
        return true
      })
      document.builtinCatalogVersion = BUILT_IN_LLM_CATALOG_VERSION
    }
    for (const provider of BUILT_IN_LLM_PROVIDERS) {
      const existing = document.connections.find(connection => connection.providerId === provider.id)
      if (existing) {
        // A previously custom connection can now have a shipped preset. Keep
        // its endpoint, protocol, credentials and models when promoting it.
        if (existing.source === 'custom' && (provider.id === 'gemini' || provider.id === 'bailian')) {
          existing.source = 'builtin'
          changed = true
        }
      }
      const connection: ManagedModelConnection = existing ?? {
        id: connectionId(provider.id), providerId: provider.id, name: provider.name,
        source: 'builtin', protocol: provider.protocol, baseUrl: provider.defaultBaseUrl,
        credentialRef: `llm-provider:${provider.id}`, local: provider.local === true,
        agentCompatible: provider.agentCompatible, enabled: true
      }
      if (!existing) {
        document.connections.push(connection)
        changed = true
      }
      if (existing && !refreshModels) continue
      for (const model of provider.models) {
        // A saved manual model wins even when its ID is still in the new catalog.
        if (document.models.some(item => item.connectionId === connection.id && item.modelId === model.id)) continue
        document.models.push({
          id: modelRef(provider.id, model.id), connectionId: connection.id,
          modelId: model.id, name: model.name, kind: 'chat', builtin: true,
          baseline: defaultMetadata(connection, model.id, checkedAt, { protocol: model.protocol })
        })
        changed = true
      }
    }
    return changed
  }

  private snapshot(document: ModelManagementDocument): ModelManagementSnapshot {
    const connections: ManagedModelConnectionView[] = document.connections.map((connection) => {
      const modelCount = document.models.filter(
        (model) => model.connectionId === connection.id && model.kind === 'chat'
      ).length
      const hasCredential = connection.local || this.dependencies.credentials.has(connection.providerId)
      const { credentialRef: _credentialRef, proxyUrl: _proxyUrl, ...publicConnection } = connection
      return {
        ...structuredClone(publicConnection),
        baseUrl: rendererSafeBaseUrl(connection.baseUrl),
        hasCredential,
        modelCount,
        status: !connection.enabled
          ? 'disabled'
          : hasCredential && modelCount > 0
            ? 'ready'
            : 'unconfigured'
      }
    })
    const models: ManagedModelView[] = document.models.map((model) => ({
      ...structuredClone(model),
      effective: effectiveModelMetadata(model),
      hasManualOverrides: model.manualOverrides !== undefined
    }))
    const assignments: ModelWorkloadAssignmentView[] = document.assignments.map((assignment) => ({
      ...structuredClone(assignment),
      resolution: this.workloadResolution(document, assignment.workloadId)
    }))
    return {
      schemaVersion: MODEL_MANAGEMENT_SCHEMA_VERSION,
      revision: document.revision,
      updatedAt: document.updatedAt,
      connections,
      models,
      assignments,
      validationErrors: validateModelManagementDocument(document)
    }
  }

  private workloadResolution(
    document: ModelManagementDocument,
    workloadId: ModelWorkloadId
  ): ModelWorkloadAssignmentView['resolution'] {
    try {
      const { model, connection } = this.assertWorkloadReady(document, workloadId)
      return {
        ready: true,
        modelRef: model.id,
        providerName: connection.name,
        modelName: model.name
      }
    } catch (error) {
      const assignment = document.assignments.find((item) => item.workloadId === workloadId)
      const selectedRef = assignment?.model.mode === 'explicit'
        ? assignment.model.modelRef
        : document.assignments.find((item) => item.workloadId === 'app-default')?.model.mode === 'explicit'
          ? (document.assignments.find((item) => item.workloadId === 'app-default')!.model as { mode: 'explicit'; modelRef: string }).modelRef
          : undefined
      const model = document.models.find((item) => item.id === selectedRef)
      const connection = document.connections.find((item) => item.id === model?.connectionId)
      return {
        ready: false,
        ...(model ? { modelRef: model.id, modelName: model.name } : {}),
        ...(connection ? { providerName: connection.name } : {}),
        reason: (error as Error).message
      }
    }
  }

  private assertWorkloadReady(document: ModelManagementDocument, workloadId: ModelWorkloadId, pinnedModelRef?: string) {
    const assignment = document.assignments.find((item) => item.workloadId === workloadId)
    if (!assignment) throw new ModelManagementError('VALIDATION_FAILED', `缺少用途配置：${workloadId}`)
    const defaultAssignment = document.assignments.find((item) => item.workloadId === 'app-default')
    const selectedRef = assignment.model.mode === 'explicit'
      ? assignment.model.modelRef
      : defaultAssignment?.model.mode === 'explicit'
        ? defaultAssignment.model.modelRef
        : ''
    const model = document.models.find((item) => item.id === (pinnedModelRef ?? selectedRef))
    if (!model) throw new ModelManagementError('VALIDATION_FAILED', `用途 ${workloadId} 没有可用模型`)
    if (model.kind !== 'chat') {
      throw new ModelManagementError('VALIDATION_FAILED', `模型「${model.name}」不是生成模型`)
    }
    const connection = this.connection(document, model.connectionId)
    if (!connection.enabled || (!connection.local && !this.dependencies.credentials.has(connection.providerId))) {
      throw new ModelManagementError(
        'CONNECTION_NOT_READY',
        `模型提供商「${connection.name}」尚未配置完成`
      )
    }
    const effective = effectiveModelMetadata(model)
    if (workloadId !== 'app-default' && effective.capabilities.tools !== true) {
      throw new ModelManagementError(
        'MODEL_NOT_TOOL_CAPABLE',
        `模型「${model.name}」没有明确的工具调用能力`
      )
    }

    return { assignment, model, connection, effective }
  }

  private mutate(
    document: ModelManagementDocument,
    command: ModelManagementCommand
  ): { providerId: string; action: 'keep' | 'replace' | 'clear'; value?: string } | undefined {
    if (command.type === 'set-default-model') {
      const model = this.model(document, command.modelRef)
      if (model.kind !== 'chat') {
        throw new ModelManagementError('VALIDATION_FAILED', '默认用途只能选择生成模型')
      }
      const target = document.assignments.find((item) => item.workloadId === 'app-default')!
      target.model = { mode: 'explicit', modelRef: command.modelRef }
      return undefined
    }
    if (command.type === 'set-workload-assignment') {
      if (command.model.mode === 'explicit') {
        const model = this.model(document, command.model.modelRef)
        if (model.kind !== 'chat') {
          throw new ModelManagementError('VALIDATION_FAILED', 'Agent 用途只能选择生成模型')
        }
      }
      const target = document.assignments.find((item) => item.workloadId === command.workloadId)!
      target.model = structuredClone(command.model)
      target.runtime = structuredClone(command.runtime)
      target.limits = structuredClone(command.limits)
      return undefined
    }
    if (command.type === 'save-connection') {
      const input = command.connection
      this.validateConnectionInput(input)
      const builtIn = BUILT_IN_LLM_PROVIDER_BY_ID.get(input.providerId)
      const existing = document.connections.find((item) => item.providerId === input.providerId)
      const previousProtocol = existing?.protocol
      const previousAgentCompatible = existing?.agentCompatible
      const next: ManagedModelConnection = {
        id: existing?.id ?? connectionId(input.providerId),
        providerId: input.providerId,
        name: builtIn?.name ?? input.name.trim(),
        source: builtIn ? 'builtin' : 'custom',
        protocol: input.protocol,
        baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
        credentialRef: `llm-provider:${input.providerId}`,
        local: builtIn?.local === true || input.local === true,
        agentCompatible: builtIn?.agentCompatible ?? input.agentCompatible !== false,
        enabled: input.enabled !== false
      }
      const endpointChanged = existing && (existing.baseUrl !== next.baseUrl || existing.local !== next.local)
      if (endpointChanged) {
        for (const model of document.models) {
          if (model.connectionId !== next.id) continue
          if (model.baseline.maxTokens === MODEL_OUTPUT_DEFAULT || model.baseline.maxTokens === LLM_OUTPUT_32K) {
            model.baseline.maxTokens = defaultOutputTokens(next, model.modelId)
          }
        }
      }
      if (existing) Object.assign(existing, next)
      else document.connections.push(next)
      const connectionContractChanged = !existing ||
        previousProtocol !== next.protocol ||
        previousAgentCompatible !== next.agentCompatible
      if (connectionContractChanged) {
        for (const model of document.models.filter((item) => item.connectionId === next.id)) {
          model.baseline.api = llmProtocolToRuntimeApi(next.protocol)
          model.baseline.capabilities.tools = next.agentCompatible
          model.baseline.cache = cacheCompatibility(
            next.providerId,
            next.protocol,
            this.dependencies.now().toISOString()
          )
        }
      }
      if (input.apiKeyAction === 'keep') return undefined
      return {
        providerId: input.providerId,
        action: input.apiKeyAction,
        ...(input.apiKey?.trim() ? { value: input.apiKey.trim() } : {})
      }
    }
    if (command.type === 'remove-connection') {
      const connection = this.connection(document, command.connectionId)
      if (connection.source === 'builtin') {
        throw new ModelManagementError('VALIDATION_FAILED', '内置模型提供商不能删除')
      }
      const modelIds = new Set(
        document.models.filter((item) => item.connectionId === connection.id).map((item) => item.id)
      )
      const usages = Array.from(modelIds).flatMap((id) => workloadUsages(document, id))
      if (usages.length > 0) {
        throw new ModelManagementError(
          'CONNECTION_IN_USE',
          `模型提供商「${connection.name}」仍被用途使用`,
          Array.from(new Set(usages))
        )
      }
      document.models = document.models.filter((item) => item.connectionId !== connection.id)
      document.connections = document.connections.filter((item) => item.id !== connection.id)
      return { providerId: connection.providerId, action: 'clear' }
    }
    if (command.type === 'add-model') {
      const connection = this.connection(document, command.connectionId)
      const id = command.modelId.trim()
      const name = command.name.trim() || id
      if (!id) throw new ModelManagementError('VALIDATION_FAILED', '模型 ID 不能为空')
      if (inferLlmModelKind({ id, name }) !== 'chat') {
        throw new ModelManagementError('VALIDATION_FAILED', '嵌入模型不能加入生成模型目录')
      }
      if (document.models.some((item) => item.connectionId === connection.id && item.modelId === id)) {
        throw new ModelManagementError('VALIDATION_FAILED', '模型 ID 已存在')
      }
      document.models.push({
        id: modelRef(connection.providerId, id),
        connectionId: connection.id,
        modelId: id,
        name,
        kind: 'chat',
        builtin: false,
        baseline: defaultMetadata(connection, id, this.dependencies.now().toISOString(), {
          reportedLimit: command.verifiedOutputTokens
        })
      })
      return undefined
    }
    if (command.type === 'remove-model') {
      const model = this.model(document, command.modelRef)
      if (model.builtin) throw new ModelManagementError('VALIDATION_FAILED', '内置模型不能删除')
      const usages = workloadUsages(document, model.id)
      if (usages.length > 0) {
        throw new ModelManagementError(
          'MODEL_IN_USE',
          `模型「${model.name}」仍被用途使用`,
          usages
        )
      }
      document.models = document.models.filter((item) => item.id !== model.id)
      return undefined
    }
    const model = this.model(document, command.modelRef)
    if (command.type === 'set-model-override') {
      model.manualOverrides = mergeOverrides(model.manualOverrides, command.patch)
    } else {
      delete model.manualOverrides
    }
    return undefined
  }

  private affectedWorkloads(
    document: ModelManagementDocument,
    command: ModelManagementCommand
  ): ModelWorkloadId[] {
    if (command.type === 'set-default-model') {
      return document.assignments
        .filter((item) => item.workloadId === 'app-default' || item.model.mode === 'inherit-default')
        .map((item) => item.workloadId)
    }
    if (command.type === 'set-workload-assignment') return [command.workloadId]
    if (command.type === 'save-connection') {
      const connection = document.connections.find((item) => item.providerId === command.connection.providerId)
      if (!connection) return []
      return document.models
        .filter((item) => item.connectionId === connection.id)
        .flatMap((item) => workloadUsages(document, item.id))
    }
    if (command.type === 'set-model-override' || command.type === 'reset-model-override') {
      return workloadUsages(document, command.modelRef)
    }
    return []
  }

  private validateConnectionInput(input: SaveModelConnectionInput): void {
    const providerId = input.providerId.trim()
    if (!providerId || !input.baseUrl.trim()) {
      throw new ModelManagementError('VALIDATION_FAILED', '提供商 ID 和 Base URL 不能为空')
    }
    try {
      const url = new URL(input.baseUrl.trim())
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('unsupported protocol')
      if (url.username || url.password) {
        throw new ModelManagementError('VALIDATION_FAILED', 'Base URL 不能包含用户名或密码')
      }
    } catch (error) {
      if (error instanceof ModelManagementError) throw error
      throw new ModelManagementError('VALIDATION_FAILED', 'Base URL 必须是有效的 HTTP(S) URL')
    }
    const builtIn = BUILT_IN_LLM_PROVIDER_BY_ID.get(providerId)
    if (builtIn && input.source !== 'builtin') {
      throw new ModelManagementError('VALIDATION_FAILED', '内置提供商来源无效')
    }
    if (!builtIn && (isReservedLlmProviderId(providerId) || !isValidCustomLlmProviderId(providerId))) {
      throw new ModelManagementError('VALIDATION_FAILED', '自定义提供商 ID 格式无效')
    }
    if (!builtIn && (!input.name.trim() || input.source !== 'custom')) {
      throw new ModelManagementError('VALIDATION_FAILED', '自定义提供商名称不能为空')
    }
    if (input.apiKeyAction === 'replace' && !input.apiKey?.trim()) {
      throw new ModelManagementError('VALIDATION_FAILED', '请填写 API Key')
    }
  }

  private applyCredentialMutation(input: {
    providerId: string
    action: 'keep' | 'replace' | 'clear'
    value?: string
  }): void {
    if (input.action === 'replace') this.dependencies.credentials.write(input.providerId, input.value ?? '')
    if (input.action === 'clear') this.dependencies.credentials.remove(input.providerId)
  }

  private model(document: ModelManagementDocument, id: string): ManagedModel {
    const model = document.models.find((item) => item.id === id)
    if (!model) throw new ModelManagementError('VALIDATION_FAILED', `模型不存在：${id}`)
    return model
  }

  private connection(document: ModelManagementDocument, id: string): ManagedModelConnection {
    const connection = document.connections.find((item) => item.id === id)
    if (!connection) throw new ModelManagementError('VALIDATION_FAILED', `模型提供商不存在：${id}`)
    return connection
  }

  private providerRequestConfig(connection: ManagedModelConnection): ResolvedLlmRequestConfig {
    if (!connection.enabled) throw new Error(`模型提供商「${connection.name}」已停用`)
    const apiKey = this.dependencies.credentials.read(connection.providerId)
    if (!connection.local && !apiKey) {
      throw new Error(`请先为「${connection.name}」填写 API Key`)
    }
    return {
      providerId: connection.providerId,
      providerName: connection.name,
      protocol: connection.protocol,
      apiKey,
      baseUrl: connection.baseUrl,
      local: connection.local,
      ...llmRequestEndpoints(connection.protocol, connection.baseUrl)
    }
  }

  private issueCredentialLease(connection: ManagedModelConnection): CredentialLease {
    let revoked = false
    const expiresAt = Date.now() + LEASE_TTL_MS
    return {
      leaseId: randomUUID(),
      credentialRef: connection.credentialRef,
      expiresAt,
      resolve: () => {
        if (revoked) throw new Error('模型凭据租约已撤销')
        if (Date.now() >= expiresAt) throw new Error('模型凭据租约已过期')
        const value = this.dependencies.credentials.read(connection.providerId)
        if (value) return value
        if (connection.local) return 'local-runtime'
        throw new Error(`模型连接 ${connection.providerId} 没有可用凭据`)
      },
      revoke: () => { revoked = true }
    }
  }
}

function userDataPath(): string {
  return readTestUserDataPath() ?? app.getPath('userData')
}

function writePrivateJson(target: string, value: unknown): void {
  const temporary = `${target}.tmp-${process.pid}`
  fs.mkdirSync(path.dirname(target), { recursive: true })
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temporary, target)
    if (process.platform !== 'win32') fs.chmodSync(target, 0o600)
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }) } catch { /* preserve original error */ }
    throw error
  }
}

const productionStore: ModelConfigurationStore = {
  read() {
    try {
      return JSON.parse(fs.readFileSync(path.join(userDataPath(), CONFIG_FILE), 'utf8')) as unknown
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error(`读取模型配置失败：${(error as Error).message}`)
    }
  },
  write(document) {
    try {
      writePrivateJson(path.join(userDataPath(), CONFIG_FILE), document)
    } catch (error) {
      throw new Error(`保存模型配置失败：${(error as Error).message}`)
    }
  },
  backupLegacySettings(settings) {
    const root = userDataPath()
    const settingsBackup = path.join(root, SETTINGS_BACKUP_FILE)
    if (!fs.existsSync(settingsBackup)) {
      writePrivateJson(settingsBackup, buildLegacyLlmSettingsBackup(settings))
    }
  }
}

const productionCredentials: CredentialVaultPort = {
  has: hasLlmApiKey,
  read: getLlmApiKey,
  write(providerId, value) { saveLlmApiKeys({ [providerId]: value }) },
  remove: deleteLlmApiKey
}

const productionTransport: ProviderTransportPort = {
  async discover(config, signal) {
    const models = await listResolvedLlmProviderModels(config, signal)
    return models.map((model) => ({
      id: model.id,
      name: model.name,
      kind: inferLlmModelKind(model),
      ...(model.verifiedOutputTokens !== undefined ? { verifiedOutputTokens: model.verifiedOutputTokens } : {})
    }))
  },
  test(config, signal) {
    return testResolvedLlmModelConnection({ ...config, signal })
  }
}

export const modelManagement = new ModelManagementModule({
  store: productionStore,
  credentials: productionCredentials,
  providerTransport: productionTransport,
  readLegacySettings: getSettings,
  now: () => new Date(),
  nextRevision: randomUUID
})
