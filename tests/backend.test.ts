import assert from 'node:assert/strict'
import test from 'node:test'

import { applyManualEdit, clearDraftAfterSend, restoreDraftSession } from '../src/domain/draft-session'
import { PROTOCOL_VERSION, type BackendResponse } from '../src/protocol/messages'
import { isBackendResponse } from '../src/protocol/validation'

type FrontendHandler = (payload: unknown, userId: string, frontendSessionId?: string) => void

const responses: Array<{ payload: BackendResponse; userId?: string }> = []
const warnings: string[] = []
const errors: string[] = []
const stored = new Map<string, unknown>()
const appended: Array<{ chatId: string; content: string; triggerGeneration: boolean }> = []
const generationRequests: Array<{
  connection_id?: string
  parameters?: Record<string, unknown>
  messages?: Array<{ content: string }>
}> = []
const decisionRequests: unknown[] = []
let decisionsEnabled = false
let decisionProbability = 0
let aboutDecision: ((id: string) => number) | null = null
let referenceDecisionProbability = 1
let hintBoundaryDecision: ((id: string) => number) | null = null
let hintSemanticDecision: ((id: string) => number) | null = null
let hintCommandDecision: ((id: string) => number) | null = null
let hintSpanDecision: ((id: string) => number) | null = null
let hintPluralDecision = 0
let hintConfirmDecision = 1
let frontendHandler: FrontendHandler | null = null
let activeChatId: string | null = 'chat-default'
let appendShouldFail = false
let appendAcknowledgementGate: Promise<void> | null = null
let generationReturnsRawTranscript = false
let generationNormalizedText: string | null = null
let generationEditsOverride: unknown[] | null = null
let generationCommandDecisions: unknown[] = []
let editPlanResponse: unknown = null
let editInterpretationHangs = false
let editInterpretationSignal: AbortSignal | undefined
let grammarRepairResponse: unknown = null
let grammarRepairHangs = false
let normalizationHangs = false
let normalizationSignal: AbortSignal | undefined
let grammarRepairIgnoresAbort = false
let grammarRepairSignal: AbortSignal | undefined
let chatMessages: Array<{
  id?: string
  role: 'system' | 'user' | 'assistant'
  content: unknown
  metadata?: Record<string, unknown>
}> = []

const spindleMock = {
  onFrontendMessage(handler: FrontendHandler) {
    frontendHandler = handler
    return () => undefined
  },
  sendToFrontend(payload: BackendResponse, userId?: string) {
    responses.push({ payload, userId })
  },
  version: {
    getBackend: () => Promise.resolve('1.2.5'),
    getFrontend: () => Promise.resolve('1.2.5'),
  },
  permissions: {
    getGranted: () =>
      Promise.resolve([
        'media',
        'chats',
        'chat_mutation',
        'generation',
        'characters',
        ...(decisionsEnabled ? ['decisions'] : []),
      ]),
    has: (permission: string) =>
      ['media', 'chats', 'chat_mutation', 'generation', 'characters'].includes(permission) ||
      (permission === 'decisions' && decisionsEnabled),
  },
  decisions: {
    listConnections: () =>
      Promise.resolve(
        decisionsEnabled
          ? [
              {
                id: 'jev-default',
                name: 'Decision model',
                provider: 'test',
                api_url: 'http://localhost',
                model: 'jev-test',
                is_default: true,
                has_api_key: true,
                default_parameters: {},
                metadata: {},
                created_at: 0,
                updated_at: 0,
              },
            ]
          : [],
      ),
    evaluate: (request: unknown) => {
      decisionRequests.push(request)
      const questions = (request as { questions?: Record<string, unknown> }).questions ?? {}
      const answers = Object.fromEntries(
        Object.keys(questions).map((key) => [
          key,
          {
            type: 'noul',
            noul:
              key === 'introducedGrammarError' ? decisionProbability : key.startsWith('about_') && aboutDecision ? aboutDecision(key) : key === 'plural_span' ? hintPluralDecision : key === 'confirm_span' ? hintConfirmDecision : key.startsWith('reference_') && hintBoundaryDecision ? hintBoundaryDecision(key) : key.startsWith('semantic_') && hintSemanticDecision ? hintSemanticDecision(key) : key.startsWith('command_') && hintCommandDecision ? hintCommandDecision(key) : key.startsWith('span_') && hintSpanDecision ? hintSpanDecision(key) : referenceDecisionProbability,
          },
        ]),
      )
      return Promise.resolve({
        model: 'jev-test',
        answers,
      })
    },
  },
  userStorage: {
    getJson: <T>(path: string, options?: { fallback?: T; userId?: string }) =>
      Promise.resolve((stored.get(`${options?.userId}:${path}`) ?? options?.fallback) as T),
    setJson: (path: string, value: unknown, options?: { userId?: string }) => {
      stored.set(`${options?.userId}:${path}`, structuredClone(value))
      return Promise.resolve()
    },
    delete: (path: string, userId?: string) => {
      stored.delete(`${userId}:${path}`)
      return Promise.resolve()
    },
    read: (path: string, userId?: string) => {
      const value = stored.get(`${userId}:${path}`)
      if (value === undefined) return Promise.reject(new Error('not found'))
      return Promise.resolve(String(value))
    },
    write: (path: string, data: string, userId?: string) => {
      stored.set(`${userId}:${path}`, data)
      return Promise.resolve()
    },
  },
  chats: {
    get: (chatId: string) =>
      Promise.resolve({
        id: chatId,
        character_id: 'character-1',
        name: 'Test',
        metadata: {},
        created_at: 0,
        updated_at: 0,
      }),
    getActive: () =>
      Promise.resolve(
        activeChatId
          ? {
              id: activeChatId,
              character_id: 'character-1',
              name: 'Test',
              metadata: {},
              created_at: 0,
              updated_at: 0,
            }
          : null,
      ),
  },
  characters: {
    get: () => Promise.resolve({ id: 'character-1', name: 'Aiko' }),
  },
  chat: {
    getMessages: () => Promise.resolve(chatMessages),
    appendMessage: async (
      chatId: string,
      message: { content: string },
      options?: { triggerGeneration?: boolean },
    ) => {
      if (appendShouldFail) throw new Error('provider failure')
      appended.push({
        chatId,
        content: message.content,
        triggerGeneration: options?.triggerGeneration === true,
      })
      if (appendAcknowledgementGate) await appendAcknowledgementGate
      return { id: `message-${appended.length}`, generationId: 'generation-1' }
    },
  },
  generate: {
    quiet: (request: {
      connection_id?: string
      parameters?: Record<string, unknown>
      messages?: Array<{ content: string }>
      signal?: AbortSignal
    }) => {
      generationRequests.push(request)
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as {
        candidate?: string
        rawTranscript?: string
        task?: string
      }
      if (input.task === 'Interpret this edit instruction against the numbered draft.' && editInterpretationHangs) {
        editInterpretationSignal = request.signal
        return new Promise(() => undefined)
      }
      if (input.task === 'Interpret this edit instruction against the numbered draft.')
        return Promise.resolve({ content: JSON.stringify(editPlanResponse) })
      if (input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.') {
        if (!grammarRepairHangs)
          return Promise.resolve({ content: JSON.stringify(grammarRepairResponse) })
        grammarRepairSignal = request.signal
        if (grammarRepairIgnoresAbort) return new Promise(() => undefined)
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener(
            'abort',
            () => {
              const error = new Error('aborted')
              error.name = 'AbortError'
              reject(error)
            },
            { once: true },
          )
        })
      }
      if (normalizationHangs && input.rawTranscript !== undefined) {
        normalizationSignal = request.signal
        return new Promise(() => undefined)
      }
      if (generationEditsOverride)
        return Promise.resolve({
          content: JSON.stringify({ edits: generationEditsOverride, commandDecisions: [] }),
        })
      const candidate = input.candidate ?? ''
      const target = generationReturnsRawTranscript
        ? (input.rawTranscript ?? '')
        : (generationNormalizedText ?? candidate)
      let start = 0
      while (
        start < candidate.length &&
        start < target.length &&
        candidate[start] === target[start]
      )
        start += 1
      let end = 0
      while (
        end < candidate.length - start &&
        end < target.length - start &&
        candidate[candidate.length - 1 - end] === target[target.length - 1 - end]
      )
        end += 1
      const editAt = (from: number) => ({
        find: candidate.slice(from, candidate.length - end),
        replace: target.slice(from, target.length - end),
      })
      let edit = editAt(start)
      if (!edit.find && start > 0) edit = editAt(start - 1)
      return Promise.resolve({
        content: JSON.stringify({
          edits: candidate === target ? [] : [edit],
          commandDecisions: generationCommandDecisions,
        }),
      })
    },
  },
  connections: {
    list: () => Promise.resolve([normalizationConnection]),
    get: (connectionId: string) =>
      Promise.resolve(connectionId === normalizationConnection.id ? normalizationConnection : null),
  },
  log: {
    info: () => undefined,
    warn: (message: string) => warnings.push(message),
    error: (message: string) => errors.push(message),
  },
}

Object.assign(globalThis, { spindle: spindleMock })
await import('../src/backend')

test.beforeEach(() => {
  responses.length = 0
  warnings.length = 0
  errors.length = 0
  appended.length = 0
  generationRequests.length = 0
  decisionRequests.length = 0
  decisionsEnabled = false
  aboutDecision = null
  decisionProbability = 0
  hintSpanDecision = null
  hintPluralDecision = 0
  hintConfirmDecision = 1
  referenceDecisionProbability = 1
  hintBoundaryDecision = null
  hintSemanticDecision = null
  hintCommandDecision = null
  activeChatId = 'chat-default'
  appendShouldFail = false
  appendAcknowledgementGate = null
  generationReturnsRawTranscript = false
  generationNormalizedText = null
  generationEditsOverride = null
  generationCommandDecisions = []
  editPlanResponse = null
  editInterpretationHangs = false
  editInterpretationSignal = undefined
  grammarRepairResponse = null
  grammarRepairHangs = false
  normalizationHangs = false
  normalizationSignal = undefined
  grammarRepairIgnoresAbort = false
  grammarRepairSignal = undefined
  chatMessages = []
})

const normalizationConnection = {
  id: 'normalization-connection',
  name: 'Fast Text Model',
  provider: 'openai-compatible',
  api_url: 'https://example.invalid',
  model: 'configured-model',
  preset_id: null,
  is_default: false,
  has_api_key: true,
  metadata: {},
  reasoning_bindings: null,
  created_at: 0,
  updated_at: 0,
}

test('loads and persists a chat-owned draft', async () => {
  const userId = 'draft-user'
  const chatId = 'draft-chat'
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.load.request',
      requestId: 'load-1',
      chatId,
    },
    userId,
  )
  const load = responses.at(-1)?.payload
  assert.equal(load?.type, 'draft.snapshot.response')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'mutate-1',
      operationId: 'operation-1',
      chatId,
      expectedVersion: 0,
      editGroupId: 'group-1',
      cleanText: 'First\n\nSecond',
    },
    userId,
  )
  const mutation = responses.at(-1)?.payload
  assert.equal(mutation?.type, 'draft.snapshot.response')
  if (mutation?.type === 'draft.snapshot.response') {
    assert.equal(mutation.snapshot.draftVersion, 1)
    assert.equal(mutation.snapshot.paragraphs.length, 2)
  }
  assert.equal(
    [...stored.keys()].some((key) => key.startsWith(`${userId}:draft-`)),
    true,
  )
})

test('an explicit load refreshes a draft changed through shared storage on another device', async () => {
  const userId = 'cross-device-load-user'
  const chatId = 'cross-device-load-chat'
  await seedDraft(userId, chatId, 'Desktop draft')

  const storageKey = `${userId}:draft-${encodeURIComponent(chatId)}.json`
  const persisted = restoreDraftSession(stored.get(storageKey), chatId)
  assert.ok(persisted)
  const externalMutation = applyManualEdit(persisted, 'Mobile draft', {
    expectedVersion: persisted.draftVersion,
    editGroupId: 'mobile-edit-group',
  })
  assert.equal(externalMutation.applied, true)
  stored.set(storageKey, structuredClone(externalMutation.session))

  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.load.request',
      requestId: 'cross-device-refresh',
      chatId,
    },
    userId,
  )

  const refreshed = responses.at(-1)?.payload
  assert.equal(refreshed?.type, 'draft.snapshot.response')
  if (refreshed?.type === 'draft.snapshot.response') {
    assert.equal(refreshed.snapshot.cleanText, 'Mobile draft')
    assert.equal(refreshed.snapshot.draftVersion, 2)
  }
})

test('refreshes a cached draft cleared by sending in another instance', async () => {
  const userId = 'cross-device-sent-user'
  const chatId = 'cross-device-sent-chat'
  await seedDraft(userId, chatId, 'Already submitted')
  const storageKey = `${userId}:draft-${encodeURIComponent(chatId)}.json`
  const original = restoreDraftSession(stored.get(storageKey), chatId)
  assert.ok(original)
  stored.set(storageKey, structuredClone(clearDraftAfterSend(original)))
  activeChatId = chatId
  responses.length = 0
  await dispatch(sendRequest(chatId, 'stale-device-send'), userId)
  assert.equal(appended.length, 0)
  assert.equal(responses.at(-1)?.payload.type, 'app.error')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'draft.load.request', requestId: 'cross-device-sent-refresh', chatId }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'draft.snapshot.response')
  if (response?.type === 'draft.snapshot.response') {
    assert.equal(response.snapshot.cleanText, '')
    assert.equal(response.snapshot.draftVersion, original.draftVersion + 1)
    assert.equal(response.snapshot.dirty, false)
  }
})

test('undoes and redoes a draft mutation through the backend protocol', async () => {
  const userId = 'redo-user'
  const chatId = 'redo-chat'
  await seedDraft(userId, chatId, 'Restorable text')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.undo.request',
      requestId: 'undo-for-redo',
      operationId: 'undo-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const undone = responses.at(-1)?.payload
  assert.equal(undone?.type, 'draft.snapshot.response')
  if (undone?.type === 'draft.snapshot.response') {
    assert.equal(undone.snapshot.cleanText, '')
    assert.equal(undone.snapshot.canRedo, true)
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.redo.request',
      requestId: 'redo-1',
      operationId: 'redo-operation',
      chatId,
      expectedVersion: 2,
    },
    userId,
  )
  const redone = responses.at(-1)?.payload
  assert.equal(redone?.type, 'draft.snapshot.response')
  if (redone?.type === 'draft.snapshot.response') {
    assert.equal(redone.snapshot.cleanText, 'Restorable text')
    assert.equal(redone.snapshot.canRedo, false)
    assert.equal(redone.snapshot.canUndo, true)
  }
})

test('saves normalization timeout settings and defaults legacy settings to 120 seconds', async () => {
  const userId = 'normalization-timeout-settings-user'
  const settings = { contextMessageCount: 5, contextualNormalizationEnabled: true, grammarRepairMode: 'off' as const, normalizationConnectionId: null, normalizationModelOverride: '' }
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'timeout-default', settings }, userId)
  let response = responses.at(-1)?.payload
  assert.equal(response?.type, 'phase4.state.response')
  if (response?.type === 'phase4.state.response') assert.equal(response.settings.normalizationModelTimeoutSeconds, 120)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'timeout-custom', settings: { ...settings, normalizationModelTimeoutSeconds: 75 } }, userId)
  response = responses.at(-1)?.payload
  assert.equal(response?.type, 'phase4.state.response')
  if (response?.type === 'phase4.state.response') assert.equal(response.settings.normalizationModelTimeoutSeconds, 75)
  assert.equal((stored.get(`${userId}:phase4-settings.json`) as { normalizationModelTimeoutSeconds?: number }).normalizationModelTimeoutSeconds, 75)
})

test('aborts a stalled normalization provider at the configured timeout and returns a proposal', async () => {
  const userId = 'normalization-timeout-runtime-user'
  const chatId = 'normalization-timeout-runtime-chat'
  activeChatId = chatId
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'timeout-runtime-settings', settings: { contextMessageCount: 0, contextualNormalizationEnabled: true, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '', normalizationModelTimeoutSeconds: 5 } }, userId)
  await seedDraft(userId, chatId, '')
  normalizationHangs = true
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'timeout-runtime-segment', 1, 'Hello there.'), userId)
  for (let attempt = 0; attempt < 60 && !responses.length; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 100))
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'Hello there.')
  assert.equal(normalizationSignal?.aborted, true)
})

test('cancelling normalization aborts an unresponsive provider without proposing or changing the draft', async () => {
  const userId = 'cancel-normalization-user'
  const chatId = 'cancel-normalization-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Keep this draft.')
  normalizationHangs = true
  responses.length = 0
  const request = recordingAppendRequest(chatId, 'cancel-normalization-segment', 1, 'Hello there.')
  await dispatch(request, userId)
  assert.ok(normalizationSignal)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'app.operation.cancel', requestId: 'cancel-normalization', targetRequestId: request.requestId }, userId)
  assert.equal(normalizationSignal.aborted, true)
  assert.equal(responses.some(({ payload }) => payload.type === 'transcript.normalization.response'), false)
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'draft.load.request', requestId: 'cancel-normalization-load', chatId }, userId)
  const loaded = responses.at(-1)?.payload
  assert.equal(loaded?.type, 'draft.snapshot.response')
  if (loaded?.type === 'draft.snapshot.response') assert.equal(loaded.snapshot.cleanText, 'Keep this draft.')
})

test('times out an unresponsive edit provider and releases the draft lock', async () => {
  const userId = 'edit-provider-timeout-user'
  const chatId = 'edit-provider-timeout-chat'
  activeChatId = chatId
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'edit-timeout-settings', settings: { contextMessageCount: 0, contextualNormalizationEnabled: true, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '', normalizationModelTimeoutSeconds: 5 } }, userId)
  await seedDraft(userId, chatId, 'Keep this draft.')
  editInterpretationHangs = true
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'edit-timeout-interpret', operationId: 'edit-timeout-op', chatId, expectedVersion: 1, instructionTranscript: 'Please reshape this prose somehow.' }, userId)
  for (let attempt = 0; attempt < 80 && !responses.length; attempt++) await new Promise((resolve) => setTimeout(resolve, 100))
  const error = responses.at(-1)?.payload
  assert.equal(error?.type, 'app.error')
  if (error?.type === 'app.error') assert.match(error.message, /timed out/u)
  assert.equal(editInterpretationSignal?.aborted, true)
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'draft.load.request', requestId: 'edit-timeout-load', chatId }, userId)
  const loaded = responses.at(-1)?.payload
  assert.equal(loaded?.type, 'draft.snapshot.response')
  if (loaded?.type === 'draft.snapshot.response') assert.equal(loaded.snapshot.cleanText, 'Keep this draft.')
})

test('cancelling an unresponsive edit provider releases the draft lock', async () => {
  const userId = 'cancel-edit-provider-user'
  const chatId = 'cancel-edit-provider-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Keep this draft.')
  editInterpretationHangs = true
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'cancel-edit-provider-request', operationId: 'cancel-edit-provider-op', chatId, expectedVersion: 1, instructionTranscript: 'Please reshape this prose somehow.' }, userId)
  assert.ok(editInterpretationSignal)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'app.operation.cancel', requestId: 'cancel-edit-provider-cancel', targetRequestId: 'cancel-edit-provider-request' }, userId)
  assert.equal(editInterpretationSignal.aborted, true)
  assert.equal(responses.some(({ payload }) => payload.type === 'edit.proposal.response'), false)
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'draft.load.request', requestId: 'cancel-edit-provider-load', chatId }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'draft.snapshot.response')
  if (response?.type === 'draft.snapshot.response') assert.equal(response.snapshot.cleanText, 'Keep this draft.')
})

test('lists safe normalization connections and dispatches with selected connection and model', async () => {
  const userId = 'connection-user'
  const chatId = 'connection-chat'
  activeChatId = chatId

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'settings-connection',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'off',
        normalizationConnectionId: normalizationConnection.id,
        normalizationModelOverride: 'custom-text-model',
      },
    },
    userId,
  )
  const settingsResponse = responses.at(-1)?.payload
  assert.equal(settingsResponse?.type, 'phase4.state.response')
  if (settingsResponse?.type === 'phase4.state.response') {
    assert.deepEqual(settingsResponse.connections, [
      {
        id: normalizationConnection.id,
        name: normalizationConnection.name,
        provider: normalizationConnection.provider,
        model: normalizationConnection.model,
        isDefault: false,
      },
    ])
  }

  await seedDraft(userId, chatId, 'Existing draft')
  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(chatId, 'selected-connection-segment', 1, 'Plain speach text'),
    userId,
  )

  assert.equal(generationRequests.length, 1)
  assert.equal(generationRequests[0]?.connection_id, normalizationConnection.id)
  assert.equal(generationRequests[0]?.parameters?.model, 'custom-text-model')
})

test('reports whether a decision model connection is available for the when-needed check', async () => {
  const userId = 'decisions-availability-user'
  const settingsRequest = (requestId: string) => ({
    protocolVersion: PROTOCOL_VERSION,
    type: 'phase4.settings.update.request' as const,
    requestId,
    settings: {
      contextMessageCount: 5,
      contextualNormalizationEnabled: true,
      grammarRepairMode: 'when_needed' as const,
      normalizationConnectionId: null,
      normalizationModelOverride: '',
    },
  })

  decisionsEnabled = false
  await dispatch(settingsRequest('decisions-availability-missing'), userId)
  const missing = responses.at(-1)?.payload
  assert.equal(missing?.type, 'phase4.state.response')
  if (missing?.type === 'phase4.state.response') assert.equal(missing.decisionModelAvailable, false)

  decisionsEnabled = true
  await dispatch(settingsRequest('decisions-availability-present'), userId)
  const present = responses.at(-1)?.payload
  assert.equal(present?.type, 'phase4.state.response')
  if (present?.type === 'phase4.state.response') {
    assert.equal(present.decisionModelAvailable, true)
    assert.deepEqual(present.decisionConnections, [
      {
        id: 'jev-default',
        name: 'Decision model',
        provider: 'test',
        model: 'jev-test',
        isDefault: true,
      },
    ])
  }
  decisionsEnabled = false
})

test('shows only global and active-chat glossary entries, but shows all entries on home', async () => {
  const userId = 'scoped-glossary-user'
  const add = async (
    requestId: string,
    canonical: string,
    scope: 'local' | 'global',
    chatId?: string,
  ) =>
    dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'glossary.upsert.request',
        requestId,
        canonical,
        variants: [],
        hint: '',
        scope,
        ...(chatId ? { chatId } : {}),
      },
      userId,
    )

  await add('scope-global', 'Everywhere', 'global')
  await add('scope-chat-a', 'Only A', 'local', 'chat-a')
  await add('scope-chat-b', 'Only B', 'local', 'chat-b')

  const load = async (requestId: string, chatId?: string) => {
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'phase4.load.request',
        requestId,
        ...(chatId ? { chatId } : {}),
      },
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'phase4.state.response')
    return response?.type === 'phase4.state.response'
      ? response.glossary.map((entry) => entry.canonical)
      : []
  }

  assert.deepEqual(await load('scope-load-a', 'chat-a'), ['Everywhere', 'Only A'])
  assert.deepEqual(await load('scope-load-b', 'chat-b'), ['Everywhere', 'Only B'])
  assert.deepEqual(await load('scope-load-home'), ['Everywhere', 'Only A', 'Only B'])
})

test('uses local command context with compact conversational spelling references', async () => {
  decisionsEnabled = true
  const userId = 'split-context-user'
  const chatId = 'split-context-chat'
  activeChatId = chatId
  chatMessages = [
    { role: 'assistant', content: 'Captain Caelora Venn leads the Northern Survey.' },
    { role: 'user', content: 'Tell me more about her work.' },
    { role: 'assistant', content: 'She is mapping the coast near Port Meridian.' },
    { role: 'user', content: 'Continue that account.' },
  ]
  await seedDraft(userId, chatId, 'This draft content must not enter the normalization prompt.')

  await dispatch(
    recordingAppendRequest(chatId, 'split-context-segment', 1, 'She reached the harbor speach'),
    userId,
  )

  const request = generationRequests.at(-1)
  const prompt = JSON.parse(request?.messages?.at(-1)?.content ?? '{}') as Record<string, unknown>
  assert.equal('recentReferenceContext' in prompt, false)
  assert.equal(JSON.stringify(prompt).includes('Continue that account'), false)
  assert.ok(Array.isArray(prompt.conversationReferences))
  assert.ok(prompt.conversationReferences.includes('Caelora'))
  assert.ok(prompt.conversationReferences.includes('Northern Survey'))
  assert.equal('currentDraftTail' in prompt, false)
  assert.equal(JSON.stringify(prompt).includes('This draft content must not enter'), false)
})

test('uses an unambiguous recent-chat proper name when the model leaves the STT spelling unchanged', async () => {
  decisionsEnabled = true
  const userId = 'recent-name-user'
  const chatId = 'recent-name-chat'
  activeChatId = chatId
  chatMessages = [
    {
      role: 'assistant',
      content:
        'Yaniko opened her mouth. Kansai raised both hands, then Kansai offered to help with the dishes.',
    },
  ]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'recent-name-segment',
      0,
      'And Kensai looks at me for half a second before getting up to pick up the dishes.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(
      response.proposal.candidateText,
      'And Kansai looks at me for half a second before getting up to pick up the dishes.',
    )
    assert.ok(response.proposal.reasons.includes('recent conversation spelling: Kensai → Kansai'))
  }
})

test('does not restore a capitalized spelling of a word the approved draft uses lowercase', async () => {
  decisionsEnabled = true
  const userId = 'draft-lowercase-evidence-user'
  const chatId = 'draft-lowercase-evidence-chat'
  activeChatId = chatId
  chatMessages = [
    { role: 'assistant', content: 'Come Lie beside me for a while.' },
  ]
  await seedDraft(
    userId,
    chatId,
    'I lean closer and whisper, “Lie down, my dear.” Later, as I lie beside her, she sleeps.',
  )

  await dispatch(
    recordingAppendRequest(chatId, 'draft-lowercase-evidence-segment', 1, "Let's lie down together."),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, "Let's lie down together.")
    assert.equal(
      response.proposal.reasons.some((reason) => /lie/iu.test(reason)),
      false,
    )
  }
})

test('still restores a capitalized spelling when only the chat uses it capitalized', async () => {
  decisionsEnabled = true
  const userId = 'draft-casing-restoration-user'
  const chatId = 'draft-casing-restoration-chat'
  activeChatId = chatId
  chatMessages = [
    { role: 'assistant', content: 'Come Lie beside me for a while. Lie here, please.' },
  ]
  await seedDraft(userId, chatId, 'I wait by the window.')

  await dispatch(
    recordingAppendRequest(chatId, 'draft-casing-restoration-segment', 1, "Let's lie down together."),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, "Let's Lie down together.")
  }
})

test('submits consecutive capitalized chat words as one deduplicated Jev candidate', async () => {
  decisionsEnabled = true
  const userId = 'capitalized-phrase-jev-user'
  const chatId = 'capitalized-phrase-jev-chat'
  activeChatId = chatId
  chatMessages = [{ id: 'phrase-message', role: 'assistant', content: 'The White Hawk arrives. The White Hawk waits.' }]
  await dispatch(recordingAppendRequest(chatId, 'phrase-jev-first', 0, 'Ready.'), userId)
  const references = decisionRequests.flatMap((request) =>
    (request as { state?: { candidates?: Array<{ reference?: string }> } }).state?.candidates?.map((item) => item.reference) ?? [],
  )
  assert.equal(references.filter((reference) => reference === 'The White Hawk').length, 1)
  const count = decisionRequests.length
  await dispatch(recordingAppendRequest(chatId, 'phrase-jev-second', 0, 'Ready again.'), userId)
  assert.equal(decisionRequests.length, count)
})

test('persists strict references in a bounded per-chat rolling cache', async () => {
  decisionsEnabled = true
  const userId = 'rolling-reference-cache-user'
  const chatId = 'rolling-reference-cache-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'rolling-reference-cache-settings',
      settings: {
        contextMessageCount: 1,
        referenceCacheLimit: 2,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'off',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )

  chatMessages = [
    {
      id: 'rolling-message-alpha',
      role: 'assistant',
      content: 'I spoke with Alpha beside the gate. Alpha waited.',
    },
  ]
  await dispatch(recordingAppendRequest(chatId, 'rolling-alpha', 0, 'Ready.'), userId)
  const firstDecision = decisionRequests[0] as {
    state?: { candidates?: Array<{ reference?: string }> }
  }
  const submittedReferences =
    firstDecision.state?.candidates?.map((candidate) => candidate.reference) ?? []
  assert.equal(submittedReferences.filter((reference) => reference === 'Alpha').length, 1)

  chatMessages = [
    { id: 'rolling-message-ordinary', role: 'assistant', content: 'An ordinary sentence.' },
  ]
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'rolling-alpha-recall', 0, 'Alfa arrives.'), userId)
  const recalled = responses.at(-1)?.payload
  assert.equal(recalled?.type, 'transcript.normalization.response')
  if (recalled?.type === 'transcript.normalization.response')
    assert.equal(recalled.proposal.candidateText, 'Alpha arrives.')

  chatMessages = [
    {
      id: 'rolling-message-beta',
      role: 'assistant',
      content: 'Building stands nearby. I spoke with Beta beside it.',
    },
  ]
  await dispatch(recordingAppendRequest(chatId, 'rolling-beta', 0, 'Ready.'), userId)
  chatMessages = [
    { id: 'rolling-message-gamma', role: 'assistant', content: 'I spoke with Gamma beside it.' },
  ]
  await dispatch(recordingAppendRequest(chatId, 'rolling-gamma', 0, 'Ready.'), userId)

  const storedCache = stored.get(`${userId}:reference-cache-${encodeURIComponent(chatId)}.json`) as
    { entries?: string[] } | undefined
  assert.deepEqual(storedCache?.entries, ['Beta', 'Gamma'])
  assert.equal(storedCache?.entries?.includes('Building'), false)

  chatMessages = [
    {
      id: 'rolling-message-lowercase-beta',
      role: 'assistant',
      content: 'The beta release remains unstable.',
    },
  ]
  await dispatch(recordingAppendRequest(chatId, 'rolling-lowercase-beta', 0, 'Ready.'), userId)
  const prunedCache = stored.get(`${userId}:reference-cache-${encodeURIComponent(chatId)}.json`) as
    { entries?: string[]; processedMessageIds?: string[] } | undefined
  assert.deepEqual(prunedCache?.entries, ['Gamma'])
  assert.deepEqual(prunedCache?.processedMessageIds, [
    'rolling-message-alpha',
    'rolling-message-ordinary',
    'rolling-message-beta',
    'rolling-message-gamma',
    'rolling-message-lowercase-beta',
  ])
})

test('uses a reference name when the provider splits its possessive pronunciation', async () => {
  decisionsEnabled = true
  const userId = 'split-possessive-reference-user'
  const chatId = 'split-possessive-reference-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'I spoke with Erbold beside the gate.' }]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'split-possessive-reference-segment',
      0,
      "Her boat's call alerted me to the gravity of the situation.",
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(
      response.proposal.candidateText,
      "Erbold's call alerted me to the gravity of the situation.",
    )
})

test('uses structured card names as casing authority', async () => {
  decisionsEnabled = true
  const userId = 'card-casing-authority-user'
  const chatId = 'card-casing-authority-chat'
  activeChatId = chatId
  chatMessages = []

  await dispatch(
    recordingAppendRequest(chatId, 'card-casing-authority-segment', 0, 'I turn toward aiko.'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'I turn toward Aiko.')
})

test('keeps an ordinary voiced short word instead of the unvoiced name it resembles', async () => {
  decisionsEnabled = true
  const userId = 'voicing-guard-user'
  const chatId = 'voicing-guard-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'I grin at Kat beside the door.' }]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'voicing-guard-segment',
      0,
      'God, your mouth is wonderful. Come closer.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, 'God, your mouth is wonderful. Come closer.')
    assert.equal(
      response.proposal.reasons.some((reason) => /God\s*→\s*Kat/u.test(reason)),
      false,
    )
  }
})

test('uses strong temporary active-draft names as casing authority', async () => {
  const userId = 'draft-casing-authority-user'
  const chatId = 'draft-casing-authority-chat'
  activeChatId = chatId
  chatMessages = []
  await seedDraft(userId, chatId, 'I turned toward Erbold.')
  responses.length = 0

  await dispatch(
    recordingAppendRequest(chatId, 'draft-casing-authority-segment', 1, 'I look at erbold.'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'I look at Erbold.')
})

test('recovers a unique recent-chat name with a sound-compatible ending', async () => {
  decisionsEnabled = true
  const userId = 'recent-name-ending-user'
  const chatId = 'recent-name-ending-chat'
  activeChatId = chatId
  chatMessages = [
    {
      role: 'assistant',
      content: 'Willum notched the reckoning into his tally-stick as he spoke.',
    },
  ]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'recent-name-ending-segment',
      0,
      'As Willam leaves with the lamp, we stay at the table.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(
      response.proposal.candidateText,
      'As Willum leaves with the lamp, we stay at the table.',
    )
    assert.ok(response.proposal.reasons.includes('recent conversation spelling: Willam → Willum'))
  }
})

test('forces glossary words that must never be transcribed back to the canonical spelling', async () => {
  const userId = 'glossary-forbidden-user'
  const chatId = 'glossary-forbidden-chat'
  activeChatId = chatId
  chatMessages = []

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'glossary.upsert.request',
      requestId: 'glossary-forbidden-entry',
      canonical: 'Ellis',
      variants: [],
      forbidden: ['Alice'],
      hint: '',
      scope: 'global',
    },
    userId,
  )
  responses.length = 0

  await dispatch(
    recordingAppendRequest(
      chatId,
      'glossary-forbidden-segment',
      0,
      'Alice went to the market, and Alice came back.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'Ellis went to the market, and Ellis came back.')
})

test('recovers a short possessive character name from recent chat', async () => {
  decisionsEnabled = true
  const userId = 'recent-short-possessive-name-user'
  const chatId = 'recent-short-possessive-name-chat'
  activeChatId = chatId
  chatMessages = [
    {
      role: 'assistant',
      content: 'Kat’s patience finally ran out, and Kat stepped away from the table.',
    },
  ]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'recent-short-possessive-name-segment',
      0,
      "Cat's hands tightened around the cup.",
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type !== 'transcript.normalization.response') return
  assert.equal(response.proposal.candidateText, "Kat's hands tightened around the cup.")
  assert.ok(response.proposal.reasons.includes('recent conversation spelling: Cat → Kat'))
})

test('blocks sending when the active chat does not own the draft', async () => {
  const userId = 'mismatch-user'
  const chatId = 'owner-chat'
  await seedDraft(userId, chatId, 'Private text')
  responses.length = 0
  activeChatId = 'different-chat'

  await dispatch(sendRequest(chatId, 'send-mismatch'), userId)

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'app.error')
  if (response?.type === 'app.error') assert.equal(response.code, 'CHAT_MISMATCH')
  assert.equal(appended.length, 0)
})

test('sends exactly clean text once, triggers generation, and clears only after success', async () => {
  const userId = 'send-user'
  const chatId = 'send-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First\n\nSecond')
  responses.length = 0

  const request = sendRequest(chatId, 'send-once')
  await dispatch(request, userId)
  await dispatch({ ...request, requestId: 'send-duplicate-request' }, userId)

  assert.equal(appended.length, 1)
  const cleared = restoreDraftSession(stored.get(`${userId}:draft-${encodeURIComponent(chatId)}.json`), chatId)
  assert.ok(cleared)
  assert.equal(cleared.cleanText, '')
  assert.equal(cleared.draftVersion, 2)
  assert.deepEqual(appended[0], {
    chatId,
    content: 'First\n\nSecond',
    triggerGeneration: true,
  })
  assert.equal(
    responses.filter((response) => response.payload.type === 'draft.send.response').length,
    2,
  )
})

test('coalesces a duplicate send while the first acknowledgement is delayed', async () => {
  const userId = 'delayed-send-user'
  const chatId = 'delayed-send-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Delayed acknowledgement marker')
  responses.length = 0

  let releaseAcknowledgement: () => void = () => undefined
  appendAcknowledgementGate = new Promise<void>((resolve) => {
    releaseAcknowledgement = resolve
  })
  const request = sendRequest(chatId, 'delayed-send-operation')
  await dispatch(request, userId)
  assert.equal(appended.length, 1)
  assert.equal(responses.length, 0)

  await dispatch({ ...request, requestId: 'delayed-send-retry' }, userId)
  assert.equal(appended.length, 1)
  assert.equal(responses.length, 0)

  releaseAcknowledgement()
  await settleAsyncWork()
  await settleAsyncWork()
  assert.equal(appended.length, 1)
  assert.equal(
    responses.filter((response) => response.payload.type === 'draft.send.response').length,
    2,
  )
})

test('retains the draft when Lumiverse rejects the send', async () => {
  const userId = 'failure-user'
  const chatId = 'failure-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Keep me')
  responses.length = 0
  appendShouldFail = true

  await dispatch(sendRequest(chatId, 'send-failure'), userId)

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'app.error')
  if (response?.type === 'app.error') {
    assert.equal(response.code, 'SEND_FAILED')
    assert.equal(response.snapshot?.cleanText, 'Keep me')
    assert.match(response.diagnosticId ?? '', /^JT-SEND-[0-9a-f-]+$/i)
    assert.equal(response.message.includes(response.diagnosticId ?? 'missing'), true)
  }
  assert.equal(errors.length, 1)
  assert.match(errors[0] ?? '', /Private provider details were redacted/)
  assert.equal(
    errors.some((message) => message.includes('provider failure')),
    false,
  )
  assert.equal(
    errors.some((message) => message.includes('Keep me')),
    false,
  )
})

test('commits recording segments once, in order, and undoes only the latest segment', async () => {
  const userId = 'recording-user'
  const chatId = 'recording-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Typed')
  responses.length = 0

  const first = recordingAppendRequest(chatId, 'segment-one', 1, 'First')
  await normalizeAndConfirmRecording(first, userId)
  await normalizeAndConfirmRecording(
    recordingAppendRequest(chatId, 'segment-two', 2, 'Second'),
    userId,
  )

  const appendedResponse = responses.at(-1)?.payload
  assert.equal(appendedResponse?.type, 'transcript.normalization.response')
  if (appendedResponse?.type === 'transcript.normalization.response' && appendedResponse.snapshot) {
    assert.equal(appendedResponse.snapshot.cleanText, 'Typed First Second')
    assert.deepEqual(
      appendedResponse.snapshot.recordingSegments.map((segment) => segment.id),
      ['segment-one', 'segment-two'],
    )
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.recording.undo.request',
      requestId: 'undo-recording-request',
      operationId: 'undo-recording-operation',
      chatId,
      expectedVersion: 3,
    },
    userId,
  )
  const undoResponse = responses.at(-1)?.payload
  assert.equal(undoResponse?.type, 'draft.snapshot.response')
  if (undoResponse?.type === 'draft.snapshot.response') {
    assert.equal(undoResponse.snapshot.cleanText, 'Typed First')
    assert.equal(undoResponse.snapshot.recordingSegments.length, 1)
    assert.equal(undoResponse.snapshot.canUndoRecording, true)
  }
})

test('appends a reviewed recording onto a concurrently changed same-chat draft', async () => {
  const userId = 'concurrent-recording-user'
  const chatId = 'concurrent-recording-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First device text.')
  responses.length = 0

  await dispatch(
    recordingAppendRequest(chatId, 'concurrent-recording-segment', 1, 'Recorded on mobile.'),
    userId,
  )
  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'concurrent-desktop-mutation',
      operationId: 'concurrent-desktop-operation',
      chatId,
      expectedVersion: 1,
      editGroupId: 'concurrent-desktop-group',
      cleanText: 'First device text. Updated on desktop.',
    },
    userId,
  )

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'concurrent-recording-confirm',
      operationId: proposalResponse.proposal.operationId,
      chatId,
      expectedVersion: proposalResponse.proposal.expectedVersion,
    },
    userId,
  )

  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type !== 'transcript.normalization.response') return
  assert.equal(committed.outcome, 'committed')
  assert.equal(
    committed.snapshot?.cleanText,
    'First device text. Updated on desktop. Recorded on mobile.',
  )
  assert.equal(committed.snapshot?.draftVersion, 3)
  assert.ok(
    committed.snapshot?.recordingSegments
      .at(-1)
      ?.normalization.reasons.includes('appended after concurrent draft change'),
  )
})

test('reviews a recording against the latest same-chat draft when its starting version is stale', async () => {
  const userId = 'stale-start-recording-user'
  const chatId = 'stale-start-recording-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Original draft.')
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'stale-start-newer-draft',
      operationId: 'stale-start-newer-draft-operation',
      chatId,
      expectedVersion: 1,
      editGroupId: 'stale-start-newer-draft-group',
      cleanText: 'Updated from another device.',
    },
    userId,
  )
  responses.length = 0

  await dispatch(
    recordingAppendRequest(chatId, 'stale-start-recording-segment', 1, 'recorded concurrently.'),
    userId,
  )

  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')
  assert.equal(proposalResponse.proposal.expectedVersion, 2)
  assert.equal(proposalResponse.proposal.candidateText, 'Recorded concurrently.')
  assert.ok(proposalResponse.proposal.reasons.includes('normalized against newer same-chat draft'))

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'stale-start-recording-confirm',
      operationId: proposalResponse.proposal.operationId,
      chatId,
      expectedVersion: proposalResponse.proposal.expectedVersion,
    },
    userId,
  )

  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type === 'transcript.normalization.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(
      committed.snapshot?.cleanText,
      'Updated from another device. Recorded concurrently.',
    )
  }
})

test('requires review even when a transcript needs no normalization', async () => {
  const userId = 'unchanged-review-user'
  const chatId = 'unchanged-review-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(chatId, 'unchanged-review-segment', 0, 'Plain unchanged text'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.rawTranscript, 'Plain unchanged text')
    assert.equal(response.proposal.candidateText, 'Plain unchanged text')
    assert.equal(response.snapshot, undefined)
  }
})

test('capitalizes a new message opening but preserves a continued sentence across recordings', async () => {
  const newMessageUser = 'capitalized-opening-user'
  const newMessageChat = 'capitalized-opening-chat'
  activeChatId = newMessageChat

  await dispatch(
    recordingAppendRequest(
      newMessageChat,
      'capitalized-opening-segment',
      0,
      'we drift into sleep, holding each other through the night.',
    ),
    newMessageUser,
  )
  const opening = responses.at(-1)?.payload
  assert.equal(opening?.type, 'transcript.normalization.response')
  if (opening?.type === 'transcript.normalization.response') {
    assert.equal(
      opening.proposal.candidateText,
      'We drift into sleep, holding each other through the night.',
    )
  }

  const continuationUser = 'lowercase-continuation-user'
  const continuationChat = 'lowercase-continuation-chat'
  activeChatId = continuationChat
  await seedDraft(continuationUser, continuationChat, 'We drift into sleep')
  responses.length = 0
  await dispatch(
    recordingAppendRequest(
      continuationChat,
      'lowercase-continuation-segment',
      1,
      'and wake together.',
    ),
    continuationUser,
  )
  const continuation = responses.at(-1)?.payload
  assert.equal(continuation?.type, 'transcript.normalization.response')
  if (continuation?.type === 'transcript.normalization.response') {
    assert.equal(continuation.proposal.candidateText, 'and wake together.')
  }
})

test('allows non-mutating transcript review but blocks confirmation after the active chat changes', async () => {
  const userId = 'recording-mismatch-user'
  const chatId = 'recording-owner-chat'
  await seedDraft(userId, chatId, 'Preserve this')
  responses.length = 0
  activeChatId = 'different-recording-chat'

  await dispatch(recordingAppendRequest(chatId, 'blocked-segment', 1, 'Do not append'), userId)

  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'blocked-confirm-request',
      operationId: proposalResponse.proposal.operationId,
      chatId,
      expectedVersion: proposalResponse.proposal.expectedVersion,
    },
    userId,
  )

  const confirmation = responses.at(-1)?.payload
  assert.equal(confirmation?.type, 'app.error')
  if (confirmation?.type === 'app.error') {
    assert.equal(confirmation.code, 'CHAT_MISMATCH')
    assert.equal(confirmation.snapshot?.cleanText, 'Preserve this')
    assert.equal(confirmation.snapshot?.recordingSegments.length, 0)
  }
})

test('offers review and commits safely after the user manually clears the entire draft', async () => {
  const userId = 'cleared-draft-recording-user'
  const chatId = 'cleared-draft-recording-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Delete all of this before recording.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'clear-draft-request',
      operationId: 'clear-draft-operation',
      chatId,
      expectedVersion: 1,
      editGroupId: 'clear-draft-group',
      cleanText: '',
    },
    userId,
  )
  const cleared = responses.at(-1)?.payload
  assert.equal(cleared?.type, 'draft.snapshot.response')
  if (cleared?.type !== 'draft.snapshot.response') return
  assert.equal(cleared.snapshot.cleanText, '')

  await dispatch(
    recordingAppendRequest(
      chatId,
      'record-after-clear-segment',
      cleared.snapshot.draftVersion,
      'Testing comma testing period',
    ),
    userId,
  )
  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')
  assert.equal(proposalResponse.proposal.candidateText, 'Testing, testing.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'confirm-after-clear-request',
      operationId: proposalResponse.proposal.operationId,
      chatId,
      expectedVersion: proposalResponse.proposal.expectedVersion,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type === 'transcript.normalization.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(committed.snapshot?.cleanText, 'Testing, testing.')
  }
})

test('traces a manual rewrite and preserves it as the baseline for the next recording', async () => {
  const userId = 'manual-rewrite-recording-user'
  const chatId = 'manual-rewrite-recording-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Original baseline.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'manual-rewrite-request',
      operationId: 'manual-rewrite-operation',
      chatId,
      expectedVersion: 1,
      editGroupId: 'manual-rewrite-group',
      cleanText: 'Manually revised baseline.',
    },
    userId,
  )
  const rewritten = responses.at(-1)?.payload
  assert.equal(rewritten?.type, 'draft.snapshot.response')
  if (rewritten?.type !== 'draft.snapshot.response') return
  assert.equal(rewritten.snapshot.cleanText, 'Manually revised baseline.')
  assert.equal(rewritten.snapshot.draftVersion, 2)
  assert.equal(rewritten.snapshot.history.at(-1)?.kind, 'manual-edit')
  assert.equal(rewritten.snapshot.history.at(-1)?.editGroupId, 'manual-rewrite-group')
  assert.equal(rewritten.snapshot.history.at(-1)?.beforeVersion, 1)
  assert.equal(rewritten.snapshot.history.at(-1)?.afterVersion, 2)
  assert.deepEqual(rewritten.snapshot.history.at(-1)?.diff.affectedParagraphOrdinals, [1])

  await dispatch(
    recordingAppendRequest(
      chatId,
      'record-after-manual-rewrite-segment',
      rewritten.snapshot.draftVersion,
      'Follow-up period',
    ),
    userId,
  )
  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')
  assert.equal(proposalResponse.proposal.candidateText, 'Follow-up.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'confirm-after-manual-rewrite-request',
      operationId: proposalResponse.proposal.operationId,
      chatId,
      expectedVersion: proposalResponse.proposal.expectedVersion,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type === 'transcript.normalization.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(committed.snapshot?.cleanText, 'Manually revised baseline. Follow-up.')
    assert.deepEqual(
      committed.snapshot?.history.slice(-2).map((entry) => entry.kind),
      ['manual-edit', 'recording-append'],
    )
    assert.equal(
      committed.snapshot?.recordingSegments.at(-1)?.beforeVersion,
      rewritten.snapshot.draftVersion,
    )
  }
})

test('requires review before committing explicit spelling and learns only after confirmation', async () => {
  const userId = 'spelling-user'
  const chatId = 'spelling-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'spelling-segment',
      0,
      'Write capitalized C-A-E-S-A-R Caesar period',
    ),
    userId,
  )
  const proposalResponse = responses.at(-1)?.payload
  assert.equal(proposalResponse?.type, 'transcript.normalization.response')
  if (proposalResponse?.type !== 'transcript.normalization.response') return
  assert.equal(proposalResponse.outcome, 'review')
  assert.equal(proposalResponse.proposal.candidateText, 'Write Caesar.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.load.request',
      requestId: 'glossary-before',
    },
    userId,
  )
  const before = responses.at(-1)?.payload
  assert.equal(before?.type === 'phase4.state.response' ? before.glossary.length : -1, 0)

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'confirm-spelling',
      operationId: 'spelling-segment',
      chatId,
      expectedVersion: 0,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type === 'transcript.normalization.response') {
    assert.equal(committed.snapshot?.cleanText, 'Write Caesar.')
    assert.equal(
      committed.snapshot?.recordingSegments[0]?.rawTranscript,
      'Write capitalized C-A-E-S-A-R Caesar period',
    )
    assert.equal(committed.glossaryLearned?.[0]?.canonical, 'Caesar')
  }
})

test('uses normal casing for unmodified explicit spelling', async () => {
  const userId = 'default-spelling-casing-user'
  const chatId = 'default-spelling-casing-chat'
  activeChatId = chatId
  responses.length = 0

  await dispatch(
    recordingAppendRequest(chatId, 'default-spelling-casing-segment', 0, 'Use C-O-O-L-E-Y period'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type !== 'transcript.normalization.response') return
  assert.equal(response.outcome, 'review')
  assert.equal(response.proposal.candidateText, 'Use cooley.')
  assert.deepEqual(response.proposal.learningCandidates, [
    { canonical: 'cooley', spokenVariant: 'C-O-O-L-E-Y' },
  ])
  assert.deepEqual(response.proposal.ambiguities, [])
})

test('re-applies deterministic commands when contextual output returns the raw provider text', async () => {
  const userId = 'provider-punctuation-user'
  const chatId = 'provider-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationReturnsRawTranscript = true

  await dispatch(
    recordingAppendRequest(
      chatId,
      'provider-punctuation-segment',
      1,
      'Use the word period here, period.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.rawTranscript, 'Use the word period here, period.')
    assert.equal(response.proposal.candidateText, 'Use period here.')
    assert.equal(response.snapshot, undefined)
  }
})

test('contextually recovers a standout spoken command without prior chat or draft context', async () => {
  const userId = 'contextual-command-user'
  const chatId = 'contextual-command-chat'
  activeChatId = chatId
  generationNormalizedText =
    'That completes the introduction new paragraph Our second concern is cost.'
  generationCommandDecisions = [
    {
      sourceText: 'new pair of graph',
      interpretation: 'command',
      command: 'new paragraph',
    },
  ]

  await dispatch(
    recordingAppendRequest(
      chatId,
      'contextual-command-segment',
      0,
      'That completes the introduction new pair of graph Our second concern is cost period',
    ),
    userId,
  )

  assert.equal(generationRequests.length, 1)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(
      response.proposal.candidateText,
      'That completes the introduction\n\nOur second concern is cost.',
    )
    assert.equal(response.proposal.contextualModelUsed, true)
    assert.ok(response.proposal.reasons.includes('contextual spoken command: new paragraph'))
  }

  const systemPrompt = generationRequests[0]?.messages?.[0]?.content ?? ''
  assert.match(systemPrompt, /natural noun, verb, descriptive/)
  assert.match(systemPrompt, /commandDecisions/)
})

test('recovers a mistranscribed closing speech alias in the normalization proposal', async () => {
  const userId = 'fuzzy-speech-alias-user'
  const chatId = 'fuzzy-speech-alias-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  for (const [index, alias] of ['and speech', 'in speech'].entries()) {
    responses.length = 0

    await dispatch(
      recordingAppendRequest(
        chatId,
        `fuzzy-speech-alias-segment-${index}`,
        1,
        `Begin speech. No. I do not play Wonderful. I play jazz, though. So, I guess you can name your price ${alias}.`,
      ),
      userId,
    )

    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response', alias)
    if (response?.type !== 'transcript.normalization.response') return
    assert.equal(
      response.proposal.candidateText,
      '“No. I do not play Wonderful. I play jazz, though. So, I guess you can name your price.”',
      alias,
    )
    assert.ok(response.proposal.reasons.includes('fuzzy spoken command recovery'), alias)
  }
})

test('rejects contextual command decisions that do not quote the raw transcript', async () => {
  const userId = 'invented-command-user'
  const chatId = 'invented-command-chat'
  activeChatId = chatId
  generationNormalizedText = 'Ordinary prose new paragraph More prose'
  generationCommandDecisions = [
    {
      sourceText: 'words that were never spoken',
      interpretation: 'command',
      command: 'new paragraph',
    },
  ]

  await dispatch(
    recordingAppendRequest(chatId, 'invented-command-segment', 0, 'Ordinary prose period'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, 'Ordinary prose.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('falls back safely when the model misses a standalone phonetic paragraph command', async () => {
  const userId = 'missed-contextual-command-user'
  const chatId = 'missed-contextual-command-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'missed-contextual-command-segment',
      0,
      'That completes the introduction. New pair of graph. Our second concern is cost.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(
      response.proposal.candidateText,
      'That completes the introduction.\n\nOur second concern is cost.',
    )
    assert.ok(response.proposal.reasons.includes('contextual recovery: new paragraph'))
  }
})

test('does not let contextual normalization replace an authoritative literal punctuation word', async () => {
  const userId = 'literal-punctuation-user'
  const chatId = 'literal-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'The. of time is challenging for many.'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'literal-punctuation-segment',
      1,
      'The period of time is challenging for many period',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, 'The period of time is challenging for many.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('does not use glossary hints to interpret as-in wording', async () => {
  const userId = 'hint-no-comma-user'
  const chatId = 'hint-no-comma-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-no-comma-entry', canonical: 'Tudor', variants: [], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  const raw = "I intend to face the Tudor as in Midland's enemy."
  hintBoundaryDecision = () => 0.1
  hintCommandDecision = () => 0.1
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-no-comma-uncertain', 1, raw), userId)
  const uncertain = responses.at(-1)?.payload
  assert.equal(uncertain?.type, 'transcript.normalization.response')
  if (uncertain?.type === 'transcript.normalization.response') assert.equal(uncertain.proposal.candidateText, raw)
  assert.equal(decisionRequests.some((request) => JSON.stringify(request).includes("Midland's enemy")), false)
})

test('resolves the explicit hint cue with or without a comma and preserves ordinary hint prose', async () => {
  const userId = 'explicit-hint-user'
  const chatId = 'explicit-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'explicit-hint-entry', canonical: 'Tudor', variants: [], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintBoundaryDecision = () => 0.1
  hintCommandDecision = () => 0.1
  hintSemanticDecision = () => 0.1
  for (const [index, raw, expected] of [
    [0, "We face Tudor hint Midland's enemies.", 'We face Tudor.'],
    [1, "We face Tudor, hint Midland's enemy.", 'We face Tudor.'],
    [2, "Give me a hint about Midland's enemy.", "Give me a hint about Midland's enemy."],
  ] as const) {
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `explicit-hint-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('resolves the hint cue in replacement instructions', async () => {
  const userId = 'explicit-hint-edit-user'
  const chatId = 'explicit-hint-edit-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'explicit-hint-edit-entry', canonical: 'Tudor', variants: [], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, 'We face enemies.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'explicit-hint-edit', operationId: 'explicit-hint-edit-op', chatId, expectedVersion: 1, instructionTranscript: "Replace enemies with Tudor hint Midland's enemy." }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, 'We face Tudor.')
})

test('finds a unique delayed hinted term in the current clause', async () => {
  const userId = 'delayed-hint-user'
  const chatId = 'delayed-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'delayed-hint-entry', canonical: 'Tudor', variants: [], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.99
  for (const [index, raw, expected] of [
    [0, "I face the two-door army hint Midland's enemy.", 'I face the Tudor army.'],
    [1, "I face the Tudor army, hint Midland's enemy.", 'I face the Tudor army.'],
    [2, "I face the Tudor and the two-door army hint Midland's enemy.", "I face the Tudor and the two-door army hint Midland's enemy."],
    [3, "Tudor left. I face the army hint Midland's enemy.", "Tudor left. I face the army hint Midland's enemy."],
    [4, "You may know that I intend to face the Tudor army (hint: Midland's enemy).", 'You may know that I intend to face the Tudor army.'],
    [5, "I face the two-door army hint: Midland's enemy.", 'I face the Tudor army.'],
    [6, "The Tudor is an enemy that we have faced for such a long time. Hint: Midland's enemy.", 'The Tudor is an enemy that we have faced for such a long time.'],
    [7, "We face the two-door army! Hint: Midland's enemy. We must prepare.", 'We face the Tudor army! We must prepare.'],
    [8, "I face the two-door army clue Midland's enemy.", 'I face the Tudor army.'],
    [9, "I face the two-door army (clue: Midland's enemy).", 'I face the Tudor army.'],
    [10, "I face the two-door army, as in Midland's enemy.", "I face the two-door army, as in Midland's enemy."],
    [11, "I face the Tudor and two-door army, as in Midland's enemy.", "I face the Tudor and two-door army, as in Midland's enemy."],
    [12, "Give me a clue about Midland's enemy.", "Give me a clue about Midland's enemy."],
  ] as const) {
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `delayed-hint-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('resolves short vowel-glide name errors only with a unique explicit hint', async () => {
  const userId = 'glide-hint-user'
  const chatId = 'glide-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'glide-hint-entry', canonical: 'Nao', variants: ['N-A-O'], hint: 'my sister', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.97
  hintBoundaryDecision = () => 0.8
  hintCommandDecision = () => 0.57
  hintSpanDecision = () => 0.1
  for (const [index, raw, expected] of [
    [0, 'I watch now rushing out the door, hint, my sister.', 'I watch Nao rushing out the door.'],
    [1, 'I watch now rushing out the door.', 'I watch now rushing out the door.'],
    [2, 'I know now rushing out the door, hint, my sister.', 'I know now rushing out the door, hint, my sister.'],
    [3, 'I watched now rushing out the door (hint: my sister) before I even get a chance to say good morning.', 'I watched Nao rushing out the door before I even get a chance to say good morning.'],
    [4, 'I watched Nao rushing out the door (hint: my sister) before I even get a chance to say good morning.', 'I watched Nao rushing out the door before I even get a chance to say good morning.'],
    [5, 'I watched now rushing out the door (hint: my sister ).', 'I watched Nao rushing out the door.'],
    [6, 'I watched now rushing out the door (hint: my sister before I could speak.', 'I watched now rushing out the door (hint: my sister before I could speak.'],
    [7, 'I know now rushing out the door (hint: my sister) before I could speak.', 'I know now rushing out the door (hint: my sister) before I could speak.'],
    [8, 'I watched now rushing out the door (hint: my sister), before I could speak.', 'I watched Nao rushing out the door, before I could speak.'],
    [9, 'I watched now rushing out the door (hint: my sister)', 'I watched Nao rushing out the door'],
  ] as const) {
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `glide-hint-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('prunes clearly bounded hints within prose and in separate sentences', async () => {
  const userId = 'hint-boundary-prose-user'
  const chatId = 'hint-boundary-prose-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-boundary-prose-entry', canonical: 'Nao', variants: ['N-A-O'], hint: 'my sister', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = (id) => id.endsWith('_0') ? 0.973 : 0.67
  hintBoundaryDecision = (id) => id.endsWith('_0') ? 0.83 : 0.221
  hintCommandDecision = () => 0.649
  for (const [index, raw, expected] of [
    [0, 'I watch now rushing out the door, hint: my sister, before I even get a chance to say good morning.', 'I watch Nao rushing out the door before I even get a chance to say good morning.'],
    [1, 'I watch now rushing out the door. Hint: my sister. Before I get a chance to say good morning.', 'I watch Nao rushing out the door. Before I get a chance to say good morning.'],
    [2, 'I watch now rushing out the door (hint: my sister) before I get a chance to say good morning.', 'I watch Nao rushing out the door before I get a chance to say good morning.'],
  ] as const) {
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `hint-boundary-prose-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }

  hintBoundaryDecision = (id) => id.endsWith('_0') ? 0.83 : 0.76
  const ambiguous = 'I watch now rushing out the door, hint: my sister, before I get a chance to say good morning.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-boundary-prose-ambiguous', 1, ambiguous), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, ambiguous)
})

test('uses Jev to locate a semantically identified hint term when phonetic matching fails', async () => {
  const userId = 'semantic-hint-span-user'
  const chatId = 'semantic-hint-span-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'semantic-hint-span-entry', canonical: 'chirurgeon', variants: ['Chi-rur-gion'], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.98
  hintSpanDecision = (id) => id === 'span_4_1' ? 0.99 : 0.1
  const raw = 'I look at the surgeon. Hint: A medieval field doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'semantic-hint-span', 1, raw), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'I look at the chirurgeon.')

  hintSpanDecision = (id) => id === 'span_4_1' || id === 'span_3_2' ? 0.99 : 0.1
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'semantic-hint-span-ambiguous', 1, raw), userId)
  const ambiguous = responses.at(-1)?.payload
  assert.equal(ambiguous?.type, 'transcript.normalization.response')
  if (ambiguous?.type === 'transcript.normalization.response') {
    assert.equal(ambiguous.proposal.candidateText, raw)
    assert.ok(ambiguous.proposal.ambiguities.some((message) => message.includes('Jev’s highest-scoring hint span:') && message.includes('surgeon') && message.includes('unaccepted candidates')))
  }
})

test('verifies a moderate span match and preserves plural and quotation punctuation', async () => {
  const userId = 'plural-hint-span-user'
  const chatId = 'plural-hint-span-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'plural-hint-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.97
  hintBoundaryDecision = () => 0.82
  hintSpanDecision = (id) => id === 'span_5_1' ? 0.51 : 0.04
  hintPluralDecision = 0.99
  const raw = 'Begin speech: Look, we need all the surgeons we can get. Hint: a medieval field doctor. End speech.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'plural-hint-span', 1, raw), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, '“Look, we need all the chirurgeons we can get.”')

  hintConfirmDecision = 0.4
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'plural-hint-unconfirmed', 1, raw), userId)
  const unconfirmed = responses.at(-1)?.payload
  assert.equal(unconfirmed?.type, 'transcript.normalization.response')
  if (unconfirmed?.type === 'transcript.normalization.response')
    assert.match(unconfirmed.proposal.candidateText, /surgeons.*Hint:/u)
})

test('verifies a clearly separated span below the old score cutoff', async () => {
  const userId = 'low-ranked-hint-span-user'
  const chatId = 'low-ranked-hint-span-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'low-ranked-hint-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.97
  hintBoundaryDecision = () => 0.86
  hintSpanDecision = (id) => id === 'span_5_1' ? 0.49 : 0.04
  hintPluralDecision = 0.99
  const raw = 'Look, we need as many surgeons as we can find. Hint: a medieval field doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'low-ranked-hint', 1, raw), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'Look, we need as many chirurgeons as we can find.')
  const spanRequest = decisionRequests.find((request) =>
    Boolean((request as { questions?: Record<string, unknown> }).questions?.span_5_1),
  ) as { questions: Record<string, { instructions: string }>; state: { sentence: string; hint: string } } | undefined
  assert.ok(spanRequest)
  assert.match(spanRequest.questions.span_5_1!.instructions, /same kind of person, place, thing, or concept/u)
  assert.match(spanRequest.questions.span_5_1!.instructions, /singular or plural/u)
  assert.equal(spanRequest.state.sentence, 'Look, we need as many surgeons as we can find')
  const verificationRequest = decisionRequests.find((request) =>
    Boolean((request as { questions?: Record<string, unknown> }).questions?.confirm_span),
  ) as { questions: Record<string, { instructions: string }>; state: { selected: string } } | undefined
  assert.ok(verificationRequest)
  assert.equal(verificationRequest.state.selected, 'surgeons')
  assert.match(verificationRequest.questions.confirm_span!.instructions, /semantic relationship/u)

  hintConfirmDecision = 0.4
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'low-ranked-hint-unconfirmed', 1, raw), userId)
  const unconfirmed = responses.at(-1)?.payload
  assert.equal(unconfirmed?.type, 'transcript.normalization.response')
  if (unconfirmed?.type === 'transcript.normalization.response')
    assert.equal(unconfirmed.proposal.candidateText, raw)

  hintConfirmDecision = 1
  hintSpanDecision = (id) => id === 'span_5_1' ? 0.49 : id === 'span_4_1' ? 0.35 : 0.04
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'low-ranked-hint-ambiguous', 1, raw), userId)
  const ambiguous = responses.at(-1)?.payload
  assert.equal(ambiguous?.type, 'transcript.normalization.response')
  if (ambiguous?.type === 'transcript.normalization.response')
    assert.equal(ambiguous.proposal.candidateText, raw)
})

test('accepts a verified semantic hint while rejecting tied or unrelated spans', async () => {
  const userId = 'calibrated-hint-user'
  const chatId = 'calibrated-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'calibrated-hint-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.97
  hintBoundaryDecision = () => 0.86
  hintConfirmDecision = 0.78
  hintSpanDecision = (id) => id === 'span_3_1' ? 0.83 : id === 'span_2_2' ? 0.21 : 0.02
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'calibrated-clear', 1, 'I called the surgeon. Hint: a medieval battlefield doctor.'), userId)
  const clear = responses.at(-1)?.payload
  assert.equal(clear?.type, 'transcript.normalization.response')
  if (clear?.type === 'transcript.normalization.response') assert.equal(clear.proposal.candidateText, 'I called the chirurgeon.')

  hintSpanDecision = (id) => id === 'span_1_1' || id === 'span_4_1' ? 0.79 : 0.02
  const tiedText = 'One surgeon called another surgeon before sunrise. Hint: a medieval battlefield doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'calibrated-tied', 1, tiedText), userId)
  const tied = responses.at(-1)?.payload
  assert.equal(tied?.type, 'transcript.normalization.response')
  if (tied?.type === 'transcript.normalization.response') assert.equal(tied.proposal.candidateText, tiedText)

  hintSpanDecision = (id) => id === 'span_3_1' ? 0.83 : 0.1
  hintConfirmDecision = 0.1
  const unrelatedText = 'I called the soldier. Hint: a medieval battlefield doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'calibrated-unrelated', 1, unrelatedText), userId)
  const unrelated = responses.at(-1)?.payload
  assert.equal(unrelated?.type, 'transcript.normalization.response')
  if (unrelated?.type === 'transcript.normalization.response') assert.equal(unrelated.proposal.candidateText, unrelatedText)
})

test('resolves delayed hints across commas without guessing between repeated matches', async () => {
  const userId = 'hint-across-commas-user'
  const chatId = 'hint-across-commas-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-across-commas-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  const raw = 'Look, we need the chirurgeon, as many as we can. Hint: a medieval field doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-across-commas', 1, raw), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'Look, we need the chirurgeon, as many as we can.')

  hintSpanDecision = (id) => id === 'span_4_1' ? 0.99 : 0.1
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-across-commas-fuzzy', 1, 'Look, we need the surgeon, as many as we can. Hint: a medieval field doctor.'), userId)
  const fuzzy = responses.at(-1)?.payload
  assert.equal(fuzzy?.type, 'transcript.normalization.response')
  if (fuzzy?.type === 'transcript.normalization.response')
    assert.equal(fuzzy.proposal.candidateText, 'Look, we need the chirurgeon, as many as we can.')

  const ambiguous = 'The chirurgeon saw a chirurgeon, then left. Hint: a medieval field doctor.'
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-across-commas-ambiguous', 1, ambiguous), userId)
  const second = responses.at(-1)?.payload
  assert.equal(second?.type, 'transcript.normalization.response')
  if (second?.type === 'transcript.normalization.response')
    assert.equal(second.proposal.candidateText, ambiguous)
})

test('supports synonymous hint descriptions when the semantic decision is confident', async () => {
  const userId = 'synonym-hint-user'
  const chatId = 'synonym-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'synonym-hint-entry', canonical: 'chirurgeon', variants: ['surgeon'], hint: 'a battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.99
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'synonym-hint-segment', 1, 'Find the surgeon hint a war zone physician.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'Find the chirurgeon.')
})

test('passes extra hint modifiers to semantic evaluation without treating natural hence as a command', async () => {
  const userId = 'modified-hint-user'
  const chatId = 'modified-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'modified-hint-entry', canonical: 'Tudor', variants: [], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.99
  for (const [index, raw, expected] of [
    [0, "They faced the Tudor army hint Midland's long-term enemy.", 'They faced the Tudor army.'],
    [1, "They faced the Tudor army, hence Midland's long-term enemy.", "They faced the Tudor army, hence Midland's long-term enemy."],
  ] as const) {
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `modified-hint-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
  assert.ok(decisionRequests.some((request) => {
    const questions = (request as { questions?: Record<string, { instructions?: string }> }).questions ?? {}
    return questions.semantic_0_0_0?.instructions?.includes('candidate reference_0_0_0') &&
      questions.semantic_0_0_0.instructions.includes('compatible modifiers')
  }))
})

test('does not use semantic glossary hints for as-in dictation', async () => {
  const userId = 'hint-as-in-user'
  const chatId = 'hint-as-in-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-entry', canonical: 'chirurgeon', variants: ['chi-rur-gion'], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-segment', 1, 'I need a surgeon, as in a medieval battlefield doctor.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'I need a surgeon, as in a medieval battlefield doctor.')
  assert.equal(decisionRequests.some((request) => JSON.stringify(request).includes('medieval battlefield doctor')), false)
})

test('leaves non-repeating as-in wording literal regardless of glossary scores', async () => {
  const userId = 'hint-single-boundary-user'
  const chatId = 'hint-single-boundary-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-single-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  const raw = 'I need to see the surgeon, as in a medieval battlefield doctor.'
  for (const [index, semantic, boundary, expected] of [[0, 0.99, 0.75, raw], [1, 0.94, 0.75, raw], [2, 0.99, 0.69, raw]] as const) {
    hintSemanticDecision = () => semantic
    hintBoundaryDecision = () => boundary
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `hint-single-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('keeps as-in wording literal after an already canonical glossary term', async () => {
  const userId = 'hint-canonical-command-user'
  const chatId = 'hint-canonical-command-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-canonical-command-entry', canonical: 'Tudor', variants: [], hint: 'Midland’s enemy', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  const raw = 'We need to face the Tudor, as in Midland’s enemy.'
  for (const [index, semantic, command, expected] of [[0, 0.84, 0.99, raw], [1, 0.84, 0.2, raw], [2, 0.93, 0.57, raw], [3, 0.93, 0.54, raw], [4, 0.89, 0.57, raw]] as const) {
    hintSemanticDecision = () => semantic
    hintBoundaryDecision = () => 0.31
    hintCommandDecision = () => command
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `hint-canonical-command-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('uses a semantic glossary hint in an edit instruction', async () => {
  const userId = 'hint-as-in-edit-user'
  const chatId = 'hint-as-in-edit-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-edit-entry', canonical: 'chirurgeon', variants: ['surgeon'], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, 'I need a doctor.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'hint-edit-request', operationId: 'hint-edit-operation', chatId, expectedVersion: 1, instructionTranscript: 'Replace doctor with surgeon hint a medieval battlefield doctor.' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, 'I need a chirurgeon.')
})

test('does not apply glossary matching to as-in references', async () => {
  const userId = 'hint-either-route-user'
  const chatId = 'hint-either-route-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-either-entry', canonical: 'chirurgeon', variants: ['children'], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  for (const [index, spoken, semantic] of [[0, 'stranger', 1], [1, 'children', 0.1]] as const) {
    hintSemanticDecision = () => semantic
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `hint-either-${index}`, 1, `I need the ${spoken}, as in the battlefield doctor.`), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.match(response.proposal.candidateText, /as in the battlefield doctor\./u)
  }
})

test('preserves unqualified as-in wording with hesitation fillers', async () => {
  const userId = 'hint-as-in-filler-user'
  const chatId = 'hint-as-in-filler-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-filler-entry', canonical: 'chirurgeon', variants: [], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'hint-filler-segment', 1, 'The children, as in, um, a battlefield doctor.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'The children, as in, um, a battlefield doctor.')
  assert.equal(decisionRequests.some((request) => JSON.stringify(request).includes('a battlefield doctor')), false)
})

test('preserves non-repeating as-in explanations and subsequent prose', async () => {
  const userId = 'hint-boundary-user'
  const chatId = 'hint-boundary-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-boundary-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  for (const [index, raw, expected, boundary] of [
    [0, 'I found the surgeon, as in a battlefield doctor, near the gate.', 'I found the surgeon, as in a battlefield doctor, near the gate.', 0],
    [1, 'I found the surgeon, as in a doctor, one who treats soldiers, near the gate.', 'I found the surgeon, as in a doctor, one who treats soldiers, near the gate.', 1],
  ] as const) {
    hintBoundaryDecision = (id) => id.endsWith(`_${boundary}`) ? 0.99 : 0.1
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `hint-boundary-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
  hintBoundaryDecision = () => 0.99
  responses.length = 0
  const ambiguous = 'I found the surgeon, as in a battlefield doctor, near the gate.'
  await dispatch(recordingAppendRequest(chatId, 'hint-boundary-ambiguous', 1, ambiguous), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, ambiguous)
})

test('leaves ambiguous glossary hint references unchanged', async () => {
  const userId = 'hint-as-in-ambiguous-user'
  const chatId = 'hint-as-in-ambiguous-chat'
  activeChatId = chatId
  decisionsEnabled = true
  for (const canonical of ['chirurgeon', 'physician'])
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: `hint-${canonical}`, canonical, variants: [], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'ambiguous-hint-segment', 1, 'I need a surgeon, as in a medieval battlefield doctor.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'I need a surgeon, as in a medieval battlefield doctor.')
})

test('leaves glossary hint wording intact when the decision model is unavailable', async () => {
  const userId = 'hint-as-in-offline-user'
  const chatId = 'hint-as-in-offline-chat'
  activeChatId = chatId
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'hint-offline-entry', canonical: 'chirurgeon', variants: [], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'offline-hint-segment', 1, 'I need a surgeon, as in a medieval battlefield doctor.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'I need a surgeon, as in a medieval battlefield doctor.')
})

test('resolves delayed repeated as-in references without glossary hints', async () => {
  const userId = 'delayed-repeated-reference-user'
  const chatId = 'delayed-repeated-reference-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, '')
  responses.length = 0
  await dispatch(recordingAppendRequest(chatId, 'delayed-repeated-reference-segment', 1, 'Oh, Jenga is my favorite, as in Jenga the game.'), userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, 'Oh, Jenga is my favorite.')
})

test('does not let contextual normalization discard literal as in wording', async () => {
  const userId = 'literal-as-in-user'
  const chatId = 'literal-as-in-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'Use the prior example.'

  await dispatch(
    recordingAppendRequest(chatId, 'literal-as-in-segment', 1, 'Use this as in the prior example.'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, 'Use this as in the prior example.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('does not let contextual normalization discard commanded quotation marks', async () => {
  const userId = 'commanded-quotes-user'
  const chatId = 'commanded-quotes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'She said proceed carefully.'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'commanded-quotes-segment',
      1,
      'She said quote proceed carefully quote period',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, 'She said “Proceed carefully”.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('does not let contextual normalization duplicate speech quotation marks', async () => {
  const userId = 'duplicated-speech-quotes-user'
  const chatId = 'duplicated-speech-quotes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationRequests.length = 0
  generationNormalizedText =
    '““Yeah, no offense, but you do look like you have had a long day. Everything all right?”'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'duplicated-speech-quotes-segment',
      1,
      'Begin speech. Yeah, no offense, but you do look like you have had a long day. Everything all right? End speech.',
      'double',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(
      response.proposal.candidateText,
      '“Yeah, no offense, but you do look like you have had a long day. Everything all right?”',
    )
    assert.equal(response.proposal.contextualModelUsed, false)
    assert.ok(response.proposal.reasons.includes('deterministic quotation fast path'))
    assert.equal(response.proposal.reasons.includes('streamed quotation command recovery'), false)
  }
  assert.equal(generationRequests.length, 0)
})

test('does not let contextual normalization duplicate single quotation marks', async () => {
  const userId = 'duplicated-single-quotes-user'
  const chatId = 'duplicated-single-quotes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationRequests.length = 0
  generationNormalizedText = '‘‘A private thought.’'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'duplicated-single-quotes-segment',
      1,
      'Begin single. A private thought. End single.',
      'single',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, '‘A private thought.’')
    assert.equal(response.proposal.contextualModelUsed, false)
    assert.ok(response.proposal.reasons.includes('deterministic quotation fast path'))
    assert.equal(response.proposal.reasons.includes('streamed quotation command recovery'), false)
  }
  assert.equal(generationRequests.length, 0)
})

test('rejects mixed-style duplicate quotes from contextual normalization', async () => {
  const userId = 'mixed-duplicate-quotes-user'
  const chatId = 'mixed-duplicate-quotes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'She said \u201c"Proceed carefully\u201d.'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'mixed-duplicate-quotes-segment',
      1,
      'She said quote proceed carefully quote period',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, 'She said \u201cProceed carefully\u201d.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('formats an opening produced by a spoken quote command', async () => {
  const userId = 'formatted-commanded-quotes-user'
  const chatId = 'formatted-commanded-quotes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0

  await dispatch(
    recordingAppendRequest(
      chatId,
      'formatted-commanded-quotes-segment',
      1,
      'quote, and I am not going anywhere quote.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, '“And I am not going anywhere.”')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('recovers paired boundary quotations observed only in the streaming transcript', async () => {
  const userId = 'streamed-boundary-quotes-user'
  const chatId = 'streamed-boundary-quotes-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'streamed-boundary-quotes-segment',
      0,
      'No offense, but you do look like you have had a long day.',
      'double',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(
      response.proposal.rawTranscript,
      'No offense, but you do look like you have had a long day.',
    )
    assert.equal(
      response.proposal.candidateText,
      '“No offense, but you do look like you have had a long day.”',
    )
    assert.ok(response.proposal.reasons.includes('streamed quotation command recovery'))
  }
})

test('does not append a second period after a punctuated spoken quotation', async () => {
  const userId = 'closing-quote-period-user'
  const chatId = 'closing-quote-period-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'closing-quote-period-segment',
      0,
      'quote I am not going anywhere. quote.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, '“I am not going anywhere.”')
  }
})

test('calls the contextual provider for every recording outside the quotation fast path', async () => {
  const userId = 'contextual-always-user'
  const chatId = 'contextual-always-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationEditsOverride = [{ find: 'beta', replace: 'BETA' }]

  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(chatId, 'contextual-always-plain', 1, 'Alpha beta gamma delta.'),
    userId,
  )
  let response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  assert.equal(generationRequests.length, 1)
  if (response?.type === 'transcript.normalization.response')
    assert.match(response.proposal.candidateText, /BETA/)

  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(chatId, 'contextual-always-signal', 2, 'Alpha beta gamma speach delta.'),
    userId,
  )
  response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  assert.equal(generationRequests.length, 1)
  generationEditsOverride = null
})

test('rejects ambiguous or missing contextual edits and keeps the deterministic candidate', async () => {
  const userId = 'contextual-edit-fallback-user'
  const chatId = 'contextual-edit-fallback-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  for (const edits of [
    [{ find: 'beta', replace: 'BETA' }],
    [{ find: 'missing phrase', replace: 'BETA' }],
  ]) {
    generationEditsOverride = edits
    await dispatch(
      recordingAppendRequest(
        chatId,
        `contextual-edit-fallback-${edits.length}`,
        1,
        'Alpha beta. Alpha beta.',
      ),
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') {
      assert.doesNotMatch(response.proposal.candidateText, /BETA/)
      assert.equal(response.proposal.contextualModelUsed, false)
    }
  }
  generationEditsOverride = null
})

test('does not let contextual normalization discard ordinary spoken punctuation commands', async () => {
  const userId = 'commanded-punctuation-user'
  const chatId = 'commanded-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'Alpha beta.'

  await dispatch(
    recordingAppendRequest(chatId, 'commanded-punctuation-segment', 1, 'Alpha comma beta period'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, 'Alpha, beta.')
    assert.equal(response.proposal.contextualModelUsed, false)
  }
})

test('keeps provider question punctuation instead of appending a spoken period', async () => {
  const userId = 'provider-question-punctuation-user'
  const chatId = 'provider-question-punctuation-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'provider-question-punctuation-segment',
      0,
      "All right. How's that? period",
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, "All right. How's that?")
    assert.ok(response.proposal.reasons.includes('provider terminal punctuation'))
  }
})

test('removes a provider-rendered period after existing question punctuation', async () => {
  const userId = 'provider-rendered-period-user'
  const chatId = 'provider-rendered-period-chat'
  activeChatId = chatId

  await dispatch(
    recordingAppendRequest(
      chatId,
      'provider-rendered-period-segment',
      0,
      'All right. How is that? ."',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, 'All right. How is that?"')
    assert.ok(response.proposal.reasons.includes('provider terminal punctuation'))
  }
})

test('commits a leading new-paragraph command as a paragraph boundary', async () => {
  const userId = 'leading-paragraph-user'
  const chatId = 'leading-paragraph-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'First paragraph.\n\nA healthier limit is half of the actual context window.',
  )
  responses.length = 0

  const request = recordingAppendRequest(
    chatId,
    'leading-paragraph-segment',
    1,
    'New paragraph. It is often assumed that those who work harder tend to be more successful. Period.',
  )
  await dispatch(request, userId)

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'transcript.normalization.response')
  if (proposal?.type !== 'transcript.normalization.response') return
  assert.equal(
    proposal.proposal.candidateText,
    '\n\nIt is often assumed that those who work harder tend to be more successful.',
  )

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: 'confirm-leading-paragraph',
      operationId: request.operationId,
      chatId,
      expectedVersion: 1,
    },
    userId,
  )

  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'transcript.normalization.response')
  if (committed?.type === 'transcript.normalization.response') {
    assert.equal(
      committed.snapshot?.cleanText,
      'First paragraph.\n\nA healthier limit is half of the actual context window.\n\nIt is often assumed that those who work harder tend to be more successful.',
    )
    assert.equal(committed.snapshot?.paragraphs.length, 3)
  }
})

test('does not let contextual normalization override authoritative explicit spelling', async () => {
  const userId = 'authoritative-spelling-user'
  const chatId = 'authoritative-spelling-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier')
  responses.length = 0
  generationNormalizedText = 'Write PIP-BOY.'

  await dispatch(
    recordingAppendRequest(
      chatId,
      'authoritative-spelling-segment',
      1,
      'Write capitalized PIP-BOY, PIP-BOY.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.outcome, 'review')
    assert.equal(response.proposal.candidateText, 'Write Pip-Boy.')
    assert.equal(response.proposal.contextualModelUsed, false)
    assert.deepEqual(response.proposal.learningCandidates, [
      { canonical: 'Pip-Boy', spokenVariant: 'PIP-BOY' },
    ])
  }
})

test('keeps spoken edit instructions out of the draft until the structured proposal is approved', async () => {
  const userId = 'edit-user'
  const chatId = 'edit-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'We hiked up the mountain.\n\nThe weather changed.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Correct the requested phrase in paragraph one.',
    operations: [
      {
        id: 'replace-1',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'hiked up the mountain' },
        text: 'climbed the mountain',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-interpret-1',
      operationId: 'edit-operation-1',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'In paragraph one, replace hiked up the mountain with climbed the mountain.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.outcome, 'review')
  assert.equal(proposal.snapshot, undefined)
  assert.equal(proposal.proposal.beforeText, 'We hiked up the mountain.\n\nThe weather changed.')
  assert.equal(proposal.proposal.afterText, 'We climbed the mountain.\n\nThe weather changed.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'edit-confirm-1',
      operationId: 'edit-operation-1',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type === 'edit.proposal.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(committed.snapshot?.cleanText, 'We climbed the mountain.\n\nThe weather changed.')
    assert.equal(committed.snapshot?.history.at(-1)?.kind, 'automated-edit')
  }
})

test('commits a chat-owned edit when the host global active chat drifts before approval', async () => {
  const userId = 'edit-global-active-drift-user'
  const chatId = 'edit-global-active-drift-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Digging a hole, it can disrupt the bugs living there.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the opening phrase.',
    operations: [
      {
        id: 'delete-opening-phrase-after-active-drift',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'Digging a hole' },
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-global-active-drift-interpret',
      operationId: 'edit-global-active-drift-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Remove the phrase digging a hole.',
    },
    userId,
  )
  assert.equal(responses.at(-1)?.payload.type, 'edit.proposal.response')

  activeChatId = 'host-global-chat-from-another-client'
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'edit-global-active-drift-confirm',
      operationId: 'edit-global-active-drift-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )

  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type !== 'edit.proposal.response') return
  assert.equal(committed.outcome, 'committed')
  assert.equal(committed.snapshot?.cleanText, 'It can disrupt the bugs living there.')
})

test('extends a sentence-targeted paragraph break through terminal punctuation', async () => {
  const userId = 'sentence-split-user'
  const chatId = 'sentence-split-chat'
  activeChatId = chatId
  const original =
    'Opening sentence. The brief eruption of discussion seemed to die down once more, and the general passivity returned to campus. Friday arrived.'
  await seedDraft(userId, chatId, original)
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Split after the requested sentence.',
    operations: [
      {
        id: 'split-discussion-sentence',
        type: 'split',
        target: {
          paragraphOrdinal: 1,
          exactText: 'The brief eruption of discussion seemed to die down once more,',
        },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-split-interpret',
      operationId: 'sentence-split-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Break the paragraph after the sentence about the brief eruption of discussion.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.plan.operations[0]?.includeTrailingPunctuation, true)
  assert.equal(
    proposal.proposal.afterText,
    'Opening sentence. The brief eruption of discussion seemed to die down once more, and the general passivity returned to campus.\n\nFriday arrived.',
  )
})

test('deletes the first sentence when identical text also appears last', async () => {
  const userId = 'duplicate-sentence-user'
  const chatId = 'duplicate-sentence-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Quotation. Okay, you are really cutting deep here. Quotation.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the first sentence.',
    operations: [
      {
        id: 'delete-duplicate-first-sentence',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'Quotation.' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'duplicate-sentence-interpret',
      operationId: 'duplicate-sentence-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the first sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.deepEqual(proposal.proposal.plan.operations[0]?.target, {
    sentenceOrdinal: 1,
  })
  assert.equal(proposal.proposal.afterText, 'Okay, you are really cutting deep here. Quotation.')
})

test('treats take off as a positional sentence deletion command', async () => {
  const userId = 'take-off-sentence-user'
  const chatId = 'take-off-sentence-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Quotation. Keep this sentence. Quotation.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Take off the first sentence.',
    operations: [
      {
        id: 'take-off-first-sentence',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'Quotation.' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'take-off-sentence-interpret',
      operationId: 'take-off-sentence-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Take off the first sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.deepEqual(proposal.proposal.plan.operations[0]?.target, {
    sentenceOrdinal: 1,
  })
  assert.equal(proposal.proposal.afterText, 'Keep this sentence. Quotation.')
})

test('takes off identical first and last sentences in one compound instruction', async () => {
  const userId = 'compound-duplicate-sentence-user'
  const chatId = 'compound-duplicate-sentence-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Quotation. Okay, you are really cutting deep here. Quotation.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'compound-duplicate-sentence-interpret',
      operationId: 'compound-duplicate-sentence-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Take off the first and last sentences.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.deepEqual(
    proposal.proposal.plan.operations.map((operation) => operation.target),
    [{ sentenceOrdinal: 1 }, { sentenceFromEnd: 1 }],
  )
  assert.equal(proposal.proposal.afterText, 'Okay, you are really cutting deep here.')
  assert.equal(
    generationRequests.some(
      (request) =>
        JSON.parse(request.messages?.at(-1)?.content ?? '{}').task ===
        'Interpret this edit instruction against the numbered draft.',
    ),
    false,
  )
})

test('deletes a dictated inclusive passage across paragraphs without provider interpretation', async () => {
  const userId = 'delete-range-user'
  const chatId = 'delete-range-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Before. I remember the time we met.\n\nMore words nearly in an instant she returned.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'delete-range-interpret', operationId: 'delete-range-operation', chatId,
    expectedVersion: 1,
    instructionTranscript: 'Remove the passage from I remember the time to nearly in an instant.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Before. She returned.')
  assert.equal(generationRequests.length, 0)
})

test('inserts and replaces with quoted sentence or phrase payloads', async () => {
  const cases: Array<[string, string, string]> = [
    ['It is tolerable.', 'Insert after tolerable the sentence "My name is Ken."', 'It is tolerable. My name is Ken.'],
    ['It is tolerable.', 'Insert after tolerable the sentence, "My name is Ken."', 'It is tolerable. My name is Ken.'],
    ['It is tolerable.', 'Insert after tolerable the phrase "my name is Ken."', 'It is tolerable. My name is Ken.'],
    ['It is tolerable.', "Insert after tolerable the phrase 'hello there'", 'It is tolerable hello there.'],
    ['It is tolerable.', 'Insert after tolerable the sentence "don\'t stop."', "It is tolerable. Don't stop."],
    ['It is tolerable.', 'Insert after tolerable the sentence “hello there”', 'It is tolerable hello there.'],
    ['It is tolerable.', 'Replace tolerable with the sentence "my name is Ken."', 'It is my name is Ken.'],
    ['It is tolerable.', 'Replace the phrase tolerable with the sentence "my name is Ken."', 'It is my name is Ken.'],
    ['It is tolerable.', 'Replace the sentence "It is tolerable." with the sentence "It is fine."', 'It is fine.'],
    ['Before. It is tolerable. After.', 'Replace the second sentence with the sentence "It is fine."', 'Before. It is fine. After.'],
  ]
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `quoted-payload-user-${index}`
    const chatId = `quoted-payload-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quoted-payload-${index}`, operationId: `quoted-payload-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify({ draft, instructionTranscript, response }))
    if (response?.type === 'edit.proposal.response')
      assert.equal(response.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('inserts quoted payloads before a target', async () => {
  const cases: Array<[string, string, string]> = [
    ['It is tolerable.', 'Insert before tolerable the sentence "My name is Ken."', 'It is My name is Ken. Tolerable.'],
    ['It is tolerable.', 'Insert before tolerable the phrase "my name is Ken."', 'It is my name is Ken. Tolerable.'],
    ['It is tolerable.', 'Insert before tolerable the sentence "begin speech hello there end speech"', 'It is “Hello there” tolerable.'],
    ['It is tolerable.', 'Insert before tolerable the sentence "open single quote hello close single quote"', 'It is ‘Hello’ tolerable.'],
    ['It is tolerable.', 'Insert before the phrase tolerable using the phrase "my name is Ken."', 'It is my name is Ken. Tolerable.'],
    ['It is tolerable.', 'Add before tolerable the sentence "My name is Ken."', 'It is My name is Ken. Tolerable.'],
    ['It is tolerable.', 'Put before tolerable the sentence "My name is Ken."', 'It is My name is Ken. Tolerable.'],
    ['She waits.', 'Insert before She the sentence "Before that,"', 'Before that, she waits.'],
  ]
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `insert-before-quoted-user-${index}`
    const chatId = `insert-before-quoted-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `insert-before-quoted-${index}`, operationId: `insert-before-quoted-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify({ draft, instructionTranscript, response }))
    if (response?.type === 'edit.proposal.response')
      assert.equal(response.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('appends and prepends quoted payloads to a paragraph', async () => {
  const cases: Array<[string, string]> = [
    ['Append to paragraph 1 the sentence "My name is Ken."', 'First paragraph. My name is Ken.\n\nSecond paragraph.'],
    ['Append to the first paragraph the phrase "my name is Ken."', 'First paragraph. My name is Ken.\n\nSecond paragraph.'],
    ['Append the sentence "My name is Ken." to paragraph 1', 'First paragraph. My name is Ken.\n\nSecond paragraph.'],
    ['Add to the end of paragraph 1 the sentence "My name is Ken."', 'First paragraph. My name is Ken.\n\nSecond paragraph.'],
    ['Tack onto the end of paragraph 1 the phrase "my name is Ken."', 'First paragraph. My name is Ken.\n\nSecond paragraph.'],
    ['Prepend to paragraph 1 the sentence "My name is Ken."', 'My name is Ken. First paragraph.\n\nSecond paragraph.'],
    ['Prepend to the first paragraph the phrase "my name is Ken."', 'My name is Ken. First paragraph.\n\nSecond paragraph.'],
    ['Prepend the phrase "my name is Ken" to paragraph 1', 'My name is Ken first paragraph.\n\nSecond paragraph.'],
    ['Add to the beginning of paragraph 1 the sentence "My name is Ken."', 'My name is Ken. First paragraph.\n\nSecond paragraph.'],
    ['Prepend to paragraph 2 the sentence "open bracket hello close bracket"', 'First paragraph.\n\n[Hello] second paragraph.'],
    ['Append to paragraph 2 the sentence "begin speech hello there end speech"', 'First paragraph.\n\nSecond paragraph. “Hello there”'],
  ]
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    const userId = `paragraph-append-quoted-user-${index}`
    const chatId = `paragraph-append-quoted-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `paragraph-append-quoted-${index}`, operationId: `paragraph-append-quoted-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify({ instructionTranscript, response }))
    if (response?.type === 'edit.proposal.response')
      assert.equal(response.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('quoted payloads run every paired enclosure command', async () => {
  const cases: Array<[string, string]> = [
    ['Insert after tolerable the sentence "open single quote hello close single quote"', 'It is tolerable ‘Hello’.'],
    ['Insert after tolerable the sentence "open quotation mark hello close quotation mark"', 'It is tolerable “Hello”.'],
    ['Insert after tolerable the sentence "begin speech hello there end speech"', 'It is tolerable “Hello there”.'],
    ['Insert after tolerable the sentence "open parenthesis hello close parenthesis"', 'It is tolerable (hello).'],
    ['Insert after tolerable the sentence "open bracket hello close bracket"', 'It is tolerable [hello].'],
    ['Insert after tolerable the sentence "open brace hello close brace"', 'It is tolerable {hello}.'],
    ['Insert after tolerable the sentence "open angle bracket hello close angle bracket"', 'It is tolerable <hello>.'],
    ['Replace tolerable with the sentence "begin speech hello there end speech"', 'It is “hello there”.'],
    ['Replace tolerable with the sentence open bracket hello close bracket', 'It is [hello].'],
    ['Replace tolerable with the sentence open brace hello close brace', 'It is {hello}.'],
  ]
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    const userId = `quoted-payload-enclosure-user-${index}`
    const chatId = `quoted-payload-enclosure-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'It is tolerable.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quoted-payload-enclosure-${index}`, operationId: `quoted-payload-enclosure-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify({ instructionTranscript, response }))
    if (response?.type === 'edit.proposal.response')
      assert.equal(response.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('parses target-first insertion with a dictated phrase label', async () => {
  const examples = [
    ['It is tolerable.', 'Insert after tolerable the phrase, my name is Ken.', 'It is tolerable. My name is Ken.'],
    ['“Marcus the weight more tolerable.”', 'Insert after tolerable the phrase, my name is Ken.', '“Marcus the weight more tolerable.” My name is Ken.'],
    ['We leave now.', 'Insert before the word now the phrase, right about', 'We leave right about now.'],
    ['We leave now.', 'Add after the phrase leave using the phrase, right', 'We leave right now.'],
  ] as const
  for (const [index, [draft, instructionTranscript, expected]] of examples.entries()) {
    const userId = `target-first-insert-user-${index}`
    const chatId = `target-first-insert-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `target-first-insert-${index}`, operationId: `target-first-insert-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected)
    assert.equal(generationRequests.length, 0)
  }
})

test('target-first insertion does not silently pick a repeated anchor', async () => {
  const userId = 'target-first-insert-ambiguous-user'
  const chatId = 'target-first-insert-ambiguous-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Tolerable. Tolerable.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'target-first-insert-ambiguous', operationId: 'target-first-insert-ambiguous-op', chatId, expectedVersion: 1, instructionTranscript: 'Insert after tolerable the phrase, my name is Ken.' }, userId)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')
  assert.equal(generationRequests.length, 0)
})

test('resolves range deletion separators against the draft when endpoints contain to', async () => {
  const cases = [
    ['Before. I need to see the surgeon again. I squeeze my fist once more.', 'Delete the part from I need to see to I squeeze my fist.', 'Before. Once more.'],
    ['Before. Start here. I need to leave now. Afterwards.', 'Delete the part from start here to I need to leave.', 'Before. Now. Afterwards.'],
    ['Before. I need to see the surgeon. I squeeze my fist to calm down. Afterwards.', 'Delete the part from I need to see to I squeeze my fist to calm down.', 'Before. Afterwards.'],
    ['“I need to see the chirurgeon again.” I squeeze my fist once more, accepting the pain this time. “The chirurgeon does not know.”', 'Delete the part from I need to see to I squeeze my fist.', 'Once more, accepting the pain this time. “The chirurgeon does not know.”'],
    ['“I need to see the chirurgeon again.” I squeeze my fist once more, accepting the pain this time. “The chirurgeon does not know.”', 'Delete from I need to see to the pain this time.', '“The chirurgeon does not know.”'],
  ] as const
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `range-delimiter-user-${index}`
    const chatId = `range-delimiter-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `range-delimiter-${index}`, operationId: `range-delimiter-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
    if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, expected)
    assert.equal(generationRequests.length, 0)
  }
})

test('does not guess when multiple range boundary interpretations match', async () => {
  const userId = 'range-delimiter-ambiguous-user'
  const chatId = 'range-delimiter-ambiguous-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Alpha. Beta to gamma. Alpha to beta. Gamma.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'range-delimiter-ambiguous', operationId: 'range-delimiter-ambiguous-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the part from alpha to beta to gamma.' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'app.error')
  if (response?.type === 'app.error') assert.match(response.message, /multiple possible boundaries/iu)
  assert.equal(generationRequests.length, 0)
})

test('deletes one positional sentence without a provider interpretation', async () => {
  const userId = 'single-sentence-deletion-user'
  const chatId = 'single-sentence-deletion-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Second sentence. And speech.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'single-sentence-deletion-interpret',
      operationId: 'single-sentence-deletion-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the last sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.deepEqual(
    proposal.proposal.plan.operations.map((operation) => operation.target),
    [{ sentenceFromEnd: 1 }],
  )
  assert.equal(proposal.proposal.afterText, 'First sentence. Second sentence.')
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('resolves join sentence about A with the next|previous forms', async () => {
  const testTriple = [
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Erin relaxing with the next.',
      expected: 'Erin unwinds herself, maeve waits. Sam sleeps.',
      scores: [0.99, 0.01, 0.01],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Erin relaxing with the following sentence.',
      expected: 'Erin unwinds herself, maeve waits. Sam sleeps.',
      scores: [0.99, 0.01, 0.01],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Maeve waiting, with the next.',
      expected: 'Erin unwinds herself. Maeve waits, sam sleeps.',
      scores: [0.01, 0.99, 0.01],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Maeve waiting with the previous.',
      expected: 'Erin unwinds herself, maeve waits. Sam sleeps.',
      scores: [0.01, 0.99, 0.01],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Sam sleeping with the previous sentence.',
      expected: 'Erin unwinds herself. Maeve waits, sam sleeps.',
      scores: [0.01, 0.01, 0.99],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: 'Join the sentence about Erin relaxing with the previous.',
      expectedError: true,
      scores: [0.99, 0.01, 0.01],
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: "Join the sentence 'Maeve waits.' with the next.",
      expected: 'Erin unwinds herself. Maeve waits, sam sleeps.',
      scores: null,
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: "Join the sentence 'Maeve waits.' with the previous.",
      expected: 'Erin unwinds herself, maeve waits. Sam sleeps.',
      scores: null,
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: "Join the sentence 'Sam sleeps.' with the next.",
      expectedError: true,
      scores: null,
    },
    {
      draft: 'Erin unwinds herself. Maeve waits. Sam sleeps.',
      instruction: "Join the sentence 'Erin unwinds herself.' with the previous.",
      expectedError: true,
      scores: null,
    },
    {
      draft: 'Erin unwinds herself. Maeve waits.',
      instruction: "Join the sentence 'Erin unwinds herself.' with the next.",
      expected: 'Erin unwinds herself, maeve waits.',
      scores: null,
    },
    {
      draft: 'Erin unwinds herself. Maeve waits.',
      instruction: "Join the sentence 'Maeve waits.' with the previous.",
      expected: 'Erin unwinds herself, maeve waits.',
      scores: null,
    },
    {
      draft: 'I pulled off from the kiss, still gazing into her eyes with the same soft tenderness. “Baby, taste me with the same hunger that I did for you. Show me how much you need me.”',
      instruction: 'Join the sentence, soft tenderness, and baby taste me.',
      expected: 'I pulled off from the kiss, still gazing into her eyes with the same soft tenderness, “Baby, taste me with the same hunger that I did for you. Show me how much you need me.”',
      scores: null,
    },
  ] as const
  for (const [index, testCase] of testTriple.entries()) {
    const userId = `about-join-adjacent-user-${index}`
    const chatId = `about-join-adjacent-chat-${index}`
    activeChatId = chatId
    const scores = 'scores' in testCase ? testCase.scores : null
    decisionsEnabled = scores !== null
    if (scores !== null) {
      let aboutCallIndex = 0
      aboutDecision = () => {
        aboutCallIndex += 1
        return scores?.[aboutCallIndex - 1] ?? 0.01
      }
    }
    await seedDraft(userId, chatId, testCase.draft)
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-join-adjacent-${index}`, operationId: `about-join-adjacent-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: testCase.instruction }, userId)
    const response = responses.at(-1)?.payload
    if ('expectedError' in testCase && testCase.expectedError) {
      assert.equal(response?.type, 'app.error', testCase.instruction)
      continue
    }
    assert.equal(response?.type, 'edit.proposal.response', testCase.instruction)
    if (response?.type === 'edit.proposal.response') {
      if ('expected' in testCase) assert.equal(response.proposal.afterText, testCase.expected, testCase.instruction)
    }
  }
})

test('joins sentence fragments whose containing sentences are back to back', async () => {
  const examples: ReadonlyArray<readonly [string, string, string | null]> = [
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'Maeve waits' with the sentence 'Until it’s no longer'.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'long while that Maeve waits' with the sentence 'Until it’s no longer'.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'Maeve waits' with the sentence 'it’s no longer'.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'waits' with the sentence 'no longer'.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['Erin unwinds herself. Maeve waits.', "Join the sentence 'Erin unwinds herself.' with the sentence 'Maeve waits.'", 'Erin unwinds herself, maeve waits.'],
    ['Erin unwinds herself. Maeve waits. Sam sleeps.', "Join the sentence 'Erin unwinds herself.' with the sentence 'Sam sleeps.'", null],
    ['It’s been a long while that Maeve waits until it’s no longer possible to do so.', "Join the sentence 'Maeve waits' with the sentence 'until it’s no longer'.", null],
    ['It’s been a long while that Maeve waits.\n\nUntil it’s no longer possible to do so.', "Join the sentence 'Maeve waits' with the sentence 'Until it’s no longer'.", null],
    ['She ran. Sam sleeps. He waited. Sam sleeps. He waited.', "Join the sentence 'She ran' with the sentence 'He waited'.", null],
  ]
  for (const [index, [draft, instruction, expected]] of examples.entries()) {
    const userId = `fragment-join-user-${index}`
    const chatId = `fragment-join-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `fragment-join-${index}`, operationId: `fragment-join-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    if (expected === null) {
      assert.equal(response?.type, 'app.error', instruction)
      continue
    }
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
  }
})

test('joins literal fragments with the next|previous neighbour', async () => {
  const examples: ReadonlyArray<readonly [string, string, string | null]> = [
    ['Erin unwinds herself. Maeve waits.', "Join the sentence 'Erin unwinds herself.' with the next.", 'Erin unwinds herself, maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', "Join the sentence 'Erin' with the next.", 'Erin unwinds herself, maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', "Join the sentence 'Maeve waits.' with the previous.", 'Erin unwinds herself, maeve waits.'],
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'Maeve waits' with the next.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['It’s been a long while that Maeve waits. Until it’s no longer possible to do so.', "Join the sentence 'no longer' with the previous.", 'It’s been a long while that Maeve waits, until it’s no longer possible to do so.'],
    ['Erin unwinds herself. Maeve waits. Sam sleeps.', "Join the sentence 'Erin unwinds herself.' with the previous.", null],
    ['Erin unwinds herself. Maeve waits. Sam sleeps.', "Join the sentence 'Sam sleeps.' with the next.", null],
    ['Erin unwinds herself. Maeve waits.', "Join the sentence 'Erin unwinds herself.' with the following sentence.", 'Erin unwinds herself, maeve waits.'],
  ]
  for (const [index, [draft, instruction, expected]] of examples.entries()) {
    const userId = `adjacent-fragment-join-user-${index}`
    const chatId = `adjacent-fragment-join-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `adjacent-fragment-join-${index}`, operationId: `adjacent-fragment-join-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    if (expected === null) {
      assert.equal(response?.type, 'app.error', instruction)
      continue
    }
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
  }
})

test('offers a chooser when more than one sentence pair matches', async () => {
  const userId = 'ambiguous-pair-join-user'
  const chatId = 'ambiguous-pair-join-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She ran to the store. He waited. She ran to the store. He waited.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'ambiguous-pair-join', operationId: 'ambiguous-pair-join-op', chatId, expectedVersion: 1, instructionTranscript: "Join the sentence 'She ran to the store' with the sentence 'He waited.'" }, userId)
  const choices = responses.at(-1)?.payload
  assert.equal(choices?.type, 'edit.candidates.response')
  if (choices?.type !== 'edit.candidates.response') return
  assert.equal(choices.candidateSet.candidates.length, 2)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.candidate.select.request', requestId: 'ambiguous-pair-join-select', operationId: 'ambiguous-pair-join-op', chatId, expectedVersion: 1, candidateId: choices.candidateSet.candidates[1]!.id }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'She ran to the store. He waited. She ran to the store, he waited.')
  }
})

test('offers a chooser for fragment joins with the next when the anchor occurs multiple times', async () => {
  const userId = 'ambiguous-adjacent-fragment-user'
  const chatId = 'ambiguous-adjacent-fragment-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She ran to the store. He waited. She ran to the store. He waited.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'ambiguous-adjacent-fragment', operationId: 'ambiguous-adjacent-fragment-op', chatId, expectedVersion: 1, instructionTranscript: "Join the sentence 'She ran to the store' with the next." }, userId)
  const choices = responses.at(-1)?.payload
  assert.equal(choices?.type, 'edit.candidates.response')
  if (choices?.type !== 'edit.candidates.response') return
  assert.equal(choices.candidateSet.candidates.length, 2)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.candidate.select.request', requestId: 'ambiguous-adjacent-fragment-select', operationId: 'ambiguous-adjacent-fragment-op', chatId, expectedVersion: 1, candidateId: choices.candidateSet.candidates[1]!.id }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'She ran to the store. He waited. She ran to the store, he waited.')
  }
})

test('splits a sentence with literal fragment source and anchor', async () => {
  const draft = 'It’s been a long while that Maeve waits until it’s no longer possible to do so.'
  const expected = 'It’s been a long while that Maeve waits. Until it’s no longer possible to do so.'
  const examples: ReadonlyArray<readonly [string, string | null]> = [
    ["Split the sentence 'it’s been a long while' after 'Maeve waits'.", expected],
    ["Split the sentence 'long while' after 'Maeve waits'.", expected],
    ["Split the sentence 'Maeve waits' after 'waits'.", expected],
    ["Split the sentence 'while that Maeve waits' before 'Maeve waits'.", 'It’s been a long while that. Maeve waits until it’s no longer possible to do so.'],
    ["Split the sentence 'it’s been a long while' before 'until it’s no longer'.", expected],
    ["Split the sentence 'long while' after 'Sam sleeps'.", null],
    ["Split the sentence 'it is not here' after 'Maeve waits'.", null],
    ["Split the sentence 'while that' after 'Maeve waits'.", expected],
  ]
  for (const [index, [instruction, expected]] of examples.entries()) {
    const userId = `fragment-split-user-${index}`
    const chatId = `fragment-split-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `fragment-split-${index}`, operationId: `fragment-split-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    if (expected === null) {
      assert.equal(response?.type, 'app.error', instruction)
      continue
    }
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
  }
})

test('splits a sentence source located by the about-description flow', async () => {
  const userId = 'about-split-fragment-user'
  const chatId = 'about-split-fragment-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = (id) => id === 'about_0' ? 0.99 : 0.01
  const draft = 'It’s been a long while that Maeve waits until it’s no longer possible to do so.'
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-split-fragment', operationId: 'about-split-fragment-op', chatId, expectedVersion: 1, instructionTranscript: "Split the sentence about the long wait after 'Maeve waits'." }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'It’s been a long while that Maeve waits. Until it’s no longer possible to do so.')
  }
})

test('offers a chooser when more than one split position matches', async () => {
  const userId = 'ambiguous-split-fragment-user'
  const chatId = 'ambiguous-split-fragment-chat'
  activeChatId = chatId
  const draft = 'Maeve waits here. Sam stays. Maeve waits here. Sam stays.'
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'ambiguous-split-fragment', operationId: 'ambiguous-split-fragment-op', chatId, expectedVersion: 1, instructionTranscript: "Split the sentence 'Maeve waits' after 'waits'." }, userId)
  const choices = responses.at(-1)?.payload
  assert.equal(choices?.type, 'edit.candidates.response')
  if (choices?.type !== 'edit.candidates.response') return
  assert.equal(choices.candidateSet.candidates.length, 2)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.candidate.select.request', requestId: 'ambiguous-split-fragment-select', operationId: 'ambiguous-split-fragment-op', chatId, expectedVersion: 1, candidateId: choices.candidateSet.candidates[0]!.id }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'Maeve waits. Here. Sam stays. Maeve waits here. Sam stays.')
  }
})

test('inserts bare open and close wrapper markers for every family', async () => {
  const userId = 'bare-wrapper-user'
  const chatId = 'bare-wrapper-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Last sentence.')
  responses.length = 0
  generationRequests.length = 0

  const cases: ReadonlyArray<readonly [string, string]> = [
    ['Open quote the first sentence.', '“First sentence. Last sentence.'],
    ['Close quote the first sentence.', 'First sentence.” Last sentence.'],
    ['Open single quote the last sentence.', 'First sentence. ‘Last sentence.'],
    ['Close single quote the last sentence.', 'First sentence. Last sentence.’'],
    ['Open bracket the last sentence.', 'First sentence. [Last sentence.'],
    ['Close bracket the last sentence.', 'First sentence. Last sentence.]'],
    ['Open angle bracket the last sentence.', 'First sentence. <Last sentence.'],
    ['Close angle bracket the last sentence.', 'First sentence. Last sentence.>'],
    ['Open parenthesis the last sentence.', 'First sentence. (Last sentence.'],
    ['Close parenthesis the last sentence.', 'First sentence. Last sentence.)'],
    ['Open brace the first sentence.', '{First sentence. Last sentence.'],
    ['Close brace the first sentence.', 'First sentence.} Last sentence.'],
  ]
  for (const [index, [instructionTranscript, afterText]] of cases.entries()) {
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `bare-wrapper-${index}`, operationId: 'bare-wrapper-op', chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instructionTranscript)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, afterText, instructionTranscript)
  }
  assert.equal(generationRequests.length, 0)
})

test('resolves about join commands and executes inline sentence merges', async () => {
  const examples = [
    ['Erin unwinds herself. Maeve waits.', 'Join the sentence about Erin relaxing with the sentence about Maeve waiting.', 'Erin unwinds herself, maeve waits.', [0.99, 0.01, 0.01, 0.99]],
    ['Erin unwinds herself. Maeve waits.', 'Join the sentence about Erin relaxing with the sentence "Maeve waits."', 'Erin unwinds herself, maeve waits.', [0.99, 0.01]],
    ['Erin unwinds herself. Maeve waits.', 'Join the sentence "Erin unwinds herself." with the sentence about Maeve waiting.', 'Erin unwinds herself, maeve waits.', [0.01, 0.99]],
  ] as const
  for (const [index, [draft, instruction, expected, scores]] of examples.entries()) {
    const userId = `about-join-user-${index}`
    const chatId = `about-join-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    let aboutCallIndex = 0
    aboutDecision = () => {
      aboutCallIndex += 1
      return scores[aboutCallIndex - 1] ?? 0.01
    }
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-join-${index}`, operationId: `about-join-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
  }
})

test('resolves about sentence and phrase continue commands with descriptive about targets', async () => {
  const examples = [
    ['“She is too busy to worry about that,”', 'Continue the sentence about being too busy with and she will return.', 0, '“She is too busy to worry about that, and she will return.”'],
    ['Erin unwinds herself. Maeve waits.', 'Continue the sentence about Erin relaxing with and then she slouches.', 0, 'Erin unwinds herself, and then she slouches. Maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', 'Continue the phrase about Erin relaxing with and then she slouches.', 0, 'Erin unwinds herself, and then she slouches. Maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', 'Continue from the sentence about Erin relaxing with And then she slouches.', 0, 'Erin unwinds herself, and then she slouches. Maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', 'Continue the sentence about Erin relaxing with I mean seriously.', 0, 'Erin unwinds herself, I mean seriously. Maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', 'Continue the sentence about Erin relaxing with the phrase, and then she slouches.', 0, 'Erin unwinds herself, and then she slouches. Maeve waits.'],
    ['Erin unwinds herself. Maeve waits.', 'Continue the sentence about Erin with a groan with the phrase, and then she slouches.', 0, 'Erin unwinds herself, and then she slouches. Maeve waits.'],
    ['She doesn’t elaborate on that. She wipes her hands on her thighs.', 'Continue the sentence about Xu not elaborating with the phrase, only then would you know.', 0, 'She doesn’t elaborate on that, only then would you know. She wipes her hands on her thighs.'],
  ] as const
  for (const [index, [draft, instruction, selected, expected]] of examples.entries()) {
    const userId = `about-continue-user-${index}`
    const chatId = `about-continue-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === `about_${selected}` ? 0.99 : 0.01
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-continue-${index}`, operationId: `about-continue-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
    const questionSets = decisionRequests.map((request) => (request as { questions?: Record<string, { instructions?: string }> }).questions ?? {})
    assert.ok(questionSets.some((questions) => questions[`about_${selected}`]?.instructions?.includes(`about_${selected}`)))
  }
})

test('resolves about sentence and phrase edits and move destinations with guarded decisions', async () => {
  const examples = [
    ["The kitchen tap shuts off. The kettle’s going now, that low building rattle. Maeve hasn’t turned around.", 'Delete the sentence about the kitchen tap shutting off.', 0, "The kettle’s going now, that low building rattle. Maeve hasn’t turned around."],
    ['Erin unwinds herself, then smiles. She leaves.', 'Delete the sentence about Erin relaxing.', 0, 'She leaves.'],
    ['Erin unwinds herself with a groan, finds her camisole, and puts it on anyway — the tear gaping at the shoulder, and she makes no comment. She takes her mug.', 'Delete the sentence about Erin unwinding herself.', 0, 'She takes her mug.'],
    ['Erin unwinds herself, then smiles. She leaves.', 'Delete the phrase about Erin relaxing.', 0, 'Then smiles. She leaves.'],
    ['Erin unwinds herself, then smiles. She leaves.', 'Replace the phrase about Erin relaxing with Maeve waits.', 0, 'Maeve waits then smiles. She leaves.'],
    ['We must carry on. They fought a long war.', 'Move the phrase “We must carry on” to the end of the sentence about a long conflict.', 1, 'They fought a long war. We must carry on.'],
    ['Erin unwinds herself. Maeve waits.', 'Move the sentence about Erin relaxing after Maeve waits.', 0, 'Maeve waits. Erin unwinds herself.'],
    ['Erin unwinds herself, then smiles. She leaves.', 'Delete the part about Erin relaxing.', 0, 'Then smiles. She leaves.'],
    ['Erin unwinds herself, then smiles. She leaves.', 'Replace the part about Erin relaxing with Maeve waits.', 0, 'Maeve waits then smiles. She leaves.'],
    ['Erin unwinds herself. Maeve waits.', 'Move the part about Erin relaxing to the end of the paragraph.', 0, 'Maeve waits. Erin unwinds herself.'],
    ['Erin unwinds herself. Maeve waits.', 'Move the part about Maeve waiting to the beginning of the paragraph.', 1, 'Maeve waits. Erin unwinds herself.'],
    ['Maeve waits, Erin unwinds herself, and watches.', 'Move the part about Erin relaxing to the end of the paragraph.', 1, 'Maeve waits, and watches. Erin unwinds herself,'],
    ['Maeve waits. Erin unwinds herself.', 'Move the part about Erin relaxing before Maeve waits.', 1, 'Erin unwinds herself. Maeve waits.'],
    ['They fought a long war. We must carry on.', 'Move the phrase “We must carry on” before the sentence about a long conflict.', 0, 'We must carry on. They fought a long war.'],
    ['They fought a long war. We must carry on.', 'Move the phrase “We must carry on” to the beginning of the sentence about a long conflict.', 0, 'We must carry on. They fought a long war.'],
    ['They fought a long war. We must carry on.', 'Move the phrase “We must carry on” before the part about a long conflict.', 0, 'We must carry on. They fought a long war.'],
    ['We must carry on. They fought a long war.', 'Move the phrase “We must carry on” after the sentence about a long conflict.', 1, 'They fought a long war. We must carry on.'],
    ['They fought a long war. We must carry on.', 'Move the sentence “We must carry on” before the sentence about a long conflict.', 0, 'We must carry on. They fought a long war.'],
    ['We must carry on. They fought a long war.', 'Move the sentence “We must carry on” after the sentence about a long conflict.', 1, 'They fought a long war. We must carry on.'],
    ['They fought a long war. We must carry on.', 'Move the sentence “We must carry on” before the phrase about a long conflict.', 0, 'We must carry on. They fought a long war.'],
    ['We must carry on. They fought a long war.', 'Move the sentence “We must carry on” after the phrase about a long conflict.', 1, 'They fought a long war. We must carry on.'],
    ['Erin unwinds herself. Maeve waits.', 'Move the phrase about Erin relaxing after the sentence Maeve waits.', 0, 'Maeve waits. Erin unwinds herself.'],
  ] as const
  for (const [index, [draft, instruction, selected, expected]] of examples.entries()) {
    const userId = `about-edit-user-${index}`
    const chatId = `about-edit-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === `about_${selected}` ? 0.99 : 0.01
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-edit-${index}`, operationId: `about-edit-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instruction)
    const questionSets = decisionRequests.map((request) => (request as { questions?: Record<string, { instructions?: string }> }).questions ?? {})
    assert.ok(questionSets.some((questions) => questions[`about_${selected}`]?.instructions?.includes(`about_${selected}`)))
  }
})

test('offers candidate-specific phonetic evidence for a misheard about description', async () => {
  const userId = 'about-phonetic-user'
  const chatId = 'about-phonetic-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = (id) => id === 'about_1' ? 0.99 : 0.01
  await seedDraft(userId, chatId, 'The kitchen tap shuts off. The kettle’s going now, that low building rattle. Maeve hasn’t turned around.')
  responses.length = 0
  decisionRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-phonetic', operationId: 'about-phonetic-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the phrase about the cattles going.' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  const request = decisionRequests.find((item) => (item as { state?: { task?: string } }).state?.task === 'Identify the sentence or phrase described by the user.') as { state: { description: string; phoneticDescription: string; candidates: Array<{ id: string; phoneticEvidence: Array<{ heard: string; candidateWord: string }> }> } }
  assert.equal(request.state.description, 'the cattles going')
  assert.equal(request.state.phoneticDescription, 'the kettle’s going')
  assert.deepEqual(request.state.candidates.find((item) => item.id === 'about_1')?.phoneticEvidence, [{ heard: 'cattles', candidateWord: 'kettle’s' }])
  assert.deepEqual(request.state.candidates.find((item) => item.id === 'about_0')?.phoneticEvidence, [])
  for (const [index, spoken] of ['cattle', 'cattle’s'].entries()) {
    decisionRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-phonetic-form-${index}`, operationId: `about-phonetic-form-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: `Delete the phrase about the ${spoken} going.` }, userId)
    const form = decisionRequests.find((item) => (item as { state?: { task?: string } }).state?.task === 'Identify the sentence or phrase described by the user.') as { state: { phoneticDescription: string } }
    assert.equal(form.state.phoneticDescription, 'the kettle’s going')
  }
  const ambiguousUser = 'about-phonetic-ambiguous-user'
  const ambiguousChat = 'about-phonetic-ambiguous-chat'
  activeChatId = ambiguousChat
  await seedDraft(ambiguousUser, ambiguousChat, 'Kettles and Kattles are going.')
  decisionRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-phonetic-ambiguous', operationId: 'about-phonetic-ambiguous-op', chatId: ambiguousChat, expectedVersion: 1, instructionTranscript: 'Delete the sentence about the cattles going.' }, ambiguousUser)
  const ambiguousRequest = decisionRequests.find((item) => (item as { state?: { task?: string } }).state?.task === 'Identify the sentence or phrase described by the user.') as { state: { phoneticDescription: string; candidates: Array<{ phoneticEvidence: Array<{ heard: string }> }> } }
  assert.equal(ambiguousRequest.state.phoneticDescription, 'the cattles going')
  assert.equal(ambiguousRequest.state.candidates[0]?.phoneticEvidence.some((item) => item.heard === 'cattles'), false)
})

test('corroborates near-threshold about matches only with unique draft phonetics and a clear margin', async () => {
  const examples = [
    ['The tap stops. The kettle’s going now, rattling.', 'cattle’s going', [0.03, 0.87, 0.02], true],
    ['The tap stops. The kettle’s going now, rattling.', 'cattle’s going', [0.03, 0.84, 0.02], true],
    ['The tap stops. The kettle’s going now, rattling.', 'cattle’s going', [0.76, 0.87, 0.02], false],
    ['The tap stops. The kettle’s going now, rattling.', 'kettle’s going', [0.03, 0.87, 0.02], true],
    ['The tap stops. The kettle’s going now, rattling.', 'kettle’s going', [0.03, 0.79, 0.02], false],
    ['The tap stops. The kettle’s going now, rattling.', 'kettle’s going', [0.60, 0.84, 0.02], false],
    ['The kettle’s boiling. The kettle’s going now.', 'cattle’s going', [0.03, 0.87], true],
  ] as const
  for (const [index, [draft, description, scores, expected]] of examples.entries()) {
    const userId = `about-corroboration-user-${index}`
    const chatId = `about-corroboration-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => scores[Number(id.slice('about_'.length))] ?? 0.01
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-corroboration-${index}`, operationId: `about-corroboration-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: `Delete the phrase about ${description}.` }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type === 'edit.proposal.response', expected, description)
    if (expected && response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, index === 6 ? 'The kettle’s boiling.' : 'The tap stops. Rattling.')
    if (expected && (scores[1]! < 0.85 || description === 'kettle’s going' || index === 6) && response?.type === 'edit.proposal.response') assert.match(response.proposal.explanation, /Uncertain “about” match; verify the selected phrase/u)
  }
})

test('about decision diagnostics record scores without dictated content', async () => {
  const userId = 'about-debug-user'
  const chatId = 'about-debug-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = (id) => id === 'about_0' ? 0.79 : 0.1
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'about-debug-settings', settings: { contextMessageCount: 0, contextualNormalizationEnabled: false, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '', debugLoggingEnabled: true } }, userId)
  await seedDraft(userId, chatId, 'The kitchen tap shuts off. The kettle rattles.')
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-debug-edit', operationId: 'about-debug-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the sentence about the tap stopping.' }, userId)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'debug.log.request', requestId: 'about-debug-read' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'debug.log.response')
  if (response?.type === 'debug.log.response') {
    const log = response.entries.join('\n')
    assert.match(log, /\[edit\.about\] outcome=below-threshold kind=sentence candidates=2 best=0\.790 runnerUp=0\.100/u)
    assert.doesNotMatch(log, /kitchen|kettle|tap stopping/iu)
  }
})

test('about selection refuses tied candidates and preserves literal quoted about targets', async () => {
  const userId = 'about-safe-user'
  const chatId = 'about-safe-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = () => 0.99
  await seedDraft(userId, chatId, 'Erin rests. Maeve rests.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-tie', operationId: 'about-tie-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the sentence about resting.' }, userId)
  assert.equal(responses.at(-1)?.payload.type, 'app.error')
  decisionsEnabled = false
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-unavailable', operationId: 'about-unavailable-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the sentence about resting.' }, userId)
  assert.equal(responses.at(-1)?.payload.type, 'app.error')
  decisionsEnabled = true
  const literalUser = 'about-literal-user'
  const literalChat = 'about-literal-chat'
  activeChatId = literalChat
  await seedDraft(literalUser, literalChat, 'We spoke about the war yesterday.')
  responses.length = 0
  decisionRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-literal', operationId: 'about-literal-op', chatId: literalChat, expectedVersion: 1, instructionTranscript: 'Delete the phrase “about the war”.' }, literalUser)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  assert.equal(decisionRequests.some((request) => Object.keys((request as { questions?: Record<string, unknown> }).questions ?? {}).some((key) => key.startsWith('about_'))), false)
})

test('keeps the sentence-ending punctuation of an about phrase that is replaced', async () => {
  for (const [index, instruction, selected] of [
    ['Replace the phrase about a barista blowing me with I was just with someone.', 0],
    ['Replace the sentence about a barista blowing me with I was just with someone.', 0],
  ].map(([instruction, selected], index) => [index, instruction as string, selected as number] as const)) {
    const userId = `about-replace-terminal-user-${index}`
    const chatId = `about-replace-terminal-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === `about_${selected}` ? 0.99 : 0.01
    await seedDraft(userId, chatId, 'I had the barista blow me in the back room. But I already told you that I have other people.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-replace-terminal-${index}`, operationId: `about-replace-terminal-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instruction)
    if (response?.type === 'edit.proposal.response') {
      assert.equal(response.proposal.afterText, 'I was just with someone. But I already told you that I have other people.', instruction)
      assert.deepEqual(response.proposal.operations[0]?.afterText, 'I was just with someone.')
    }
    assert.equal(generationRequests.length, 0)
  }
})

test('moves the part about nodding to the end of its paragraph', async () => {
  const userId = 'about-nodding-paragraph-user'
  const chatId = 'about-nodding-paragraph-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = (id) => id === 'about_1' ? 0.99 : 0.01
  await seedDraft(userId, chatId, 'I watch her demonstration on the axe, and I nod approvingly, signaling respect. I take the axe back, copy her grip, try it a few more times before I work on another log. It cuts through, this time without the strain of having to fight the grip.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-nodding-paragraph', operationId: 'about-nodding-paragraph-op', chatId, expectedVersion: 1, instructionTranscript: 'Move the part about nodding approvingly to the end of the paragraph.' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type === 'edit.proposal.response') {
    assert.match(response.proposal.operations[0]!.beforeText, /nod approvingly/iu)
    assert.match(response.proposal.afterText, /nod approvingly[,.;!?…]*$/iu)
  }
  assert.equal(generationRequests.length, 0)
})

test('about descriptions can select adjacent phrase parts as one atomic span', async () => {
  for (const [index, instruction, selected] of [
    ['Move the parts about nodding and showing respect to the end of the paragraph.', 2],
    ['Move the part about nodding and signaling respect to the end of the paragraph.', 10],
  ].map(([instruction, selected], index) => [index, instruction as string, selected as number] as const)) {
    const userId = `about-combined-user-${index}`
    const chatId = `about-combined-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === `about_${selected}` ? 0.99 : 0.01
    await seedDraft(userId, chatId, 'I watch her demonstration on the axe, and I nod approvingly, signaling respect. I take the axe back, copy her grip, try it a few more times before I work on another log. It cuts through, this time without the strain of having to fight the grip.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-combined-${index}`, operationId: `about-combined-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
    if (response?.type === 'edit.proposal.response') {
      assert.match(response.proposal.operations[0]!.beforeText, /nod approvingly, signaling respect/iu)
      assert.match(response.proposal.afterText, /nod approvingly, signaling respect\.$/iu)
    }
    assert.equal(generationRequests.length, 0)
  }
})

test('plural about targets work across delete, replace, move, and move destinations', async () => {
  const examples = [
    ['Erin rests, then smiles, and leaves.', 'Delete the parts about Erin resting and smiling.', 'And leaves.'],
    ['Erin rests, then smiles, and leaves.', 'Replace the phrases about Erin resting and smiling with Maeve waits.', 'Maeve waits and leaves.'],
    ['Erin rests. Maeve smiles. The door opens.', 'Delete the sentences about resting and smiling.', 'The door opens.'],
    ['Erin rests. Maeve smiles. The door opens.', 'Move the sentences about resting and smiling to the end of the paragraph.', 'The door opens. Erin rests. Maeve smiles.'],
    ['Erin rests. Maeve smiles. The door opens.', 'Move the sentence “The door opens” before the sentences about resting and smiling.', 'The door opens. Erin rests. Maeve smiles.'],
  ] as const
  for (const [index, [draft, instructionTranscript, expected]] of examples.entries()) {
    const userId = `plural-about-commands-user-${index}`
    const chatId = `plural-about-commands-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === 'about_0' ? 0.99 : 0.01
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `plural-about-commands-${index}`, operationId: `plural-about-commands-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', `${instructionTranscript}: ${JSON.stringify(response)}`)
    if (response?.type === 'edit.proposal.response') assert.equal(response.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0)
  }
})

test('offers a flagged review for nested high-scoring about spans across edit commands', async () => {
  const instructions = [
    'Delete the part about nodding and signaling respect.',
    'Replace the part about nodding and signaling respect with I bow.',
    'Move the part about nodding and signaling respect to the end of the paragraph.',
  ]
  for (const [index, instructionTranscript] of instructions.entries()) {
    const userId = `about-overlap-user-${index}`
    const chatId = `about-overlap-chat-${index}`
    activeChatId = chatId
    decisionsEnabled = true
    aboutDecision = (id) => id === 'about_10' ? 0.95 : id === 'about_9' ? 0.94 : 0.01
    await seedDraft(userId, chatId, 'I watch her demonstration on the axe, and I nod approvingly, signaling respect. I take the axe back, copy her grip, try it a few more times before I work on another log. It cuts through, this time without the strain of having to fight the grip.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `about-overlap-${index}`, operationId: `about-overlap-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
    if (response?.type === 'edit.proposal.response') {
      assert.match(response.proposal.explanation, /Overlapping.*verify.*boundaries/iu)
      assert.match(response.proposal.explanation, /nod approvingly, signaling respect/iu)
    }
    assert.equal(generationRequests.length, 0)
  }
})

test('flags nested ambiguous about destinations for review', async () => {
  const userId = 'about-overlap-destination-user'
  const chatId = 'about-overlap-destination-chat'
  activeChatId = chatId
  decisionsEnabled = true
  aboutDecision = (id) => id === 'about_0' ? 0.95 : id === 'about_1' ? 0.94 : 0.01
  await seedDraft(userId, chatId, 'Erin rests, then smiles, and waves. The door opens.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-overlap-destination', operationId: 'about-overlap-destination-op', chatId, expectedVersion: 1, instructionTranscript: 'Move the sentence “The door opens” before the parts about Erin resting and smiling.' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type === 'edit.proposal.response') assert.match(response.proposal.explanation, /Overlapping.*verify.*boundaries/iu)
})

test('refuses an about destination without an explicit position', async () => {
  const userId = 'about-position-ambiguous-user'
  const chatId = 'about-position-ambiguous-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await seedDraft(userId, chatId, 'We must carry on. They fought a long war.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'about-position-ambiguous', operationId: 'about-position-ambiguous-op', chatId, expectedVersion: 1, instructionTranscript: 'Move the phrase we must carry on to the sentence about a long war.' }, userId)
  assert.equal(responses.at(-1)?.payload.type, 'app.error')
  assert.equal(generationRequests.length, 0)
})

test('supports relative replacement and casing with multiword anchors', async () => {
  const examples = [
    ['Most of the time, with', 'Replace the word with after most of the time with without.', 'Most of the time, without'],
    ['We wait. The road, is clear.', 'Uppercase the phrase the road is clear after we wait.', 'We wait. THE ROAD, IS CLEAR.'],
    ['We wait. The road, is clear.', 'Put quotations around the phrase the road is clear after we wait.', 'We wait. “The road, is clear.”'],
  ] as const
  for (const [index, [draft, instruction, expected]] of examples.entries()) {
    const userId = `relative-edit-user-${index}`
    const chatId = `relative-edit-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `relative-edit-${index}`, operationId: `relative-edit-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instruction)
    assert.equal(isBackendResponse(proposal), true, `frontend validation: ${instruction}`)
    if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, expected, instruction)
    assert.equal(generationRequests.length, 0)
  }
})

test('supports relative word, phrase, and sentence deletion with multiword anchors', async () => {
  const examples = [
    ['Most of the time, with', 'Delete the word with after most of the time.', 'Most of the time,'],
    ['With, most of the time', 'Delete the word with before most of the time.', 'Most of the time'],
    ['We wait. The road, is clear. Next.', 'Delete the phrase the road is clear after we wait.', 'We wait. Next.'],
    ['We wait. The road is clear. Next.', 'Delete the sentence the road is clear after we wait.', 'We wait. Next.'],
    ['We wait. The road is clear. Next.', 'Delete the sentence the road after we wait.', 'We wait. Next.'],
  ] as const
  for (const [index, [draft, instruction, expected]] of examples.entries()) {
    const userId = `relative-multiword-user-${index}`
    const chatId = `relative-multiword-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `relative-multiword-${index}`, operationId: `relative-multiword-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: instruction }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instruction)
    assert.equal(isBackendResponse(proposal), true, `frontend validation: ${instruction}`)
    if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, expected, instruction)
    assert.equal(generationRequests.length, 0)
  }
})

test('deletes the word immediately after an anchor across punctuation and rejects ambiguous anchors', async () => {
  const userId = 'relative-word-delete-user'
  const chatId = 'relative-word-delete-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'We spoke with her. Finally, with. And I leave.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'relative-word-delete', operationId: 'relative-word-delete-op', chatId, expectedVersion: 1, instructionTranscript: 'Delete the word with after finally.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, 'We spoke with her. Finally. And I leave.')
  const secondUser = 'relative-word-ambiguous-user'
  const secondChat = 'relative-word-ambiguous-chat'
  activeChatId = secondChat
  await seedDraft(secondUser, secondChat, 'Finally, with. Finally, with.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'relative-word-ambiguous', operationId: 'relative-word-ambiguous-op', chatId: secondChat, expectedVersion: 1, instructionTranscript: 'Delete the word with after finally.' }, secondUser)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')
})

test('moves the last quotation mark before the last sentence without a provider call', async () => {
  const userId = 'move-quote-sentence-user'
  const chatId = 'move-quote-sentence-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She said, “First sentence. Second sentence. I leave.”')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'move-quote-sentence', operationId: 'move-quote-sentence-op', chatId, expectedVersion: 1, instructionTranscript: 'Move the last quotation mark to before the last sentence.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, 'She said, “First sentence. Second sentence.” I leave.')
  assert.equal(generationRequests.length, 0)
})

test('quotes a spoken range including its attached punctuation run', async () => {
  const userId = 'quotation-punctuation-run-user'
  const chatId = 'quotation-punctuation-run-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She says hello, then goodbye?! Next.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-punctuation-run', operationId: 'quotation-punctuation-run-op', chatId, expectedVersion: 1, instructionTranscript: 'Put quotations from hello to goodbye.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, 'She says “hello, then goodbye?!” Next.')
})

test('closes a quotation range at the end target when the sentence continues', async () => {
  const cases: Array<[string, string, string]> = [
    ['Before. Alpha beta gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta” gamma. After.'],
    ['Before. Alpha beta, gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta,” gamma. After.'],
    ['Before. Alpha beta; gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta”; gamma. After.'],
    ['Before. Alpha beta: gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta”: gamma. After.'],
    ['Before. Alpha beta — gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta” — gamma. After.'],
    ['Before. Alpha beta. Gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta.” Gamma. After.'],
    ['Before. Alpha beta?! Gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta?!” Gamma. After.'],
    ['Before. Alpha beta!? Gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta!?” Gamma. After.'],
    ['Before. Alpha beta…? Gamma. After.', 'Put quotations from alpha to beta.', 'Before. “Alpha beta…?” Gamma. After.'],
    ['Alpha beta gamma.', 'Put quotations from alpha to beta.', '“Alpha beta” gamma.'],
  ]
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `quotation-range-boundary-user-${index}`
    const chatId = `quotation-range-boundary-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quotation-range-boundary-${index}`, operationId: `quotation-range-boundary-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify({ draft, instructionTranscript, proposal }))
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, expected, `${draft} / ${instructionTranscript}`)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('closes every wrapper family at its attached punctuation', async () => {
  const cases: Array<[string, string, string]> = [
    ['Put quotations from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. “Alpha beta” gamma. After.'],
    ['Put quotation marks from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. “Alpha beta” gamma. After.'],
    ['Put double quotes from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. “Alpha beta” gamma. After.'],
    ['Put single quotes from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. ‘Alpha beta’ gamma. After.'],
    ['Put single quotation marks from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. ‘Alpha beta’ gamma. After.'],
    ['Put parens from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. (Alpha beta) gamma. After.'],
    ['Put parentheses from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. (Alpha beta) gamma. After.'],
    ['Put brackets from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. [Alpha beta] gamma. After.'],
    ['Put square brackets from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. [Alpha beta] gamma. After.'],
    ['Put curly braces from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. {Alpha beta} gamma. After.'],
    ['Put angle brackets from alpha to beta.', 'Before. Alpha beta gamma. After.', 'Before. <Alpha beta> gamma. After.'],
    ['Put parens from alpha to beta.', 'Before. Alpha beta?! Gamma. After.', 'Before. (Alpha beta?!) Gamma. After.'],
    ['Put single quotes from alpha to beta.', 'Before. Alpha beta. Gamma. After.', 'Before. ‘Alpha beta.’ Gamma. After.'],
    ['Put brackets from alpha to beta.', 'Before. Alpha beta, gamma. After.', 'Before. [Alpha beta,] gamma. After.'],
  ]
  for (const [index, [instructionTranscript, draft, expected]] of cases.entries()) {
    const userId = `quotation-family-boundary-user-${index}`
    const chatId = `quotation-family-boundary-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quotation-family-boundary-${index}`, operationId: `quotation-family-boundary-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify({ draft, instructionTranscript, proposal }))
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, expected, `${draft} / ${instructionTranscript}`)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('keeps a trailing comma with the range when nothing follows it', async () => {
  const userId = 'quotation-trailing-separator-user'
  const chatId = 'quotation-trailing-separator-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Before. Alpha beta,')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-trailing-separator', operationId: 'quotation-trailing-separator-op', chatId, expectedVersion: 1, instructionTranscript: 'Put quotations from alpha to beta.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'Before. “Alpha beta,”')
  assert.equal(generationRequests.length, 0)
})

test('wraps a multi-sentence quotation range once and includes attached punctuation', async () => {
  const instructions = ['Put quotations from alpha to omega.', 'Put quotations around alpha to omega.', 'Put quotations around alpha and omega.', 'Put quotations around everything from alpha through omega.', 'Put quotations around everything between alpha and omega.']
  for (const [index, instructionTranscript] of instructions.entries()) {
    const userId = `quotation-continuous-user-${index}`
    const chatId = `quotation-continuous-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'Before. Alpha begins. Another sentence. Omega?! After.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quotation-continuous-${index}`, operationId: `quotation-continuous-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response')
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, 'Before. “Alpha begins. Another sentence. Omega?!” After.')
    assert.equal(generationRequests.length, 0)
  }
})

test('quotation around an exact phrase containing and keeps it as one target', async () => {
  const userId = 'quotation-around-literal-and-user'
  const chatId = 'quotation-around-literal-and-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Before. Bread and butter, please. After.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-around-literal-and', operationId: 'quotation-around-literal-and-op', chatId, expectedVersion: 1, instructionTranscript: 'Put quotations around the phrase bread and butter.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'Before. “Bread and butter,” please. After.')
  assert.equal(generationRequests.length, 0)
})

test('quotation edit includes punctuation attached to both ends of a phrase', async () => {
  const userId = 'quotation-attached-both-user'
  const chatId = 'quotation-attached-both-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She said (hello?!), then left.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-attached-both', operationId: 'quotation-attached-both-op', chatId, expectedVersion: 1, instructionTranscript: 'Put quotations around the phrase hello.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
  if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, 'She said “(hello?!),” then left.')
  assert.equal(generationRequests.length, 0)
})

test('quotation around two quoted endpoints wraps the passage once', async () => {
  const instructions = [
    "Put quotations around 'alpha and beta' and 'omega'.",
    'Put quotations around “alpha and beta” and “omega”.',
    'Put quotations around "alpha and beta" and "omega".',
  ]
  for (const [index, instructionTranscript] of instructions.entries()) {
    const userId = `quotation-quoted-endpoints-user-${index}`
    const chatId = `quotation-quoted-endpoints-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'Before. Alpha and beta begin. Another sentence. Omega?! After.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quotation-quoted-endpoints-${index}`, operationId: `quotation-quoted-endpoints-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, 'Before. “Alpha and beta begin. Another sentence. Omega?!” After.')
    assert.equal(generationRequests.length, 0)
  }
})

test('quotes through a unique spoken ellipsis without a provider call', async () => {
  for (const [index, mark] of ['…', '...'].entries()) {
    const userId = `quotation-ellipsis-user-${index}`
    const chatId = `quotation-ellipsis-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, `Earlier. Well, I guess I am the genie, you rubbed the${mark} I stop.`)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `quotation-ellipsis-${index}`, operationId: `quotation-ellipsis-op-${index}`, chatId, expectedVersion: 1, instructionTranscript: 'put quotations from well, I guess, to the ellipsis.' }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response')
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, `Earlier. “Well, I guess I am the genie, you rubbed the${mark}” I stop.`)
    assert.equal(generationRequests.length, 0)
  }
})

test('matches quotation range endpoints across omitted punctuation without a provider', async () => {
  const userId = 'quotation-omitted-punctuation-user'
  const chatId = 'quotation-omitted-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier. Well, I guess I am the genie, you rubbed the… I stop.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-omitted-punctuation', operationId: 'quotation-omitted-punctuation-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from well I guess to the ellipsis.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'Earlier. “Well, I guess I am the genie, you rubbed the…” I stop.')
  assert.equal(generationRequests.length, 0)
})

test('uses a spoken comma to distinguish quotation starts with identical words', async () => {
  const userId = 'quotation-explicit-comma-user'
  const chatId = 'quotation-explicit-comma-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, "Well I can't really do that obviously. Well, I can't really do that, obviously…")
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-explicit-comma', operationId: 'quotation-explicit-comma-op', chatId, expectedVersion: 1, instructionTranscript: "put quotations from well comma I can't really do that comma obviously to the ellipsis." }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, "Well I can't really do that obviously. “Well, I can't really do that, obviously…”")
  assert.equal(generationRequests.length, 0)
})

test('ignores transcribed punctuation in edit targets unless punctuation was named', async () => {
  const userId = 'spoken-target-punctuation-intent-user'
  const chatId = 'spoken-target-punctuation-intent-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, "Well I can't really do that obviously. Well, I can't really do that, obviously.")
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'implicit-target-comma', operationId: 'implicit-target-comma-op', chatId, expectedVersion: 1, instructionTranscript: "Replace Well, I can't really do that, obviously with I decline." }, userId)
  const implicit = responses.at(-1)?.payload
  assert.notEqual(implicit?.type, 'edit.proposal.response')

  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'implicit-quotation-comma', operationId: 'implicit-quotation-comma-op', chatId, expectedVersion: 1, instructionTranscript: "Put quotations from Well, I can't really do that, obviously to the last sentence." }, userId)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')

  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'explicit-target-comma', operationId: 'explicit-target-comma-op', chatId, expectedVersion: 1, instructionTranscript: "Replace Well comma I can't really do that comma obviously with I decline." }, userId)
  const explicit = responses.at(-1)?.payload
  assert.equal(explicit?.type, 'edit.proposal.response')
  if (explicit?.type === 'edit.proposal.response')
    assert.equal(explicit.proposal.afterText, "Well I can't really do that obviously. I decline.")
})

test('keeps explicit and implicit punctuation intent separate in a compound instruction', async () => {
  const userId = 'compound-target-punctuation-intent-user'
  const chatId = 'compound-target-punctuation-intent-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Alpha beta. Alpha, beta. Gamma delta. Gamma, delta.')
  responses.length = 0
  editPlanResponse = { schemaVersion: 2, draftVersion: 1, explanation: 'Two replacements.', operations: [
    { id: 'first', type: 'replace', target: { exactText: 'Alpha, beta' }, text: 'One' },
    { id: 'second', type: 'replace', target: { exactText: 'Gamma, delta' }, text: 'Two' },
  ] }
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'compound-punctuation-intent', operationId: 'compound-punctuation-intent-op', chatId, expectedVersion: 1, instructionTranscript: 'Replace Alpha comma beta with One, then replace Gamma delta with Two.' }, userId)
  const result = responses.at(-1)?.payload
  assert.equal(result?.type, 'edit.proposal.response')
  if (result?.type === 'edit.proposal.response') {
    assert.equal(result.proposal.afterText, 'Alpha beta. One. Gamma delta. Gamma, delta.')
    assert.equal(result.proposal.failedCommand?.index, 2)
  }
})

test('does not guess when a punctuation-tolerant quotation start has multiple matches', async () => {
  const userId = 'quotation-ambiguous-omitted-punctuation-user'
  const chatId = 'quotation-ambiguous-omitted-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Well, I guess first. Well, I guess second…')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-ambiguous-omitted-punctuation', operationId: 'quotation-ambiguous-omitted-punctuation-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from well I guess to the ellipsis.' }, userId)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')
  assert.equal(generationRequests.length, 0)
})

test('opens a quotation at the sentence-initial copy of a repeated start phrase', async () => {
  const userId = 'quotation-sentence-start-user'
  const chatId = 'quotation-sentence-start-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'I remember the kiss we shared that night in the parking lot. Half a loaf. I still have half a loaf of bread left. I don’t know why I didn’t finish it. I guess I just wanted to savor it. It’s a good reminder of that Sunday morning with you.',
  )
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-sentence-start',
      operationId: 'quotation-sentence-start-op',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotations from half a loaf to morning with you.',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type === 'edit.proposal.response') {
    assert.equal(
      response.proposal.afterText,
      'I remember the kiss we shared that night in the parking lot. “Half a loaf. I still have half a loaf of bread left. I don’t know why I didn’t finish it. I guess I just wanted to savor it. It’s a good reminder of that Sunday morning with you.”',
    )
  }
  assert.equal(generationRequests.length, 0)
})

test('matches a quotation end phrase when the transcript omits punctuation', async () => {
  const userId = 'quotation-end-omitted-punctuation-user'
  const chatId = 'quotation-end-omitted-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'We said hello and then good, bye. Next.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-end-omitted-punctuation', operationId: 'quotation-end-omitted-punctuation-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from hello to good bye.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'We said “hello and then good, bye.” Next.')
  assert.equal(generationRequests.length, 0)
})

test('does not guess when a punctuation-tolerant quotation end is ambiguous', async () => {
  const userId = 'quotation-ambiguous-end-punctuation-user'
  const chatId = 'quotation-ambiguous-end-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'We said hello, then good, bye and good, bye again.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-ambiguous-end-punctuation', operationId: 'quotation-ambiguous-end-punctuation-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from hello to good bye.' }, userId)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')
  assert.equal(generationRequests.length, 0)
})

test('does not modify a draft when a spoken quotation endpoint is ambiguous', async () => {
  const userId = 'quotation-ambiguous-ellipsis-user'
  const chatId = 'quotation-ambiguous-ellipsis-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Well, I guess this… continues… and ends.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-ambiguous-ellipsis', operationId: 'quotation-ambiguous-ellipsis-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from well, I guess, to the ellipsis.' }, userId)
  const response = responses.at(-1)?.payload
  assert.notEqual(response?.type, 'edit.proposal.response')
  assert.equal(generationRequests.length, 0)
})

test('does not quote backwards when the punctuation endpoint precedes the range', async () => {
  const userId = 'quotation-earlier-ellipsis-user'
  const chatId = 'quotation-earlier-ellipsis-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'An earlier thought… Well, I guess that is all.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'quotation-earlier-ellipsis', operationId: 'quotation-earlier-ellipsis-op', chatId, expectedVersion: 1, instructionTranscript: 'put quotations from well, I guess, to the ellipsis.' }, userId)
  assert.notEqual(responses.at(-1)?.payload.type, 'edit.proposal.response')
  assert.equal(generationRequests.length, 0)
})

test('puts quotation marks around a spoken text range without a provider call', async () => {
  const userId = 'quotation-range-user'
  const chatId = 'quotation-range-chat'
  activeChatId = chatId
  const draft =
    "“Well, someone's got to do the planning around here, so I have to be practical while taking care of you.” I load the groceries in the small trunk of my sapphire blue Miata, then I open the passenger side door for her before walking over to the driver's seat. All right, dear, this is a fun ride, but not the most comfortable, just letting you know. Emphasis on fun."
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-range-interpret',
      operationId: 'quotation-range-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'put quotations from all right, dear, to emphasis on fun.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    `“Well, someone's got to do the planning around here, so I have to be practical while taking care of you.” I load the groceries in the small trunk of my sapphire blue Miata, then I open the passenger side door for her before walking over to the driver's seat. “All right, dear, this is a fun ride, but not the most comfortable, just letting you know. Emphasis on fun.”`,
  )
  assert.deepEqual(
    proposal.proposal.plan.operations.map((operation) => operation.type),
    ['insert_before', 'insert_after'],
  )
  assert.equal(generationRequests.length, 0)
})

test('does not guess a quotation endpoint when the phrase repeats', async () => {
  const userId = 'quotation-range-repeated-end-user'
  const chatId = 'quotation-range-repeated-end-chat'
  activeChatId = chatId
  const draft =
    "I set the grocery bags on the counter, and I'm already moving. I go to the cabinet to take out some plates that have been unused for some time, and take another bowl from it, and begin mixing the flour for pancakes. As I work, I carefully narrate the process. The batter begins to take shape as I mix in more ingredients such as eggs, sugar, and milk. It becomes a viscous and fluffy mix, and gradually becomes doughy. Yes, the syrup, I got the good kind. You see, most of the syrup you get from the store aren't real syrup. This is from Canada, real syrup."
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-range-repeated-end-interpret',
      operationId: 'quotation-range-repeated-end-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'put quotations from the sentence, Yes, the syrup to real syrup.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'app.error')
  assert.equal(generationRequests.length, 0)
})

test('quotes a range ending at a positional last sentence inside the paragraph', async () => {
  const userId = 'quotation-range-last-sentence-user'
  const chatId = 'quotation-range-last-sentence-chat'
  activeChatId = chatId
  const draft =
    "I mix the batter. Yes, the syrup, I got the good kind. You see, most of the syrup you get from the store aren't real syrup. This is from Canada, real syrup."
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-range-last-sentence-interpret',
      operationId: 'quotation-range-last-sentence-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotations from the phrase Yes, the syrup to the last sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    "I mix the batter. “Yes, the syrup, I got the good kind. You see, most of the syrup you get from the store aren't real syrup. This is from Canada, real syrup.”",
  )
  assert.deepEqual(
    proposal.proposal.plan.operations.map((operation) => operation.target),
    [{ exactText: 'Yes, the syrup', occurrence: 1, ignorePunctuationForMatch: true }, { sentenceFromEnd: 1 }],
  )
  assert.equal(generationRequests.length, 0)
})

test('supports single style and before-after quotation ranges', async () => {
  const userId = 'quotation-range-single-user'
  const chatId = 'quotation-range-single-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Intro sentence. Start here and end there. Tail.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-range-single-interpret',
      operationId: 'quotation-range-single-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'put single quotations before start here and after end there',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'Intro sentence. ‘Start here and end there.’ Tail.')
  }
})

test('inserts quotation marks around an exact sentence target', async () => {
  const userId = 'exact-sentence-quotation-user'
  const chatId = 'exact-sentence-quotation-chat'
  activeChatId = chatId
  const draft =
    '“Yeah, Round Midnight is a special tune. I play it, like you said, in all kinds of moods.” I pick up the paper cup and gulp down the coffee in one courageous move. Let out a long breath, the grimace returning fully. All right, this is some special coffee. Well, anyway, yeah, your whole discography.'
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0

  const cases = [
    [
      'Insert quotes before the sentence, All right, this is some special coffee.',
      draft.replace(
        'All right, this is some special coffee.',
        '“All right, this is some special coffee.',
      ),
    ],
    [
      'Insert a quotation mark after the sentence, All right, this is some special coffee.',
      draft.replace(
        'All right, this is some special coffee.',
        'All right, this is some special coffee.”',
      ),
    ],
    [
      'Put quotation marks around the sentence, All right, this is some special coffee.',
      draft.replace(
        'All right, this is some special coffee.',
        '“All right, this is some special coffee.”',
      ),
    ],
  ] as const
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `exact-sentence-quotation-interpret-${index}`,
        operationId: `exact-sentence-quotation-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type === 'edit.proposal.response') {
      assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('deletes a sentence identified by its spoken text', async () => {
  const userId = 'sentence-text-deletion-user'
  const chatId = 'sentence-text-deletion-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    "Well, someone's got to do the planning. End speech. I load the groceries. Begin speech. All right, dear.",
  )
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-text-deletion-interpret',
      operationId: 'sentence-text-deletion-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the sentence Begin speech.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    "Well, someone's got to do the planning. End speech. I load the groceries. All right, dear.",
  )
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('supports sentence-text deletion aliases and quoted targets', async () => {
  const userId = 'sentence-text-deletion-alias-user'
  const chatId = 'sentence-text-deletion-alias-chat'
  activeChatId = chatId
  const draft = 'First sentence. Begin speech. Last sentence.'
  const cases = [
    ['Delete the sentence that says Begin speech.', 'First sentence. Last sentence.'],
    ['Remove the sentence saying Begin speech.', 'First sentence. Last sentence.'],
    ['Erase the sentence, “Begin speech.”', 'First sentence. Last sentence.'],
    ['In paragraph 1, take off the sentence Begin speech.', 'First sentence. Last sentence.'],
  ] as const
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    await seedDraft(userId, `${chatId}-${index}`, draft)
    activeChatId = `${chatId}-${index}`
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `sentence-text-deletion-alias-interpret-${index}`,
        operationId: `sentence-text-deletion-alias-operation-${index}`,
        chatId: `${chatId}-${index}`,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type === 'edit.proposal.response') {
      assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    }
  }
})

test('deletes positional sentences across every alias and paragraph scope', async () => {
  const userId = 'sentence-deletion-alias-user'
  const chatId = 'sentence-deletion-alias-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First one. First two.\n\nSecond one. Second two. Second three.')
  responses.length = 0
  generationRequests.length = 0

  const cases = [
    [
      'In paragraph 2, delete the first sentence.',
      'First one. First two.\n\nSecond two. Second three.',
    ],
    [
      'Remove the second sentence in paragraph 2.',
      'First one. First two.\n\nSecond one. Second three.',
    ],
    [
      'Take off the final sentence of paragraph 2.',
      'First one. First two.\n\nSecond one. Second two.',
    ],
    ['Erase the last sentence.', 'First one. First two.\n\nSecond one. Second two.'],
    [
      'Please remove the second sentence in paragraph 2.',
      'First one. First two.\n\nSecond one. Second three.',
    ],
    ['Cut the first sentence.', 'First two.\n\nSecond one. Second two. Second three.'],
    [
      'Delete the penultimate sentence in paragraph 2.',
      'First one. First two.\n\nSecond one. Second three.',
    ],
  ] as const
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `sentence-deletion-alias-interpret-${index}`,
        operationId: `sentence-deletion-alias-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type === 'edit.proposal.response') {
      assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('deletes positional paragraphs without a provider interpretation', async () => {
  const userId = 'paragraph-deletion-position-user'
  const chatId = 'paragraph-deletion-position-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First.\n\nSecond.\n\nThird.')
  responses.length = 0
  generationRequests.length = 0

  const cases = [
    ['Delete the last paragraph.', 'First.\n\nSecond.'],
    ['Remove paragraph 2.', 'First.\n\nThird.'],
    ['Take off the penultimate paragraph.', 'First.\n\nThird.'],
    ['Erase the first paragraph.', 'Second.\n\nThird.'],
  ] as const
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `paragraph-deletion-position-interpret-${index}`,
        operationId: `paragraph-deletion-position-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type === 'edit.proposal.response') {
      assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('reviews and commits whole-paragraph deletion without leaving separator whitespace', async () => {
  const userId = 'delete-paragraph-user'
  const chatId = 'delete-paragraph-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the first paragraph.',
    operations: [{ id: 'delete-first-paragraph', type: 'delete', target: { paragraphOrdinal: 1 } }],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'delete-paragraph-interpret',
      operationId: 'delete-paragraph-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the first paragraph.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Second paragraph.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'delete-paragraph-confirm',
      operationId: 'delete-paragraph-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type !== 'edit.proposal.response') return
  assert.equal(committed.outcome, 'committed')
  assert.equal(committed.snapshot?.cleanText, 'Second paragraph.')
  assert.equal(committed.snapshot?.paragraphs.length, 1)
})

test('returns the authoritative snapshot when an edit proposal version becomes stale', async () => {
  const userId = 'stale-edit-proposal-user'
  const chatId = 'stale-edit-proposal-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the first paragraph.',
    operations: [{ id: 'stale-delete-first', type: 'delete', target: { paragraphOrdinal: 1 } }],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'stale-edit-interpret',
      operationId: 'stale-edit-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the first paragraph.',
    },
    userId,
  )
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: 'stale-edit-manual-mutation',
      operationId: 'stale-edit-manual-operation',
      chatId,
      expectedVersion: 1,
      editGroupId: 'stale-edit-manual-group',
      cleanText: 'First paragraph revised.\n\nSecond paragraph.',
    },
    userId,
  )
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'stale-edit-confirm',
      operationId: 'stale-edit-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )

  const expired = responses.at(-1)?.payload
  assert.equal(expired?.type, 'app.error')
  if (expired?.type !== 'app.error') return
  assert.equal(expired.code, 'EDIT_PROPOSAL_EXPIRED')
  assert.match(expired.message, /advanced to version 2/)
  assert.equal(expired.snapshot?.draftVersion, 2)
  assert.equal(expired.snapshot?.cleanText, 'First paragraph revised.\n\nSecond paragraph.')
})

test('reviews and commits a word move through the structured edit pipeline', async () => {
  const userId = 'inline-move-user'
  const chatId = 'inline-move-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'The status is pending but nearly approved.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Move the requested word before its destination.',
    operations: [
      {
        id: 'move-approved',
        type: 'move_before',
        target: { paragraphOrdinal: 1, exactText: 'approved' },
        destination: { paragraphOrdinal: 1, exactText: 'pending' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'inline-move-interpret',
      operationId: 'inline-move-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Move approved before pending.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.outcome, 'review')
  assert.equal(proposal.proposal.beforeText, 'The status is pending but nearly approved.')
  assert.equal(proposal.proposal.afterText, 'The status is approved pending but nearly.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'inline-move-confirm',
      operationId: 'inline-move-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type === 'edit.proposal.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(committed.snapshot?.cleanText, 'The status is approved pending but nearly.')
    assert.equal(committed.snapshot?.history.at(-1)?.kind, 'automated-edit')
  }
})

test('reviews and commits a punctuation target resolved relative to a phrase', async () => {
  const userId = 'punctuation-target-user'
  const chatId = 'punctuation-target-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She said “this is very good”, and smiled.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the quote after the requested phrase.',
    operations: [
      {
        id: 'replace-relative-quote',
        type: 'replace',
        target: {
          punctuation: 'quote',
          relativePosition: 'after',
          relativeToText: 'this is very good',
        },
        text: '!',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'punctuation-target-interpret',
      operationId: 'punctuation-target-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace the quote after the phrase this is very good with an exclamation mark.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.outcome, 'review')
  assert.equal(proposal.proposal.afterText, 'She said “this is very good! and smiled.')

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'punctuation-target-confirm',
      operationId: 'punctuation-target-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type === 'edit.proposal.response') {
    assert.equal(committed.outcome, 'committed')
    assert.equal(committed.snapshot?.cleanText, 'She said “this is very good! and smiled.')
  }
})

test('deletes the named punctuation attached to a repeated anchor phrase', async () => {
  const userId = 'punctuation-anchor-user'
  const chatId = 'punctuation-anchor-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'Can I take out a package of bacon and sausage? Before I answer, "we also have bacon and sausage, so I feed you nice."',
  )
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the question mark after bacon and sausage.',
    operations: [
      {
        id: 'delete-question-mark',
        type: 'delete',
        target: { punctuation: 'question_mark', relativePosition: 'after', relativeToText: 'bacon and sausage' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'punctuation-anchor-interpret',
      operationId: 'punctuation-anchor-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the question mark after bacon and sausage.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(
      proposal.proposal.afterText,
      'Can I take out a package of bacon and sausage Before I answer, "we also have bacon and sausage, so I feed you nice."',
    )
  }
})

test('deletes a named punctuation mark relative to a spoken word anchor without a provider', async () => {
  const userId = 'punctuation-word-anchor-user'
  const chatId = 'punctuation-word-anchor-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'I take out a package of bacon and sausage? Before I answer, "we also have bacon and sausage, so I feed you nice."',
  )
  const cases: ReadonlyArray<readonly [string, string]> = [
    [
      'Delete the question mark after the word sausage.',
      'I take out a package of bacon and sausage Before I answer, "we also have bacon and sausage, so I feed you nice."',
    ],
    [
      'In paragraph 1, delete the question mark after the word sausage.',
      'I take out a package of bacon and sausage Before I answer, "we also have bacon and sausage, so I feed you nice."',
    ],
    [
      'Replace the question mark after the word sausage with a comma.',
      'I take out a package of bacon and sausage, before I answer, "we also have bacon and sausage, so I feed you nice."',
    ],
    [
      'Replace the question mark after the word sausage with nothing.',
      'I take out a package of bacon and sausage Before I answer, "we also have bacon and sausage, so I feed you nice."',
    ],
  ]
  for (const [index, [instructionTranscript, afterText]] of cases.entries()) {
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `punctuation-word-anchor-${index}`,
        operationId: `punctuation-word-anchor-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instructionTranscript)
    if (response?.type === 'edit.proposal.response') {
      assert.equal(response.proposal.afterText, afterText, instructionTranscript)
    }
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('resolves “last” punctuation from the end even when the model counts incorrectly', async () => {
  const userId = 'last-punctuation-user'
  const chatId = 'last-punctuation-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'I nod at Toggard and consider the offer. “Yes, we will take the inn. We will stay away for now. We are not ready to confront them”.',
  )
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the last period in the paragraph.',
    operations: [
      {
        id: 'delete-last-period',
        type: 'delete',
        target: { paragraphOrdinal: 1, punctuation: 'period', occurrence: 3 },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'last-punctuation-interpret',
      operationId: 'last-punctuation-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the last period of this paragraph.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'I nod at Toggard and consider the offer. “Yes, we will take the inn. We will stay away for now. We are not ready to confront them”',
  )
  assert.equal(proposal.proposal.plan.operations[0]?.target.occurrence, undefined)
  assert.equal(proposal.proposal.plan.operations[0]?.target.occurrenceFromEnd, 1)
})

test('removes terminal punctuation when a short sentence is deleted', async () => {
  const userId = 'short-sentence-delete-user'
  const chatId = 'short-sentence-delete-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Enough! We should continue.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the short sentence.',
    operations: [
      {
        id: 'delete-short-sentence',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'Enough' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'short-sentence-delete-interpret',
      operationId: 'short-sentence-delete-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the sentence Enough.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'We should continue.')
  assert.equal(proposal.proposal.plan.operations[0]?.includeTrailingPunctuation, true)
})

test('relocates terminal punctuation with an explicitly targeted short sentence', async () => {
  const userId = 'short-sentence-move-user'
  const chatId = 'short-sentence-move-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Enough! Continue now.\n\nLater.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Move the short sentence after Later.',
    operations: [
      {
        id: 'move-short-sentence',
        type: 'move_after',
        target: { paragraphOrdinal: 1, exactText: 'Enough' },
        destination: { paragraphOrdinal: 2, exactText: 'Later.' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'short-sentence-move-interpret',
      operationId: 'short-sentence-move-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Relocate the sentence Enough after the sentence Later.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Continue now.\n\nLater. Enough!')
  assert.equal(proposal.proposal.plan.operations[0]?.includeTrailingPunctuation, true)
})

test('uses chat references for newly dictated edit text without changing the draft target', async () => {
  const userId = 'edit-reference-user'
  const chatId = 'edit-reference-chat'
  activeChatId = chatId
  chatMessages = [
    {
      role: 'assistant',
      content: 'Willum notched the reckoning into his tally-stick as he spoke.',
    },
  ]
  await seedDraft(userId, chatId, 'As Willie leaves with the lamp, we stay at the table.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace Willie with the dictated name.',
    operations: [
      {
        id: 'replace-name-from-context',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Willie' },
        text: 'Willem',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-reference-interpret',
      operationId: 'edit-reference-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace Willie with Willem.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'As Willum leaves with the lamp, we stay at the table.')
  assert.equal(proposal.proposal.plan.operations[0]?.target.exactText, 'Willie')
  assert.equal(proposal.proposal.plan.operations[0]?.text, 'Willum')

  assert.equal(generationRequests.length, 0)
})

test('keeps explicit edit spelling authoritative over a similar chat reference', async () => {
  const userId = 'edit-reference-spelling-user'
  const chatId = 'edit-reference-spelling-chat'
  activeChatId = chatId
  chatMessages = [
    {
      role: 'assistant',
      content: 'Willum notched the reckoning into his tally-stick as he spoke.',
    },
  ]
  await seedDraft(userId, chatId, 'The traveler arrives.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the traveler with the explicitly spelled name.',
    operations: [
      {
        id: 'replace-explicit-name',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'traveler' },
        text: 'Willie',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-reference-spelling-interpret',
      operationId: 'edit-reference-spelling-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace traveler with W-I-L-L-I-E, Willie.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'The Willie arrives.')
    assert.equal(proposal.proposal.plan.operations[0]?.text, 'Willie')
  }
})

test('replaces one exact word deterministically when the edit model returns no plan', async () => {
  const userId = 'deterministic-simple-replacement-user'
  const chatId = 'deterministic-simple-replacement-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'He leaned closer. “The engine needs repair,” she muttered.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = null

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-simple-replacement-interpret',
      operationId: 'deterministic-simple-replacement-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace muttered with needs you.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'He leaned closer. “The engine needs repair,” she needs you.',
  )
  assert.deepEqual(proposal.proposal.plan.operations[0]?.target, { exactText: 'muttered' })
  assert.equal(proposal.proposal.plan.operations[0]?.text, 'needs you')
  assert.equal(
    generationRequests.some(
      (request) =>
        JSON.parse(request.messages?.at(-1)?.content ?? '{}').task ===
        'Interpret this edit instruction against the numbered draft.',
    ),
    false,
  )
})

test('inserts deterministically after a sentence label with punctuation-insensitive targeting', async () => {
  const userId = 'deterministic-inline-insertion-user'
  const chatId = 'deterministic-inline-insertion-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She answered, “So, yeah.”')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = null

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-inline-insertion-interpret',
      operationId: 'deterministic-inline-insertion-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Insert after the sentence so yeah, with Are you clocking out soon?',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'She answered, “So, yeah.” Are you clocking out soon?')
  assert.deepEqual(proposal.proposal.plan.operations[0]?.target, { exactText: 'so yeah' })
  assert.equal(proposal.proposal.plan.operations[0]?.text, 'Are you clocking out soon?')
})

test('replacement with delimiter does not split a draft target at an earlier to or for', async () => {
  const cases = [
    ["I’m off to the launder.", "Replace the phrase I'm off to the launder with I'm off now.", "I'm off now."],
    ['We wait for the train.', 'Replace the phrase wait for the train with depart now.', 'We depart now.'],
  ] as const
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `replace-delimiter-user-${index}`
    const chatId = `replace-delimiter-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: `replace-delimiter-${index}`, operationId: `replace-delimiter-op-${index}`, chatId, expectedVersion: 1, instructionTranscript }, userId)
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', JSON.stringify(proposal))
    if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, expected)
    assert.equal(generationRequests.filter((request) => request.messages?.some((message: { content?: string }) => message.content?.includes('Convert the spoken editing instruction'))).length, 0)
  }
})

test('removes an unquoted phrase label from deterministic replacement text', async () => {
  const userId = 'deterministic-phrase-label-user'
  const chatId = 'deterministic-phrase-label-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She pauses, then my voice mutters.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = null

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-phrase-label-interpret',
      operationId: 'deterministic-phrase-label-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace the phrase My voice mutters with the phrase My voice needs you.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'She pauses, then my voice needs you.')
  assert.equal(proposal.proposal.plan.operations[0]?.text, 'My voice needs you')
  assert.equal(generationRequests.length, 0)
})

test('preserves a phrase label when it is inside quoted replacement text', async () => {
  const userId = 'deterministic-literal-phrase-label-user'
  const chatId = 'deterministic-literal-phrase-label-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Use placeholder here.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-literal-phrase-label-interpret',
      operationId: 'deterministic-literal-phrase-label-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace placeholder with “the phrase needs you”.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'Use the phrase needs you here.')
  }
})

test('falls back to one fuzzy draft target when the provider compounds a split phrase', async () => {
  const userId = 'fuzzy-target-user'
  const chatId = 'fuzzy-target-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'I look at her long body stretched out on bare feet. Mao let her in return and step off the bed.',
  )
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the provider-compounded phrase using its unique fuzzy match.',
    operations: [
      {
        id: 'replace-fuzzy-phrase',
        type: 'replace',
        target: { exactText: 'mouthlet' },
        text: 'I smile at',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'fuzzy-target-interpret',
      operationId: 'fuzzy-target-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace the phrase mouthlet with I smile at.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(
      proposal.proposal.afterText,
      'I look at her long body stretched out on bare feet. I smile at her in return and step off the bed.',
    )
    assert.equal(proposal.proposal.operations[0]?.beforeText, 'Mao let')
  }
})

test('replaces a positional sentence without a provider interpretation', async () => {
  const userId = 'sentence-replacement-user'
  const chatId = 'sentence-replacement-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'First sentence. Second sentence. So, I guess you can name your price and speech.',
  )
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-replacement-interpret',
      operationId: 'sentence-replacement-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace the last sentence with, so I guess you can name your price now.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'First sentence. Second sentence. So I guess you can name your price now.',
  )
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('replaces a positional sentence scoped to a paragraph', async () => {
  const userId = 'scoped-sentence-replacement-user'
  const chatId = 'scoped-sentence-replacement-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'First paragraph. Still first.\n\nSecond paragraph. Last one here.',
  )
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'scoped-sentence-replacement-interpret',
      operationId: 'scoped-sentence-replacement-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'In paragraph 2, replace the first sentence with Hello there.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'First paragraph. Still first.\n\nHello there. Last one here.',
  )
})

test('keeps beginning and end insertions inside the targeted paragraph', async () => {
  const userId = 'paragraph-boundary-user'
  const chatId = 'paragraph-boundary-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Starting right, not starting over.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Put quotation marks around the paragraph.',
    operations: [
      {
        id: 'opening-quote',
        type: 'insert_before',
        target: { paragraphOrdinal: 1 },
        text: '"',
      },
      {
        id: 'closing-quote',
        type: 'insert_after',
        target: { paragraphOrdinal: 1 },
        text: '"',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'paragraph-boundary-interpret',
      operationId: 'paragraph-boundary-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotes at the beginning and the end of this paragraph.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, '"Starting right, not starting over."')
    assert.deepEqual(
      response.proposal.plan.operations.map((operation) => operation.type),
      ['prepend', 'append'],
    )
  }
})

test('normalizes before-beginning and after-end paragraph insertions to inline boundaries', async () => {
  const cases = [
    {
      name: 'before-beginning',
      instruction: 'Insert before the beginning of the second paragraph: New sentence.',
      operation: {
        id: 'before-beginning',
        type: 'insert_before' as const,
        target: { paragraphOrdinal: 2 },
        text: 'New sentence.',
      },
      expected: 'First paragraph.\n\nNew sentence. Second paragraph.',
      normalizedType: 'prepend',
    },
    {
      name: 'after-end',
      instruction: 'Insert after the end of the first paragraph: New sentence.',
      operation: {
        id: 'after-end',
        type: 'insert_after' as const,
        target: { paragraphOrdinal: 1 },
        text: 'New sentence.',
      },
      expected: 'First paragraph. New sentence.\n\nSecond paragraph.',
      normalizedType: 'append',
    },
    {
      name: 'before-paragraph-without-explicit-new-paragraph',
      instruction: 'Insert before the second paragraph: New sentence.',
      operation: {
        id: 'before-paragraph-inline',
        type: 'insert_before' as const,
        target: { paragraphOrdinal: 2 },
        text: 'New sentence.',
      },
      expected: 'First paragraph.\n\nNew sentence. Second paragraph.',
      normalizedType: 'prepend',
    },
    {
      name: 'after-paragraph-without-explicit-new-paragraph',
      instruction: 'Insert after the first paragraph: New sentence.',
      operation: {
        id: 'after-paragraph-inline',
        type: 'insert_after' as const,
        target: { paragraphOrdinal: 1 },
        text: 'New sentence.',
      },
      expected: 'First paragraph. New sentence.\n\nSecond paragraph.',
      normalizedType: 'append',
    },
  ]

  for (const [index, testCase] of cases.entries()) {
    const userId = `paragraph-inline-boundary-user-${index}`
    const chatId = `paragraph-inline-boundary-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.')
    responses.length = 0
    editPlanResponse = {
      schemaVersion: 2,
      draftVersion: 1,
      explanation: 'Insert at the requested boundary within the paragraph.',
      operations: [testCase.operation],
    }

    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `paragraph-inline-boundary-interpret-${index}`,
        operationId: `paragraph-inline-boundary-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript: testCase.instruction,
      },
      userId,
    )

    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', testCase.name)
    if (response?.type !== 'edit.proposal.response') continue
    assert.equal(response.proposal.afterText, testCase.expected, testCase.name)
    assert.equal(response.proposal.plan.operations[0]?.type, testCase.normalizedType, testCase.name)
  }
})

test('creates a paragraph only when paragraph insertion is explicit', async () => {
  const userId = 'explicit-paragraph-insertion-user'
  const chatId = 'explicit-paragraph-insertion-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Insert the requested new paragraph.',
    operations: [
      {
        id: 'explicit-paragraph-before',
        type: 'insert_before',
        target: { paragraphOrdinal: 2 },
        text: 'Inserted paragraph.',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'explicit-paragraph-insertion-interpret',
      operationId: 'explicit-paragraph-insertion-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Insert a paragraph before the second paragraph: Inserted paragraph.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(
    response.proposal.afterText,
    'First paragraph.\n\nInserted paragraph.\n\nSecond paragraph.',
  )
  assert.equal(response.proposal.plan.operations[0]?.type, 'insert_before')
})

test('puts one pair of quotations around a numbered paragraph instead of each sentence', async () => {
  const userId = 'deterministic-paragraph-quotation-user'
  const chatId = 'deterministic-paragraph-quotation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Second sentence. Third sentence.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-paragraph-quotation-interpret',
      operationId: 'deterministic-paragraph-quotation-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotations around the paragraph 1.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, '“First sentence. Second sentence. Third sentence.”')
    assert.deepEqual(
      response.proposal.plan.operations.map((operation) => operation.type),
      ['prepend', 'append'],
    )
  }
  assert.equal(generationRequests.length, 0)
})

test('wraps the draft in each wrapper family via paragraph commands', async () => {
  const userId = 'paragraph-wrapper-user'
  const chatId = 'paragraph-wrapper-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph text.')
  responses.length = 0
  generationRequests.length = 0

  const cases: ReadonlyArray<readonly [string, string]> = [
    ['Put single quotes around the first paragraph.', '‘First paragraph text.’'],
    ['Put single quotation marks around the first paragraph.', '‘First paragraph text.’'],
    ['Put parens around the first paragraph.', '(First paragraph text.)'],
    ['Put parentheses around the first paragraph.', '(First paragraph text.)'],
    ['Put brackets around the first paragraph.', '[First paragraph text.]'],
    ['Put square brackets around the first paragraph.', '[First paragraph text.]'],
    ['Put curly braces around the first paragraph.', '{First paragraph text.}'],
    ['Put curly brackets around the first paragraph.', '{First paragraph text.}'],
    ['Put braces around the first paragraph.', '{First paragraph text.}'],
    ['Put angle brackets around the first paragraph.', '<First paragraph text.>'],
    ['Put angle brackets around the last paragraph.', '<First paragraph text.>'],
  ]
  for (const [index, [instructionTranscript, afterText]] of cases.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `paragraph-wrapper-interpret-${index}`,
        operationId: `paragraph-wrapper-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instructionTranscript)
    if (response?.type === 'edit.proposal.response') {
      assert.equal(response.proposal.afterText, afterText, instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('wraps a range of text in each wrapper family', async () => {
  const userId = 'range-wrapper-user'
  const chatId = 'range-wrapper-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Hello there. Start here and end there. End of story.')
  responses.length = 0
  generationRequests.length = 0

  const cases: Array<readonly [string, string]> = [
    ['Put single quotes from Start here to end there.', 'Hello there. ‘Start here and end there.’ End of story.'],
    ['Put parens from Start here to end there.', 'Hello there. (Start here and end there.) End of story.'],
    ['Put brackets from Start here to end there.', 'Hello there. [Start here and end there.] End of story.'],
    ['Put curly braces from Start here to end there.', 'Hello there. {Start here and end there.} End of story.'],
    ['Put angle brackets from Start here to end there.', 'Hello there. <Start here and end there.> End of story.'],
    ['Put braces between Start here and end there.', 'Hello there. {Start here and end there.} End of story.'],
  ]
  for (const [index, [instructionTranscript, afterText]] of cases.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `range-wrapper-interpret-${index}`,
        operationId: `range-wrapper-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instructionTranscript)
    if (response?.type === 'edit.proposal.response') {
      assert.equal(response.proposal.afterText, afterText, instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('supports every alias and word order of the paragraph quotation command', async () => {
  const userId = 'paragraph-quotation-alias-user'
  const chatId = 'paragraph-quotation-alias-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph text.')
  responses.length = 0
  generationRequests.length = 0

  const instructions = [
    'Put quotations around the first paragraph.',
    'Put quotation marks around the first paragraph.',
    'Put quote marks around the first paragraph.',
    'Put quotes around the first paragraph.',
    'Place quotations around the first paragraph.',
    'Add quotes to the first paragraph.',
    'Surround the first paragraph with quotes.',
    'Wrap the first paragraph in quotation marks.',
    'Put the first paragraph in quotes.',
    'Quote the first paragraph.',
    'Put quote marks on the first paragraph.',
    'Put quotation marks before and after the first paragraph.',
    'Put quotation marks at the beginning and end of the first paragraph.',
  ]
  for (const [index, instructionTranscript] of instructions.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `paragraph-quotation-alias-interpret-${index}`,
        operationId: `paragraph-quotation-alias-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'edit.proposal.response', instructionTranscript)
    if (response?.type === 'edit.proposal.response') {
      assert.equal(response.proposal.afterText, '“First paragraph text.”', instructionTranscript)
    }
  }
  assert.equal(generationRequests.length, 0)
})

test('supports single-style paragraph quotations', async () => {
  const userId = 'paragraph-quotation-single-user'
  const chatId = 'paragraph-quotation-single-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph text.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'paragraph-quotation-single-interpret',
      operationId: 'paragraph-quotation-single-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put single quotation marks around the first paragraph.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, '‘First paragraph text.’')
  }
})

test('supports last and penultimate paragraph quotation positions', async () => {
  const userId = 'paragraph-quotation-position-user'
  const chatId = 'paragraph-quotation-position-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'paragraph-quotation-last-interpret',
      operationId: 'paragraph-quotation-last-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotes around the last paragraph.',
    },
    userId,
  )
  const last = responses.at(-1)?.payload
  assert.equal(last?.type, 'edit.proposal.response')
  if (last?.type === 'edit.proposal.response') {
    assert.equal(
      last.proposal.afterText,
      'First paragraph.\n\nSecond paragraph.\n\n“Third paragraph.”',
    )
  }

  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'paragraph-quotation-penultimate-interpret',
      operationId: 'paragraph-quotation-penultimate-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotes around the penultimate paragraph.',
    },
    userId,
  )
  const penultimate = responses.at(-1)?.payload
  assert.equal(penultimate?.type, 'edit.proposal.response')
  if (penultimate?.type === 'edit.proposal.response') {
    assert.equal(
      penultimate.proposal.afterText,
      'First paragraph.\n\n“Second paragraph.”\n\nThird paragraph.',
    )
  }
})

test('capitalizes append and insert-after text only after sentence-ending targets', async () => {
  const userId = 'after-insertion-casing-user'
  const chatId = 'after-insertion-casing-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First.\n\nSecond. End.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Preserve dictated casing in after-position insertions.',
    operations: [
      {
        id: 'append-lowercase',
        type: 'append',
        target: { paragraphOrdinal: 1 },
        text: 'continued',
      },
      {
        id: 'insert-after-lowercase',
        type: 'insert_after',
        target: { paragraphOrdinal: 2, exactText: 'Second.' },
        text: 'quietly',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'after-insertion-casing-interpret',
      operationId: 'after-insertion-casing-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Append continued to paragraph 1 and insert quietly after Second in paragraph 2.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.afterText, 'First. Continued\n\nSecond. Quietly End.')
})

test('preserves lowercase insertions after non-terminal punctuation', async () => {
  const userId = 'nonterminal-insertion-casing-user'
  const chatId = 'nonterminal-insertion-casing-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First,\n\nSecond —\n\nThird.\n\nFourth,')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Insert continuations after punctuation.',
    operations: [
      { id: 'comma-phrase', type: 'insert_after', target: { paragraphOrdinal: 1, exactText: 'First,' }, text: 'continued' },
      { id: 'dash-sentence', type: 'insert_after', target: { paragraphOrdinal: 2, exactText: 'Second —' }, text: 'continued here.' },
      { id: 'period-control', type: 'insert_after', target: { paragraphOrdinal: 3, exactText: 'Third.' }, text: 'continued' },
      { id: 'comma-append', type: 'append', target: { paragraphOrdinal: 4 }, text: 'continued' },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'nonterminal-insertion-casing-interpret',
      operationId: 'nonterminal-insertion-casing-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Insert the continuations after each target.',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.afterText, 'First, continued\n\nSecond — continued here.\n\nThird. Continued\n\nFourth, continued')
})

test('offers explicit choices for paragraph-resolvable ambiguity without mutating the draft', async () => {
  const userId = 'unsafe-edit-user'
  const chatId = 'unsafe-edit-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Same phrase.\n\nSame phrase.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Ambiguous replacement.',
    operations: [
      { id: 'ambiguous', type: 'replace', target: { exactText: 'Same phrase' }, text: 'Changed' },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'unsafe-edit-interpret',
      operationId: 'unsafe-edit-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace same phrase with changed.',
    },
    userId,
  )
  assert.equal(generationRequests.length, 0)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.candidates.response')
  if (response?.type !== 'edit.candidates.response') return
  assert.deepEqual(
    response.candidateSet.candidates.map(({ paragraphOrdinal }) => paragraphOrdinal),
    [1, 2],
  )
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.candidate.select.request',
      requestId: 'unsafe-edit-select',
      operationId: 'unsafe-edit-operation',
      chatId,
      expectedVersion: 1,
      candidateId: response.candidateSet.candidates[1]!.id,
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.beforeText, 'Same phrase.\n\nSame phrase.')
    assert.equal(proposal.proposal.afterText, 'Same phrase.\n\nChanged.')
    assert.equal(proposal.snapshot, undefined)
  }
})

test('applies the exact selected candidate when punctuation variants are ambiguous', async () => {
  const userId = 'punctuation-candidate-user'
  const chatId = 'punctuation-candidate-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Wait, here. Wait here.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'punctuation-candidate', operationId: 'punctuation-candidate-op', chatId, expectedVersion: 1, instructionTranscript: 'Replace wait here with stay.' }, userId)
  const choices = responses.at(-1)?.payload
  assert.equal(choices?.type, 'edit.candidates.response')
  if (choices?.type !== 'edit.candidates.response') return
  assert.equal(choices.candidateSet.candidates.length, 2)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.candidate.select.request', requestId: 'punctuation-candidate-select', operationId: 'punctuation-candidate-op', chatId, expectedVersion: 1, candidateId: choices.candidateSet.candidates[1]!.id }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') assert.equal(proposal.proposal.afterText, 'Wait, here. Stay.')
})

test('offers choices for multiple fuzzy sentence targets in one paragraph', async () => {
  const userId = 'fuzzy-candidate-user'
  const chatId = 'fuzzy-candidate-chat'
  activeChatId = chatId
  const draft =
    "Well, someone's got to do the planning around here. End speech. I load the groceries. Begin speech. All right, dear. Emphasis on fun. End speech."
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'fuzzy-candidate-interpret',
      operationId: 'fuzzy-candidate-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the sentence and speech.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.candidates.response')
  if (response?.type !== 'edit.candidates.response') return
  assert.equal(generationRequests.length, 0)
  assert.deepEqual(
    response.candidateSet.candidates.map(({ paragraphOrdinal }) => paragraphOrdinal),
    [1, 1],
  )
  assert.notEqual(
    response.candidateSet.candidates[0]?.preview,
    response.candidateSet.candidates[1]?.preview,
  )
  assert.equal(response.candidateSet.candidates[0]?.exactText, 'End speech')
  assert.equal(stored.has(`${userId}:edit-candidates-${encodeURIComponent(chatId)}.json`), true)

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.candidate.select.request',
      requestId: 'fuzzy-candidate-select',
      operationId: 'fuzzy-candidate-operation',
      chatId,
      expectedVersion: 1,
      candidateId: response.candidateSet.candidates[1]!.id,
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    "Well, someone's got to do the planning around here. End speech. I load the groceries. Begin speech. All right, dear. Emphasis on fun.",
  )

  // Selecting again must still work: the candidate context is persisted and is
  // not discarded when the first proposal is prepared.
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.candidate.select.request',
      requestId: 'fuzzy-candidate-select-retry',
      operationId: 'fuzzy-candidate-operation',
      chatId,
      expectedVersion: 1,
      candidateId: response.candidateSet.candidates[1]!.id,
    },
    userId,
  )
  const retried = responses.at(-1)?.payload
  assert.equal(retried?.type, 'edit.proposal.response')
  if (retried?.type === 'edit.proposal.response') {
    assert.equal(retried.proposal.afterText, proposal.proposal.afterText)
  }
})

test('interprets an explicit add-new-paragraph synonym deterministically', async () => {
  const userId = 'paragraph-insert-user'
  const chatId = 'paragraph-insert-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'paragraph-insert-interpret',
      operationId: 'paragraph-insert-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Add a new paragraph after paragraph 2 that says, The route has been approved.',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(
      response.proposal.afterText,
      'First paragraph.\n\nSecond paragraph.\n\nThe route has been approved.\n\nThird paragraph.',
    )
  }
  assert.equal(generationRequests.length, 0)
})

test('normalizes spoken punctuation only inside newly inserted edit content', async () => {
  const userId = 'edit-input-punctuation-user'
  const chatId = 'edit-input-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Placeholder.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the placeholder with the newly dictated content.',
    operations: [
      {
        id: 'replace-with-dictated-content',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Placeholder.' },
        text: 'First thought period new paragraph Second thought period',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-input-punctuation-interpret',
      operationId: 'edit-input-punctuation-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace Placeholder with First thought period new paragraph Second thought period.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'First thought.\n\nSecond thought.')
    assert.equal(response.proposal.plan.operations[0]?.target.exactText, 'Placeholder.')
  }
})

test('preserves natural punctuation words inside newly inserted edit content', async () => {
  const userId = 'edit-input-literal-user'
  const chatId = 'edit-input-literal-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First paragraph.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-input-literal-interpret',
      operationId: 'edit-input-literal-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Insert a new paragraph after paragraph 1 that says, The period of growth challenged everyone period',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(
      response.proposal.afterText,
      'First paragraph.\n\nThe period of growth challenged everyone.',
    )
  }
})

test('consumes the casing command before a provider-rendered uppercase possessive replacement', async () => {
  const userId = 'compact-possessive-cue-user'
  const chatId = 'compact-possessive-cue-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'She looks at Max’s book.')
  responses.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'compact-possessive-cue-interpret', operationId: 'compact-possessive-cue-operation',
    chatId, expectedVersion: 1,
    instructionTranscript: 'Replace maxes with capitalized MEG’s.',
  }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.afterText, 'She looks at Meg’s book.')
})

test('replaces a spoken possessive with a capitalized explicit spelling', async () => {
  const userId = 'spoken-possessive-edit-user'
  const chatId = 'spoken-possessive-edit-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Max’s book is here.')
  responses.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'spoken-possessive-interpret', operationId: 'spoken-possessive-operation',
    chatId, expectedVersion: 1,
    instructionTranscript: 'Replace Maxis with capitalized M-E-G-apostrophe-S.',
  }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.afterText, 'Meg’s book is here.')
})

test('learns explicit spelling from an approved edit but not from its proposal', async () => {
  const userId = 'edit-spelling-user'
  const chatId = 'edit-spelling-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'The project codename is Cesar.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply the explicitly spelled codename.',
    operations: [
      {
        id: 'spell-caesar',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Cesar' },
        text: 'Caesar',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'edit-spelling-interpret',
      operationId: 'edit-spelling-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace Cesar with C-A-E-S-A-R, Caesar.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.learningCandidates.some(({ canonical }) => canonical === 'Caesar'),
    true,
  )

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.load.request',
      requestId: 'glossary-before-edit-confirm',
    },
    userId,
  )
  const before = responses.at(-1)?.payload
  assert.equal(before?.type === 'phase4.state.response' && before.glossary.length, 0)

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'edit-spelling-confirm',
      operationId: 'edit-spelling-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type === 'edit.proposal.response') {
    assert.equal(committed.snapshot?.cleanText, 'The project codename is Caesar.')
    assert.equal(
      committed.glossaryLearned?.some(({ canonical }) => canonical === 'Caesar'),
      true,
    )
  }
})

test('uses authoritative explicit spelling instead of inserting the spelling cue', async () => {
  const userId = 'authoritative-edit-spelling-user'
  const chatId = 'authoritative-edit-spelling-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'The project codename is Kalora.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply the explicit spelling.',
    operations: [
      {
        id: 'spell-caelora',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Kalora' },
        text: 'C-A-E-L-O-R-A, Calora.',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'authoritative-edit-spelling-interpret',
      operationId: 'authoritative-edit-spelling-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'In paragraph 1, replace Calora with capitalized C-A-E-L-O-R-A, Calora.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'The project codename is Caelora.')
    assert.deepEqual(proposal.proposal.learningCandidates, [
      { canonical: 'Caelora', spokenVariant: 'C-A-E-L-O-R-A' },
    ])
  }
})

test('restores explicit casing after the edit interpreter collapses spelled letters', async () => {
  const userId = 'collapsed-edit-spelling-casing-user'
  const chatId = 'collapsed-edit-spelling-casing-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'I arrive Safeway on the cooley and begin browsing.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply the explicitly requested casing.',
    operations: [
      {
        id: 'capitalize-cooley',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'cooley' },
        text: 'COOLEY',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'collapsed-edit-spelling-casing-interpret',
      operationId: 'collapsed-edit-spelling-casing-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace cooley with capitalized C-O-O-L-E-Y.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'I arrive Safeway on the Cooley and begin browsing.')
  assert.equal(proposal.proposal.plan.operations[0]?.text, 'Cooley')
  assert.deepEqual(proposal.proposal.learningCandidates, [
    { canonical: 'Cooley', spokenVariant: 'C-O-O-L-E-Y' },
  ])
})

test('keeps apostrophe-s lowercase in capitalized explicit spelling during editing', async () => {
  const userId = 'possessive-edit-spelling-user'
  const chatId = 'possessive-edit-spelling-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Judy’s hair tightens around cats.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply the explicitly spelled possessive.',
    operations: [
      {
        id: 'spell-kats',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'cats' },
        text: "Kat'S",
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'possessive-edit-spelling-interpret',
      operationId: 'possessive-edit-spelling-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace cats with capitalized K-A-T-apostrophe-S.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Judy’s hair tightens around Kat’s.')
  assert.deepEqual(proposal.proposal.learningCandidates, [
    { canonical: 'Kat’s', spokenVariant: 'K-A-T’S' },
  ])
})

test('uses normal casing for unmodified explicit spelling in edit input', async () => {
  const userId = 'default-edit-spelling-casing-user'
  const chatId = 'default-edit-spelling-casing-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'The project codename is Kalora.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply the explicit spelling.',
    operations: [
      {
        id: 'spell-cooley',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Kalora' },
        text: 'COOLEY',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'default-edit-spelling-casing-interpret',
      operationId: 'default-edit-spelling-casing-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'In paragraph 1, replace Kalora with C-O-O-L-E-Y.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'The project codename is cooley.')
  assert.deepEqual(proposal.proposal.learningCandidates, [
    { canonical: 'cooley', spokenVariant: 'C-O-O-L-E-Y' },
  ])
})

test('preserves sentence casing when replacing an opening phrase', async () => {
  const userId = 'replacement-target-casing-user'
  const chatId = 'replacement-target-casing-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Opening phrase continues into the draft.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the opening phrase.',
    operations: [
      {
        id: 'replace-opening-phrase',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Opening phrase' },
        text: 'replacement words',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'replacement-target-casing-interpret',
      operationId: 'replacement-target-casing-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace Opening phrase with replacement words.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Replacement words continues into the draft.')
})

test('keeps command-looking words inside quoted replacement payloads literal', async () => {
  const userId = 'quoted-command-words-user'
  const chatId = 'quoted-command-words-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'I want to move. Stay here.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'quoted-command-words-interpret', operationId: 'quoted-command-words-operation',
    chatId, expectedVersion: 1,
    instructionTranscript: 'Replace the phrase “I want to move” with “I need to stay”.',
  }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.afterText, 'I need to stay. Stay here.')
  assert.equal(generationRequests.length, 0)
})

test('falls back for a compound instruction with an incomplete command', async () => {
  const userId = 'incomplete-compound-parser-user'
  const chatId = 'incomplete-compound-parser-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Quote, I am ready.')
  generationRequests.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'incomplete-compound-parser-interpret', operationId: 'incomplete-compound-parser-operation',
    chatId, expectedVersion: 1,
    instructionTranscript: 'Remove the phrase “Quote”, then insert the phrase “until”.',
  }, userId)
  assert.equal(generationRequests.length, 1)
})

test('parses quoted compound command arguments without a provider call', async () => {
  const userId = 'quoted-compound-parser-user'
  const chatId = 'quoted-compound-parser-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Quote, Don’t worry, dear. It is endearing, in fact.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION,
    type: 'edit.interpret.request',
    requestId: 'quoted-compound-parser-interpret',
    operationId: 'quoted-compound-parser-operation',
    chatId,
    expectedVersion: 1,
    instructionTranscript: 'Remove the phrase “Quote”, then put quotations from “Don’t worry” to “in fact”.',
  }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response', JSON.stringify(response))
  if (response?.type !== 'edit.proposal.response') return
  assert.equal(response.proposal.failedCommand, undefined)
  assert.equal(response.proposal.afterText, '“Don’t worry, dear. It is endearing, in fact.”')
  assert.equal(generationRequests.length, 0)
})

test('splits compound instructions into deterministic clauses without swallowing later commands', async () => {
  const userId = 'compound-clause-user'
  const chatId = 'compound-clause-chat'
  activeChatId = chatId
  const draft =
    'I slide the cooked pancake onto a plate with my spatula. You know, what you said about the real people. Now, do you wanna give it a try? I will show you how to tilt the pan. You just use the spatula. What do you say? End speech.'
  const cases: Array<readonly [string, string]> = [
    [
      'Remove the sentence and speech, and then put quotations from the phrase, you know to what do you say.',
      'I slide the cooked pancake onto a plate with my spatula. “You know, what you said about the real people. Now, do you wanna give it a try? I will show you how to tilt the pan. You just use the spatula. What do you say?”',
    ],
    [
      'Remove the sentence and speech, and then replace tilt with lift.',
      'I slide the cooked pancake onto a plate with my spatula. You know, what you said about the real people. Now, do you wanna give it a try? I will show you how to lift the pan. You just use the spatula. What do you say?',
    ],
  ]
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `compound-clause-interpret-${index}`,
        operationId: `compound-clause-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('removes adjacent and trailing sentences without leaving stray separators', async () => {
  const userId = 'sentence-separator-user'
  const chatId = 'sentence-separator-chat'
  activeChatId = chatId
  const draft = 'Alpha one. Beta two. Gamma three.\n\nDelta four. Epsilon five.'
  const cases: Array<readonly [string, string]> = [
    ['Remove the sentence Gamma three.', 'Alpha one. Beta two.\n\nDelta four. Epsilon five.'],
    [
      'Remove the sentence Beta two, and then remove the sentence Gamma three.',
      'Alpha one.\n\nDelta four. Epsilon five.',
    ],
    [
      'Replace Beta two with Second and delete the first sentence.',
      'Second. Gamma three.\n\nDelta four. Epsilon five.',
    ],
  ]
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `separator-interpret-${index}`,
        operationId: `separator-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('resolves a misheard “delete and speech” deterministically', async () => {
  const userId = 'delete-and-speech-user'
  const chatId = 'delete-and-speech-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Hello there. Second item. End speech.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'delete-and-speech-interpret',
      operationId: 'delete-and-speech-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete and speech.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'Hello there. Second item.')
  assert.equal(generationRequests.length, 0)
})

test('choosing a provider delete candidate removes the whole sentence and its period', async () => {
  const userId = 'provider-delete-candidate-user'
  const chatId = 'provider-delete-candidate-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Keep this. End speech. Middle line. End speech.')
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete end speech.',
    operations: [{ id: 'provider-delete', type: 'delete', target: { exactText: 'End speech' } }],
  }
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'provider-delete-candidate-interpret',
      operationId: 'provider-delete-candidate-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Take out the closing speech line.',
    },
    userId,
  )
  editPlanResponse = null
  const choice = responses.at(-1)?.payload
  assert.equal(choice?.type, 'edit.candidates.response')
  if (choice?.type !== 'edit.candidates.response') return
  const expected = ['Keep this. Middle line. End speech.', 'Keep this. End speech. Middle line.']
  for (const [index, candidate] of choice.candidateSet.candidates.entries()) {
    responses.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.candidate.select.request',
        requestId: `provider-delete-candidate-select-${index}`,
        operationId: 'provider-delete-candidate-operation',
        chatId,
        expectedVersion: 1,
        candidateId: candidate.id,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response')
    if (proposal?.type === 'edit.proposal.response')
      assert.equal(proposal.proposal.afterText, expected[index], `candidate ${index}`)
  }
})

test('asks for a choice without the provider when “delete and speech” matches twice', async () => {
  const userId = 'delete-and-speech-duplicate-user'
  const chatId = 'delete-and-speech-duplicate-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'End speech. Middle line. End speech.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'delete-and-speech-duplicate-interpret',
      operationId: 'delete-and-speech-duplicate-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete and speech.',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.candidates.response')
  assert.equal(generationRequests.length, 0)
})

test('every replace alias works deterministically with and without polite wording', async () => {
  const userId = 'replace-alias-user'
  const chatId = 'replace-alias-chat'
  activeChatId = chatId
  const draft = 'The status is pending. Second item.\n\nThird sentence here. Last one.'
  const approved = 'The status is approved. Second item.\n\nThird sentence here. Last one.'
  const cases: Array<readonly [string, string]> = [
    ['Replace pending with approved.', approved],
    ['Change pending to approved.', approved],
    ['Change pending into approved.', approved],
    ['Swap pending with approved.', approved],
    ['Swap pending for approved.', approved],
    ['Substitute pending with approved.', approved],
    ['Substitute pending for approved.', approved],
    ['Change ‘pending’ to ‘approved’ in paragraph 1.', approved],
    ['Please swap pending with approved.', approved],
    ['Replace pending with approved, please.', approved],
    [
      'Replace the first sentence with Hello there.',
      'Hello there. Second item.\n\nThird sentence here. Last one.',
    ],
    [
      'Substitute the third sentence with Fresh start.',
      'The status is pending. Second item.\n\nFresh start. Last one.',
    ],
    [
      'Change the last sentence to Done.',
      'The status is pending. Second item.\n\nThird sentence here. Done.',
    ],
    [
      'Swap the second sentence for New one.',
      'The status is pending. New one.\n\nThird sentence here. Last one.',
    ],
  ]
  for (const [index, [instructionTranscript, expected]] of cases.entries()) {
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `replace-alias-interpret-${index}`,
        operationId: `replace-alias-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('treats remove and trailing please exactly like delete', async () => {
  const userId = 'remove-alias-user'
  const chatId = 'remove-alias-chat'
  activeChatId = chatId
  const draft = 'First one. Very good. Last one.\n\nSecond two. Second three.'
  const instructions = [
    'Delete the sentence very good.',
    'Remove the sentence very good.',
    'Remove the sentence very good, please.',
    'Please remove the sentence very good.',
  ]
  const results: unknown[] = []
  for (const [index, instructionTranscript] of instructions.entries()) {
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `remove-alias-interpret-${index}`,
        operationId: `remove-alias-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response')
    if (proposal?.type !== 'edit.proposal.response') return
    results.push(proposal.proposal.afterText)
    assert.equal(generationRequests.length, 0)
  }
  assert.deepEqual(results, [
    'First one. Last one.\n\nSecond two. Second three.',
    'First one. Last one.\n\nSecond two. Second three.',
    'First one. Last one.\n\nSecond two. Second three.',
    'First one. Last one.\n\nSecond two. Second three.',
  ])
})

test('keeps grammar repairs from moving a quotation mark outside the paragraph', async () => {
  const userId = 'quotation-grammar-bound-user'
  const chatId = 'quotation-grammar-bound-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'quotation-grammar-bound-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  const draft =
    'I mix the batter. Yes, the syrup, I got the good kind. This is from Canada, real syrup.'
  await seedDraft(userId, chatId, draft)
  responses.length = 0
  grammarRepairResponse = {
    edits: [
      {
        segmentId: 'paragraph-1-segment-1',
        find: 'real syrup.',
        replace: 'real syrup.\n\n”',
        reason: 'Moved closing quotation mark.',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'quotation-grammar-bound-interpret',
      operationId: 'quotation-grammar-bound-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotations from the phrase Yes, the syrup to the last sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'I mix the batter. “Yes, the syrup, I got the good kind. This is from Canada, real syrup.”',
  )
})

test('partial sequential edits receive one final grammar check and commit as one undoable edit', async () => {
  const userId = 'partial-grammar-user'
  const chatId = 'partial-grammar-chat'
  activeChatId = chatId
  await dispatch({
    protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request',
    requestId: 'partial-grammar-settings',
    settings: { contextMessageCount: 5, contextualNormalizationEnabled: false,
      grammarRepairMode: 'always', normalizationConnectionId: null, normalizationModelOverride: '' },
  }, userId)
  await seedDraft(userId, chatId, 'Alpha beta gamma.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2, draftVersion: 1, explanation: 'Perform three edits.',
    operations: [
      { id: 'first', type: 'replace', target: { exactText: 'Alpha' }, text: 'Delta' },
      { id: 'missing', type: 'delete', target: { exactText: 'missing' } },
      { id: 'not-run', type: 'replace', target: { exactText: 'gamma' }, text: 'omega' },
    ],
  }
  grammarRepairResponse = { edits: [] }
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request',
    requestId: 'partial-grammar-interpret', operationId: 'partial-grammar-operation',
    chatId, expectedVersion: 1, instructionTranscript: 'Perform three edits.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Delta beta gamma.')
  assert.equal(proposal.proposal.failedCommand?.index, 2)
  assert.equal(generationRequests.filter((request) => {
    const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
    return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
  }).length, 1)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.confirm.request',
    requestId: 'partial-grammar-confirm', operationId: 'partial-grammar-operation',
    chatId, expectedVersion: 1 }, userId)
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type !== 'edit.proposal.response') return
  assert.equal(committed.snapshot?.cleanText, 'Delta beta gamma.')
  assert.equal(committed.snapshot?.canUndo, true)
})

test('applies and discloses an enabled conservative post-edit grammar repair', async () => {
  const userId = 'grammar-repair-user'
  const chatId = 'grammar-repair-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'grammar-repair-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(
    userId,
    chatId,
    'Earlier one. Earlier two. This is a narrow entrance. Later one. Later two.',
  )
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace narrow with unusual.',
    operations: [
      {
        id: 'replace-adjective',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'narrow' },
        text: 'unusual',
      },
    ],
  }
  grammarRepairResponse = {
    edits: [
      {
        segmentId: 'paragraph-1-segment-1',
        find: 'a unusual',
        replace: 'an unusual',
        reason: 'Changed “a” to “an” before “unusual”.',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'grammar-repair-interpret',
      operationId: 'grammar-repair-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace narrow with unusual.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'Earlier one. Earlier two. This is an unusual entrance. Later one. Later two.',
  )
  assert.deepEqual(proposal.proposal.grammarRepairChanges, [
    'Changed “a” to “an” before “unusual”.',
  ])
  const grammarRequest = generationRequests.find((request) => {
    const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
    return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
  })
  assert.ok(grammarRequest)
  const grammarInput = JSON.parse(grammarRequest.messages?.at(-1)?.content ?? '{}') as {
    segments?: Array<{ text?: string }>
  }
  assert.deepEqual(
    grammarInput.segments?.map((segment) => segment.text),
    ['Earlier two. This is a unusual entrance. Later one.'],
  )

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.confirm.request',
      requestId: 'grammar-repair-confirm',
      operationId: 'grammar-repair-operation',
      chatId,
      expectedVersion: 1,
    },
    userId,
  )
  const committed = responses.at(-1)?.payload
  assert.equal(committed?.type, 'edit.proposal.response')
  if (committed?.type !== 'edit.proposal.response') return
  assert.equal(committed.outcome, 'committed')
  assert.equal(
    committed.snapshot?.cleanText,
    'Earlier one. Earlier two. This is an unusual entrance. Later one. Later two.',
  )
})

test('falls back to the deterministic edit when grammar repair overreaches', async () => {
  const userId = 'unsafe-grammar-repair-user'
  const chatId = 'unsafe-grammar-repair-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'unsafe-grammar-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'This is a narrow entrance.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace narrow with accessible.',
    operations: [
      {
        id: 'replace-adjective-unsafely',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'narrow' },
        text: 'accessible',
      },
    ],
  }
  grammarRepairResponse = {
    edits: [
      {
        segmentId: 'paragraph-1-segment-1',
        find: 'This is an accessible entrance.',
        replace: 'A magnificent marble gateway welcomed every traveler into the transformed city.',
        reason: 'Rewrote the paragraph.',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'unsafe-grammar-interpret',
      operationId: 'unsafe-grammar-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace narrow with accessible.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'This is an accessible entrance.')
  assert.equal(proposal.proposal.grammarRepairChanges, undefined)
})

test('skips a routine mid-sentence grammar call in when-needed mode', async () => {
  const userId = 'conditional-grammar-repair-user'
  const chatId = 'conditional-grammar-repair-chat'
  activeChatId = chatId
  decisionsEnabled = true
  decisionProbability = 0.2
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'conditional-grammar-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'when_needed',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'This is a narrow entrance.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace narrow with wide.',
    operations: [
      {
        id: 'replace-routine-adjective',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'narrow' },
        text: 'wide',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'conditional-grammar-interpret',
      operationId: 'conditional-grammar-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace narrow with wide.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'This is a wide entrance.')
  assert.equal(
    decisionRequests.filter((request) =>
      Object.hasOwn((request as { questions?: object }).questions ?? {}, 'introducedGrammarError'),
    ).length,
    1,
  )
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    }).length,
    0,
  )
})

test('uses a high Jev probability to invoke bounded grammar repair', async () => {
  const userId = 'jev-gated-grammar-repair-user'
  const chatId = 'jev-gated-grammar-repair-chat'
  activeChatId = chatId
  decisionsEnabled = true
  decisionProbability = 0.9
  grammarRepairResponse = { edits: [] }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'jev-gated-grammar-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'when_needed',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'This is a narrow entrance.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'jev-gated-grammar-interpret',
      operationId: 'jev-gated-grammar-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace narrow with wide.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'This is a wide entrance.')
  assert.equal(
    decisionRequests.filter((request) =>
      Object.hasOwn((request as { questions?: object }).questions ?? {}, 'introducedGrammarError'),
    ).length,
    1,
  )
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    }).length,
    1,
  )
})

test('repairs a deterministic article artifact without a provider call', async () => {
  const userId = 'deterministic-grammar-repair-user'
  const chatId = 'deterministic-grammar-repair-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'deterministic-grammar-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'when_needed',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'This is a narrow entrance.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace narrow with accessible.',
    operations: [
      {
        id: 'replace-article-trigger',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'narrow' },
        text: 'accessible',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'deterministic-grammar-interpret',
      operationId: 'deterministic-grammar-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace narrow with accessible.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'This is an accessible entrance.')
  assert.equal(proposal.proposal.grammarRepairChanges, undefined)
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    }).length,
    0,
  )
})

test('does not treat a domain period as a sentence boundary during cleanup', async () => {
  const userId = 'domain-sentence-boundary-user'
  const chatId = 'domain-sentence-boundary-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Visit example.com for details.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'domain-sentence-boundary-interpret',
      operationId: 'domain-sentence-boundary-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace details with info.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Visit example.com for info.')
  assert.equal(generationRequests.length, 0)
})

test('rejects a provider casing change to a domain', async () => {
  const userId = 'grammar-domain-user'
  const chatId = 'grammar-domain-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'grammar-domain-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'Visit example.com for details.')
  responses.length = 0
  generationRequests.length = 0
  grammarRepairResponse = {
    edits: [
      {
        segmentId: 'paragraph-1-segment-1',
        find: 'example.com',
        replace: 'example.Com',
        reason: 'Capitalized the domain.',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'grammar-domain-interpret',
      operationId: 'grammar-domain-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace details with info.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Visit example.com for info.')
  assert.equal(proposal.proposal.grammarRepairChanges, undefined)
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    }).length,
    1,
  )
})

test('bounds candidate selection when the grammar provider ignores abort', async () => {
  const userId = 'candidate-selection-timeout-user'
  const chatId = 'candidate-selection-timeout-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'candidate-selection-timeout-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
        normalizationModelTimeoutSeconds: 5,
      },
    },
    userId,
  )
  await seedDraft(
    userId,
    chatId,
    'First sentence. End speech. Middle sentence. End speech. Last sentence.',
  )
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'candidate-selection-timeout-interpret',
      operationId: 'candidate-selection-timeout-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the sentence and speech.',
    },
    userId,
  )
  const candidates = responses.at(-1)?.payload
  assert.equal(candidates?.type, 'edit.candidates.response')
  if (candidates?.type !== 'edit.candidates.response') return

  grammarRepairHangs = true
  grammarRepairIgnoresAbort = true
  const startedAt = Date.now()
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.candidate.select.request',
      requestId: 'candidate-selection-timeout-select',
      operationId: 'candidate-selection-timeout-operation',
      chatId,
      expectedVersion: 1,
      candidateId: candidates.candidateSet.candidates[0]!.id,
    },
    userId,
  )
  const deadline = Date.now() + 6_000
  while (Date.now() < deadline && responses.at(-1)?.payload.type !== 'edit.proposal.response')
    await new Promise((resolve) => setTimeout(resolve, 100))
  const elapsed = Date.now() - startedAt
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  assert.ok(elapsed < 5_500, `selection took ${elapsed} ms`)
})

test('aborts an in-flight grammar request when the operation is cancelled', async () => {
  const userId = 'cancelled-grammar-repair-user'
  const chatId = 'cancelled-grammar-repair-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'cancelled-grammar-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'always',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'This is a unusual entrance.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace unusual with uncommon.',
    operations: [
      {
        id: 'replace-grammar-hang',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'unusual' },
        text: 'uncommon',
      },
    ],
  }
  grammarRepairHangs = true

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'cancelled-grammar-interpret',
      operationId: 'cancelled-grammar-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace unusual with uncommon.',
    },
    userId,
  )

  assert.ok(grammarRepairSignal)
  assert.equal(grammarRepairSignal.aborted, false)
  assert.equal(
    responses.some((response) => response.payload.type === 'edit.proposal.response'),
    false,
  )

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'app.operation.cancel',
      requestId: 'cancelled-grammar-cancel',
      targetRequestId: 'cancelled-grammar-interpret',
    },
    userId,
  )
  await settleAsyncWork()

  assert.equal(grammarRepairSignal.aborted, true)
  assert.equal(
    responses.some(
      (response) =>
        response.payload.type === 'edit.proposal.response' || response.payload.type === 'app.error',
    ),
    false,
  )
})

test('cleans local grammar after an edit even when provider repair is off', async () => {
  const userId = 'universal-cleanup-off-user'
  const chatId = 'universal-cleanup-off-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Earlier. This is a wide entrance.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'universal-cleanup-off-interpret',
      operationId: 'universal-cleanup-off-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace wide with accessible.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'Earlier. This is an accessible entrance.')
  assert.equal(proposal.proposal.grammarRepairChanges, undefined)
  assert.equal(generationRequests.length, 0)
})

test('keeps paired emphasis markers when the universal checker repairs a sentence boundary', async () => {
  const userId = 'emphasis-guard-user'
  const chatId = 'emphasis-guard-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, '*Maeve waits. It has been a long while.* A second sentence.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace second with third.',
    operations: [
      {
        id: 'replace-second',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'second' },
        text: 'third',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'emphasis-guard-interpret',
      operationId: 'emphasis-guard-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace second with third.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    '*Maeve waits. It has been a long while.* A third sentence.',
  )
  assert.equal(generationRequests.length, 0)
})

test('preserves a provider-returned three-period ellipsis in an edit', async () => {
  const userId = 'insert-ellipsis-user'
  const chatId = 'insert-ellipsis-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'You rubbed the I stop before I say it.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Insert an ellipsis after the phrase.',
    operations: [{ id: 'insert-ellipsis', type: 'insert_after', target: { exactText: 'rubbed the' }, text: '...' }],
  }
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'insert-ellipsis-request', operationId: 'insert-ellipsis-operation', chatId, expectedVersion: 1, instructionTranscript: 'Insert ellipsis at the end of the phrase rubbed the.' }, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'You rubbed the… I stop before I say it.')
  assert.ok(generationRequests.length > 0)
})

test('fixes errant punctuation and sentence casing left by an edit', async () => {
  const userId = 'universal-cleanup-punctuation-user'
  const chatId = 'universal-cleanup-punctuation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Second sentence.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Leave errant punctuation and casing for local cleanup.',
    operations: [
      {
        id: 'leave-errant-punctuation',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'Second sentence.' },
        text: 'second sentence.,',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'universal-cleanup-punctuation-interpret',
      operationId: 'universal-cleanup-punctuation-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace Second sentence with second sentence.,',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'First sentence. Second sentence.')
  assert.equal(generationRequests.length, 0)
})

test('removes an orphaned opening separator and capitalizes the remaining sentence locally', async () => {
  const userId = 'opening-phrase-cleanup-user'
  const chatId = 'opening-phrase-cleanup-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Digging a hole, it can disrupt the bugs living there.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the opening phrase.',
    operations: [
      {
        id: 'delete-opening-phrase',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'Digging a hole' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'opening-phrase-cleanup-interpret',
      operationId: 'opening-phrase-cleanup-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the phrase digging a hole.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'It can disrupt the bugs living there.')
  assert.equal(generationRequests.length, 0)
})

test('capitalizes a conjunction promoted to the sentence opening by phrase deletion', async () => {
  const userId = 'opening-conjunction-cleanup-user'
  const chatId = 'opening-conjunction-cleanup-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    "I will continue working on this project, and don't think I will slack off either.",
  )
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the opening phrase.',
    operations: [
      {
        id: 'delete-opening-clause-before-conjunction',
        type: 'delete',
        target: {
          paragraphOrdinal: 1,
          exactText: 'I will continue working on this project',
        },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'opening-conjunction-cleanup-interpret',
      operationId: 'opening-conjunction-cleanup-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Remove the phrase I will continue working on this project.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, "And don't think I will slack off either.")
  assert.equal(generationRequests.length, 0)
})

test('removes the duplicate trailing separator when deleting a delimited middle phrase', async () => {
  const userId = 'middle-phrase-cleanup-user'
  const chatId = 'middle-phrase-cleanup-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'And I say to the sergeant, beginning speech, I have two full sheaves here.',
  )
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Delete the comma-delimited middle phrase.',
    operations: [
      {
        id: 'delete-delimited-middle-phrase',
        type: 'delete',
        target: { paragraphOrdinal: 1, exactText: 'beginning speech' },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'middle-phrase-cleanup-interpret',
      operationId: 'middle-phrase-cleanup-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Delete the phrase beginning speech.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'And I say to the sergeant, I have two full sheaves here.',
  )
  assert.equal(generationRequests.length, 0)
})

test('does not clean sentences outside the edited sentence', async () => {
  const userId = 'universal-cleanup-scope-user'
  const chatId = 'universal-cleanup-scope-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'this one stays lower. This is a wide entrance.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'universal-cleanup-scope-interpret',
      operationId: 'universal-cleanup-scope-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace wide with accessible.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'this one stays lower. This is an accessible entrance.')
})

test('does not undo an explicit case command with sentence capitalization', async () => {
  const userId = 'universal-cleanup-case-user'
  const chatId = 'universal-cleanup-case-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Second sentence.')
  responses.length = 0
  generationRequests.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Lowercase the paragraph.',
    operations: [
      {
        id: 'lowercase-paragraph',
        type: 'case',
        caseMode: 'lowercase',
        target: { paragraphOrdinal: 1 },
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'universal-cleanup-case-interpret',
      operationId: 'universal-cleanup-case-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Lowercase paragraph 1.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'first sentence. second sentence.')
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    }).length,
    0,
  )
})

test('replaces with a qualified as in reference without a provider interpretation', async () => {
  const userId = 'qualified-reference-replacement-user'
  const chatId = 'qualified-reference-replacement-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, "So, I guess you can name your price. I'm in debt to you now.")
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'qualified-reference-replacement-interpret',
      operationId: 'qualified-reference-replacement-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace in debt with indebted, as in, you are indebted and therefore owe people money.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    "So, I guess you can name your price. I'm indebted to you now.",
  )
  assert.equal(proposal.proposal.operations[0]?.text, 'indebted')
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('matches an expanded contraction in a referenced edit target', async () => {
  const userId = 'contraction-reference-user'
  const chatId = 'contraction-reference-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    "I set the groceries down on the kitchen counter, and before turning on the light, we're viewing an apartment that is modest but well-kept, neat and clean, perhaps far too clean and neat for a man that she is used to.",
  )
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'contraction-reference-interpret',
      operationId: 'contraction-reference-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Replace the phrase We are viewing an apartment with reviewing an apartment, as in reviewing outfits.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(
    proposal.proposal.afterText,
    'I set the groceries down on the kitchen counter, and before turning on the light, reviewing an apartment that is modest but well-kept, neat and clean, perhaps far too clean and neat for a man that she is used to.',
  )
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('inserts a quotation mark at a sentence position without a provider interpretation', async () => {
  const userId = 'sentence-quotation-user'
  const chatId = 'sentence-quotation-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Last sentence.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-quotation-interpret',
      operationId: 'sentence-quotation-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Insert a quotation mark after the last sentence.',
    },
    userId,
  )

  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type !== 'edit.proposal.response') return
  assert.equal(proposal.proposal.afterText, 'First sentence. Last sentence.”')
  assert.equal(
    generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Interpret this edit instruction against the numbered draft.'
    }).length,
    0,
  )
})

test('inserts opening marks and paired quotation marks at sentence positions', async () => {
  const userId = 'sentence-quotation-shapes-user'
  const chatId = 'sentence-quotation-shapes-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'First sentence. Last sentence.')
  responses.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-quotation-before-interpret',
      operationId: 'sentence-quotation-before-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Insert an opening quotation mark before the first sentence.',
    },
    userId,
  )
  const before = responses.at(-1)?.payload
  assert.equal(before?.type, 'edit.proposal.response')
  if (before?.type === 'edit.proposal.response') {
    assert.equal(before.proposal.afterText, '“First sentence. Last sentence.')
  }

  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'sentence-quotation-around-interpret',
      operationId: 'sentence-quotation-around-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Put quotation marks around the last sentence.',
    },
    userId,
  )
  const around = responses.at(-1)?.payload
  assert.equal(around?.type, 'edit.proposal.response')
  if (around?.type === 'edit.proposal.response') {
    assert.equal(around.proposal.afterText, 'First sentence. “Last sentence.”')
  }
})

test('keeps a one-time explanatory reference out of replacement text and glossary learning', async () => {
  const userId = 'reference-edit-user'
  const chatId = 'reference-edit-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Please ask can the worker for help.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Use the Barbie reference only to disambiguate Ken.',
    operations: [
      {
        id: 'reference-ken',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'can the worker' },
        text: 'Ken the worker',
      },
    ],
  }
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'reference-edit-interpret',
      operationId: 'reference-edit-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'Where I said can the worker, I meant Ken the worker. Ken, as in Barbie and Ken.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response') {
    assert.equal(proposal.proposal.afterText, 'Please ask Ken the worker for help.')
    assert.equal(proposal.proposal.afterText.includes('Barbie'), false)
    assert.equal(proposal.proposal.learningCandidates.length, 0)
  }
})

test('recovers a referential homophone when speech-to-text collapses target and replacement', async () => {
  const userId = 'collapsed-reference-user'
  const chatId = 'collapsed-reference-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Please ask can the worker for help.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'collapsed-reference-interpret',
      operationId: 'collapsed-reference-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'In paragraph 1, replace Ken the worker with Ken the worker. Ken, as in Barbie and Ken, is only a reference for the name.',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'Please ask Ken the worker for help.')
    assert.equal(response.proposal.afterText.includes('Barbie'), false)
  }
  assert.equal(generationRequests.length, 0)
})

test('uses an active-draft name to canonicalize exact replacement casing', async () => {
  const userId = 'draft-reference-payload-user'
  const chatId = 'draft-reference-payload-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'I turned to Watt. I call out to watch.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'draft-reference-payload-interpret',
      operationId: 'draft-reference-payload-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace to watch with to watt.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'I turned to Watt. I call out to Watt.')
  }
  assert.equal(generationRequests.length, 0)
})

test('rejects an as in reference without an exact repetition or clear inflection', async () => {
  const userId = 'guarded-reference-user'
  const chatId = 'guarded-reference-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Please ask can the worker for help.')
  responses.length = 0
  generationRequests.length = 0

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'guarded-reference-interpret',
      operationId: 'guarded-reference-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        'In paragraph 1, replace Ken the worker with Ken the worker. Ken, as in the character from Barbie, is only a reference for the name.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'app.error')
  if (response?.type === 'app.error') assert.equal(response.code, 'EDIT_INTERPRETATION_FAILED')
  assert.equal(generationRequests.length, 1)
})

test('accepts a clear inflection after as in as an explanatory reference', async () => {
  const userId = 'inflected-reference-user'
  const chatId = 'inflected-reference-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'I feel the bucket quickly.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Replace the requested phrase and omit its explanatory reference.',
    operations: [
      {
        id: 'inflected-as-in-replacement',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'I feel' },
        text: 'I filled',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'inflected-reference-interpret',
      operationId: 'inflected-reference-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace I feel with I filled, as in filling something up.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'I filled the bucket quickly.')
    assert.equal(response.proposal.afterText.includes('as in'), false)
  }
})

test('removes qualified as in references from every text-bearing edit operation', async () => {
  const userId = 'all-edit-payload-references-user'
  const chatId = 'all-edit-payload-references-chat'
  activeChatId = chatId
  await seedDraft(
    userId,
    chatId,
    'Replace source.\n\nPrepend base.\n\nAppend base.\n\nInsert before base.\n\nInsert after base.',
  )
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Apply every requested phrase while omitting explanatory references.',
    operations: [
      {
        id: 'reference-replace',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'source' },
        text: 'filled, as in filling something up',
      },
      {
        id: 'reference-prepend',
        type: 'prepend',
        target: { paragraphOrdinal: 2 },
        text: "I nod, as in nodding one's head",
      },
      {
        id: 'reference-append',
        type: 'append',
        target: { paragraphOrdinal: 3 },
        text: 'I agree, as in agreeing to proceed',
      },
      {
        id: 'reference-insert-before',
        type: 'insert_before',
        target: { paragraphOrdinal: 4, exactText: 'before' },
        text: 'walk, as in walking',
      },
      {
        id: 'reference-insert-after',
        type: 'insert_after',
        target: { paragraphOrdinal: 5, exactText: 'after' },
        text: 'pause, as in pausing',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'all-edit-payload-references-interpret',
      operationId: 'all-edit-payload-references-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript:
        "Replace source with filled, as in filling something up; prepend I nod, as in nodding one's head; append I agree, as in agreeing to proceed; insert walk, as in walking, before before; and insert pause, as in pausing, after after.",
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(
      response.proposal.afterText,
      'Replace filled.\n\nI nod prepend base.\n\nAppend base. I agree\n\nInsert walk before base.\n\nInsert after pause base.',
    )
    assert.equal(response.proposal.afterText.includes('as in'), false)
  }
})

test('allows as in when it is explicit replacement text rather than a reference cue', async () => {
  const userId = 'literal-as-in-edit-user'
  const chatId = 'literal-as-in-edit-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'Use placeholder here.')
  responses.length = 0
  editPlanResponse = {
    schemaVersion: 2,
    draftVersion: 1,
    explanation: 'Insert the requested literal wording.',
    operations: [
      {
        id: 'literal-as-in-replacement',
        type: 'replace',
        target: { paragraphOrdinal: 1, exactText: 'placeholder' },
        text: 'as in the previous example',
      },
    ],
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'literal-as-in-edit-interpret',
      operationId: 'literal-as-in-edit-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace placeholder with as in the previous example.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response') {
    assert.equal(response.proposal.afterText, 'Use as in the previous example here.')
  }
})

test('rejects malformed messages without replying', async () => {
  await dispatch({ type: 'untrusted' }, 'malformed-user')
  assert.equal(responses.length, 0)
  assert.equal(warnings.length, 1)
})

test('defaults collapsed uppercase edit spellings to lowercase and honors an explicit casing cue', async () => {
  const cases: Array<readonly [string, string, string]> = [
    [
      'I slide the arrow into the sheath.',
      'Replace SHEATH with SHEAF.',
      'I slide the arrow into the sheaf.',
    ],
    [
      'I slide the arrow into the sheath.',
      'Replace sheath with sheaf.',
      'I slide the arrow into the sheaf.',
    ],
    ['She said erbold.', 'Replace ERBOLD with uppercase ERBOLD.', 'She said ERBOLD.'],
    ['She said erbold.', 'Replace ERBOLD with capitalized ERBOLD.', 'She said Erbold.'],
    ['She said ERBOLD.', 'Replace ERBOLD with lowercase ERBOLD.', 'She said erbold.'],
    ['She said erbold.', 'Replace ERBOLD with all caps ERBOLD.', 'She said ERBOLD.'],
  ]
  for (const [index, [draft, instructionTranscript, expected]] of cases.entries()) {
    const userId = `compact-edit-spelling-${index}`
    const chatId = `compact-edit-spelling-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `compact-edit-spelling-interpret-${index}`,
        operationId: `compact-edit-spelling-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', instructionTranscript)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(proposal.proposal.afterText, expected, instructionTranscript)
    assert.equal(generationRequests.length, 0, instructionTranscript)
  }
})

test('a learned glossary spelling does not keep a known proper noun lowercase', async () => {
  const cases: Array<readonly [string, string]> = [
    ['erbold', 'I turn towards E-R-B-O-L-D.'],
    ['erbold', 'I turn towards E.R.B.O.L.D.'],
    ['Erbold', 'I turn towards E.R.B.O.L.D.'],
  ]
  for (const [index, [canonical, rawTranscript]] of cases.entries()) {
    const userId = `learned-glossary-spelling-${index}`
    const chatId = `learned-glossary-spelling-chat-${index}`
    activeChatId = chatId
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'glossary.upsert.request',
        requestId: `learned-glossary-spelling-entry-${index}`,
        canonical,
        variants: ['E-R-B-O-L-D'],
        hint: '',
      },
      userId,
    )
    await seedDraft(userId, chatId, 'Turns towards Erbold.')
    responses.length = 0
    await dispatch(
      recordingAppendRequest(
        chatId,
        `learned-glossary-spelling-segment-${index}`,
        1,
        rawTranscript,
      ),
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response', `case ${index}`)
    if (response?.type !== 'transcript.normalization.response') return
    assert.equal(response.proposal.candidateText, 'I turn towards Erbold.', `case ${index}`)
  }
})

test('applies the strict casing words in a recording', async () => {
  const cases: Array<readonly [string, string]> = [
    ['I look to the capitalized white hawk.', 'I look to the White Hawk.'],
    ['I look to the lowercase white hawk.', 'I look to the white hawk.'],
    ['I look to the uppercase white hawk.', 'I look to the WHITE HAWK.'],
    ['I look to the all caps white hawk.', 'I look to the WHITE HAWK.'],
  ]
  for (const [index, [rawTranscript, expected]] of cases.entries()) {
    const userId = `recording-casing-${index}`
    const chatId = `recording-casing-chat-${index}`
    activeChatId = chatId
    await seedDraft(userId, chatId, 'Earlier')
    responses.length = 0
    await dispatch(
      recordingAppendRequest(chatId, `recording-casing-segment-${index}`, 1, rawTranscript),
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response', rawTranscript)
    if (response?.type !== 'transcript.normalization.response') return
    assert.equal(response.proposal.candidateText, expected, rawTranscript)
  }
})

test('a learned glossary spelling does not keep a known proper noun lowercase in an edit', async () => {
  const cases: Array<readonly [string, string]> = [
    ['erbold', 'Replace ERWIN with E-R-B-O-L-D.'],
    ['Erbold', 'Replace ERWIN with E.R.B.O.L.D.'],
  ]
  for (const [index, [canonical, instructionTranscript]] of cases.entries()) {
    const userId = `edit-learned-glossary-${index}`
    const chatId = `edit-learned-glossary-chat-${index}`
    activeChatId = chatId
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'glossary.upsert.request',
        requestId: `edit-learned-glossary-entry-${index}`,
        canonical,
        variants: ['E-R-B-O-L-D'],
        hint: '',
      },
      userId,
    )
    await seedDraft(userId, chatId, 'Turns towards Erbold. I turned towards erwin.')
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `edit-learned-glossary-interpret-${index}`,
        operationId: `edit-learned-glossary-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript,
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', `case ${index}`)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(
      proposal.proposal.afterText,
      'Turns towards Erbold. I turned towards Erbold.',
      `case ${index}`,
    )
    assert.equal(generationRequests.length, 0, `case ${index}`)
  }
})

test('restores a known proper noun after explicit spelling in an edit instruction', async () => {
  decisionsEnabled = true
  const cases: Array<
    readonly [string, Array<{ role: 'assistant' | 'user'; content: string }>, string]
  > = [
    [
      'Turns towards Erbold. I turned towards erwin.',
      [],
      'Turns towards Erbold. I turned towards Erbold.',
    ],
    [
      'Earlier. I turned towards erwin.',
      [{ role: 'assistant', content: 'Erbold hears it.' }],
      'Earlier. I turned towards Erbold.',
    ],
    ['Earlier. I turned towards erwin.', [], 'Earlier. I turned towards erbold.'],
  ]
  for (const [index, [draft, chat, expected]] of cases.entries()) {
    const userId = `edit-spelled-proper-noun-${index}`
    const chatId = `edit-spelled-proper-noun-chat-${index}`
    activeChatId = chatId
    chatMessages = chat
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `edit-spelled-proper-noun-interpret-${index}`,
        operationId: `edit-spelled-proper-noun-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript: 'Replace ERWIN with E-R-B-O-L-D.',
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', `case ${index}`)
    if (proposal?.type !== 'edit.proposal.response') return
    assert.equal(proposal.proposal.afterText, expected, `case ${index}`)
    assert.equal(generationRequests.length, 0, `case ${index}`)
  }
})

test('keeps the capital of a capitalized replacement word that is not a known reference', async () => {
  const userId = 'capitalized-replacement-user'
  const chatId = 'capitalized-replacement-chat'
  activeChatId = chatId
  await seedDraft(userId, chatId, 'I turned towards erwin.')
  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'capitalized-replacement-interpret',
      operationId: 'capitalized-replacement-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace ERWIN with Erica.',
    },
    userId,
  )
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'edit.proposal.response')
  if (proposal?.type === 'edit.proposal.response')
    assert.equal(proposal.proposal.afterText, 'I turned towards Erica.')
  assert.equal(generationRequests.length, 0)
})

test('restores a known proper noun after explicit spelling in a recording', async () => {
  decisionsEnabled = true
  const cases: Array<
    readonly [Array<{ role: 'assistant' | 'user'; content: string }>, string, string | null, string]
  > = [
    [
      [{ role: 'assistant', content: 'Erbold hears it, and his jaw sets.' }],
      'Earlier',
      null,
      'Turn towards Erbold.',
    ],
    [[], 'Earlier', null, 'Turn towards erbold.'],
    [[], 'Turns towards Erbold.', 'I turn towards erbold.', 'I turn towards Erbold.'],
  ]
  for (const [index, [chat, draft, providerText, expected]] of cases.entries()) {
    const userId = `spelled-proper-noun-${index}`
    const chatId = `spelled-proper-noun-chat-${index}`
    activeChatId = chatId
    chatMessages = chat
    generationNormalizedText = providerText
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      recordingAppendRequest(
        chatId,
        `spelled-proper-noun-segment-${index}`,
        1,
        'Turn towards E-R-B-O-L-D.',
      ),
      userId,
    )
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response', `case ${index}`)
    if (response?.type !== 'transcript.normalization.response') return
    assert.equal(response.proposal.candidateText, expected, `case ${index}`)
  }
  generationNormalizedText = null
})

test('restores a known proper noun when a compact uppercase edit spelling defaults to lowercase', async () => {
  decisionsEnabled = true
  const draft =
    "Brenner's voice comes up the lane raw and thin, and it is not an order. It is a report, and Erdl hears it, and his jaw sets."
  const cases: Array<readonly [Array<{ role: 'assistant' | 'user'; content: string }>, string]> = [
    [[{ role: 'assistant', content: 'Erbold hears it, and his jaw sets.' }], 'Erbold'],
    [[], 'erbold'],
  ]
  for (const [index, [chat, expectedName]] of cases.entries()) {
    const userId = `proper-noun-casing-${index}`
    const chatId = `proper-noun-casing-chat-${index}`
    activeChatId = chatId
    chatMessages = chat
    await seedDraft(userId, chatId, draft)
    responses.length = 0
    generationRequests.length = 0
    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `proper-noun-casing-interpret-${index}`,
        operationId: `proper-noun-casing-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript: 'Replace ERDL with ERBOLD.',
      },
      userId,
    )
    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response')
    if (proposal?.type !== 'edit.proposal.response') return
    assert.match(proposal.proposal.afterText, new RegExp(`and ${expectedName} hears it`))
    assert.equal(generationRequests.length, 0)
  }
})

test('uses phonetic character references for recording normalization and edit targets', async () => {
  decisionsEnabled = true
  const userId = 'phonetic-character-reference-user'
  const chatId = 'phonetic-character-reference-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'Erbold watches the road.' }]
  generationNormalizedText = null
  await seedDraft(userId, chatId, 'Erbold checks the road.')

  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(chatId, 'phonetic-character-recording', 1, 'Ervode turns around.'),
    userId,
  )
  const recording = responses.at(-1)?.payload
  assert.equal(recording?.type, 'transcript.normalization.response')
  if (recording?.type === 'transcript.normalization.response')
    assert.equal(recording.proposal.candidateText, 'Erbold turns around.')

  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'phonetic-character-edit',
      operationId: 'phonetic-character-edit-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace Ervode with the captain.',
    },
    userId,
  )
  const edit = responses.at(-1)?.payload
  assert.equal(edit?.type, 'edit.proposal.response')
  if (edit?.type === 'edit.proposal.response')
    assert.equal(edit.proposal.afterText, 'The captain checks the road.')
  assert.equal(generationRequests.length, 0)
})

test('preserves a distinct replacement when fuzzy reference correction would make it a no-op', async () => {
  decisionsEnabled = true
  const userId = 'replacement-noop-reference-user'
  const chatId = 'replacement-noop-reference-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'Brad watches. Brad waits.' }]
  await seedDraft(userId, chatId, 'I would rather trade Dickinson for Brad.')
  responses.length = 0
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'edit.interpret.request', requestId: 'replacement-noop-reference', operationId: 'replacement-noop-reference-op', chatId, expectedVersion: 1, instructionTranscript: 'Replace Brett with Freud.' }, userId)
  const edit = responses.at(-1)?.payload
  assert.equal(edit?.type, 'edit.proposal.response')
  if (edit?.type === 'edit.proposal.response') assert.equal(edit.proposal.afterText, 'I would rather trade Dickinson for Freud.')
})

test('corrects a repeated misheard name in a replacement payload', async () => {
  decisionsEnabled = true
  const userId = 'repeated-fuzzy-replacement-user'
  const chatId = 'repeated-fuzzy-replacement-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'Erbold watches the road.' }]
  generationNormalizedText = null
  await seedDraft(userId, chatId, 'In Erbold, I suppose we have to leave.')
  responses.length = 0
  await dispatch({
    protocolVersion: PROTOCOL_VERSION,
    type: 'edit.interpret.request',
    requestId: 'repeated-fuzzy-replacement',
    operationId: 'repeated-fuzzy-replacement-operation',
    chatId,
    expectedVersion: 1,
    instructionTranscript: 'Replace in urboed with end urboed.',
  }, userId)
  const edit = responses.at(-1)?.payload
  assert.equal(edit?.type, 'edit.proposal.response')
  if (edit?.type === 'edit.proposal.response')
    assert.equal(edit.proposal.afterText, 'End Erbold, I suppose we have to leave.')
})

test('keeps broad active-draft references available for recording fuzzy identification', async () => {
  decisionsEnabled = true
  const userId = 'draft-fuzzy-recording-user'
  const chatId = 'draft-fuzzy-recording-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'The road remains quiet.' }]
  generationNormalizedText = null
  await seedDraft(userId, chatId, 'I turn toward Herbold with a question.')

  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(chatId, 'draft-fuzzy-recording', 1, 'Herbolt answers me.'),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response') {
    assert.equal(response.proposal.candidateText, 'Herbold answers me.')
    assert.ok(response.proposal.reasons.includes('active draft spelling: Herbolt → Herbold'))
  }
})

test('does not use repeated sentence openings in the active draft as casing authority', async () => {
  decisionsEnabled = true
  const userId = 'draft-repeated-opening-casing-user'
  const chatId = 'draft-repeated-opening-casing-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'The road remains quiet.' }]
  generationNormalizedText = null
  await seedDraft(
    userId,
    chatId,
    'Close enough to smell the leather. Close enough to count the stitches.',
  )

  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    recordingAppendRequest(
      chatId,
      'draft-repeated-opening-casing',
      1,
      'All right, this is getting too close.',
    ),
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'transcript.normalization.response')
  if (response?.type === 'transcript.normalization.response')
    assert.equal(response.proposal.candidateText, 'All right, this is getting too close.')
})

test('keeps broad active-draft references available for edit payload fuzzy identification', async () => {
  decisionsEnabled = true
  const userId = 'draft-fuzzy-payload-user'
  const chatId = 'draft-fuzzy-payload-chat'
  activeChatId = chatId
  chatMessages = [{ role: 'assistant', content: 'The road remains quiet.' }]
  await seedDraft(userId, chatId, 'I speak to Herbold and the captain.')

  responses.length = 0
  generationRequests.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'draft-fuzzy-payload-interpret',
      operationId: 'draft-fuzzy-payload-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace the captain with Herbolt.',
    },
    userId,
  )

  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'edit.proposal.response')
  if (response?.type === 'edit.proposal.response')
    assert.equal(response.proposal.afterText, 'I speak to Herbold and Herbold.')
  assert.equal(generationRequests.length, 0)
})

async function seedDraft(userId: string, chatId: string, cleanText: string): Promise<void> {
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'draft.mutate.request',
      requestId: `seed-${userId}`,
      operationId: `seed-operation-${userId}`,
      chatId,
      expectedVersion: 0,
      editGroupId: `seed-group-${userId}`,
      cleanText,
    },
    userId,
  )
}

function sendRequest(chatId: string, operationId: string) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: 'draft.send.request' as const,
    requestId: `request-${operationId}`,
    operationId,
    chatId,
    expectedVersion: 1,
  }
}

test('logs glossary hint decisions without recording transcript or hint text', async () => {
  const userId = 'debug-hint-user'
  const chatId = 'debug-hint-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'debug-hint-settings', settings: { contextMessageCount: 5, contextualNormalizationEnabled: false, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '', debugLoggingEnabled: true } }, userId)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'debug-hint-entry', canonical: 'chirurgeon', variants: [], hint: 'a battlefield surgeon', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  await dispatch(recordingAppendRequest(chatId, 'debug-hint-segment', 1, 'I need a chirurgeon hint a medieval battlefield doctor.'), userId)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'debug.log.request', requestId: 'debug-hint-read' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'debug.log.response')
  if (response?.type !== 'debug.log.response') return
  const log = response.entries.join('\n')
  assert.match(log, /\[glossary\.hint\] start matches=1 hints=1 candidates=1/u)
  assert.match(log, /\[glossary\.hint\.candidate\] id=reference_0_0_0 semantic=1\.000 boundary=1\.000 command=1\.000 phonetic=yes/u)
  assert.match(log, /\[glossary\.hint\] decision=1 semantic=1\.000 boundary=1\.000 command=1\.000 phonetic=yes singleBoundary=yes best=1\.000/u)
  assert.match(log, /\[glossary\.hint\] outcome=resolved/u)
  assert.doesNotMatch(log, /chirurgeon|battlefield|surgeon/iu)
})

test('logs semantic hint span fallback metadata without recording its text', async () => {
  const userId = 'debug-hint-span-user'
  const chatId = 'debug-hint-span-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'debug-hint-span-settings', settings: { contextMessageCount: 5, contextualNormalizationEnabled: false, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '', debugLoggingEnabled: true } }, userId)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'debug-hint-span-entry', canonical: 'chirurgeon', variants: [], hint: 'a medieval battlefield doctor', scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSpanDecision = (id) => id === 'span_4_1' ? 0.99 : 0.1
  await dispatch(recordingAppendRequest(chatId, 'debug-hint-span-segment', 1, 'I look at the surgeon. Hint: A medieval field doctor.'), userId)
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'debug.log.request', requestId: 'debug-hint-span-read' }, userId)
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'debug.log.response')
  if (response?.type !== 'debug.log.response') return
  const log = response.entries.join('\n')
  assert.match(log, /\[glossary\.hint\.resolve\] explicit=yes localHits=0/u)
  assert.match(log, /\[glossary\.hint\.span\] start words=5 candidates=12/u)
  assert.match(log, /\[glossary\.hint\.span\] candidates=12 best=0\.990 runnerUp=0\.100/u)
  assert.doesNotMatch(log, /chirurgeon|battlefield|surgeon|medieval/iu)
})

test('uses Jev to decide ambiguous article-prefixed casing commands', async () => {
  const userId = 'article-casing-user'
  const chatId = 'article-casing-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'phase4.settings.update.request', requestId: 'article-casing-settings', settings: { contextMessageCount: 0, contextualNormalizationEnabled: false, grammarRepairMode: 'off', normalizationConnectionId: null, normalizationModelOverride: '' } }, userId)
  await seedDraft(userId, chatId, '')
  for (const [index, raw, score, expected] of [
    [0, 'I had a capitalized wife.', 0.99, 'I had a Wife.'],
    [1, 'This is a capitalized company.', 0.01, 'This is a capitalized company.'],
    [2, 'I had a capitalized wife.', 0.5, 'I had a capitalized wife.'],
    [3, 'I had a capitalized, wife.', 0.99, 'I had a Wife.'],
  ] as const) {
    referenceDecisionProbability = score
    responses.length = 0
    await dispatch(recordingAppendRequest(chatId, `article-casing-${index}`, 1, raw), userId)
    const response = responses.at(-1)?.payload
    assert.equal(response?.type, 'transcript.normalization.response')
    if (response?.type === 'transcript.normalization.response') assert.equal(response.proposal.candidateText, expected)
  }
})

test('collects a copiable backend timing log when debug logging is enabled', async () => {
  const userId = 'debug-log-user'
  const chatId = 'debug-log-chat'
  activeChatId = chatId
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'debug-log-settings',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'off',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
        debugLoggingEnabled: true,
      },
    },
    userId,
  )
  await seedDraft(userId, chatId, 'Earlier one. This is a wide entrance.')
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'debug.log.request',
      requestId: 'debug-log-clear',
      clear: true,
    },
    userId,
  )
  const cleared = responses.at(-1)?.payload
  assert.equal(cleared?.type, 'debug.log.response')
  if (cleared?.type === 'debug.log.response') {
    assert.equal(
      cleared.entries.some((entry) => entry.includes('[request] start')),
      false,
    )
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'debug-log-first-edit',
      operationId: 'debug-log-first-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace wide with accessible.',
    },
    userId,
  )
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'debug.log.request',
      requestId: 'debug-log-read',
    },
    userId,
  )
  const response = responses.at(-1)?.payload
  assert.equal(response?.type, 'debug.log.response')
  if (response?.type !== 'debug.log.response') return
  const text = response.entries.join('\n')
  assert.ok(text.includes('# JarvisType debug timing log'))
  assert.match(text, /\[request\] start type=edit\.interpret\.request/u)
  assert.match(text, /request=debug-log-first-edit/u)
  assert.match(text, /\[edit\] start/u)
  assert.match(text, /\[edit\.interpret\]/u)
  assert.match(text, /\[edit\.execute\]/u)
  assert.match(text, /\[grammar\.local\]/u)
  assert.match(text, /\[request\] end type=edit\.interpret\.request/u)
  assert.match(text, /\+\d+\.\dms/u)
  assert.equal(text.includes('entrance'), false)
  assert.equal(text.includes('accessible'), false)

  // Drawing the drawer must not reset the log or add its own settings work.
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.load.request',
      requestId: 'debug-log-drawer-load',
    },
    userId,
  )
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'debug.log.request',
      requestId: 'debug-log-read-after-drawer',
    },
    userId,
  )
  const afterDrawer = responses.at(-1)?.payload
  assert.equal(afterDrawer?.type, 'debug.log.response')
  if (afterDrawer?.type === 'debug.log.response') {
    const afterDrawerText = afterDrawer.entries.join('\n')
    assert.match(afterDrawerText, /request=debug-log-first-edit/u)
    assert.equal(afterDrawerText.includes('phase4.load'), false)
    assert.equal(afterDrawerText.includes('connections.list'), false)
  }

  // A new user action starts a fresh log.
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'edit.interpret.request',
      requestId: 'debug-log-second-edit',
      operationId: 'debug-log-second-operation',
      chatId,
      expectedVersion: 1,
      instructionTranscript: 'Replace entrance with doorway.',
    },
    userId,
  )
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'debug.log.request',
      requestId: 'debug-log-read-second',
    },
    userId,
  )
  const secondResponse = responses.at(-1)?.payload
  assert.equal(secondResponse?.type, 'debug.log.response')
  if (secondResponse?.type === 'debug.log.response') {
    const secondText = secondResponse.entries.join('\n')
    assert.match(secondText, /request=debug-log-second-edit/u)
    assert.equal(secondText.includes('debug-log-first-edit'), false)
  }

  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'phase4.settings.update.request',
      requestId: 'debug-log-settings-off',
      settings: {
        contextMessageCount: 5,
        contextualNormalizationEnabled: true,
        grammarRepairMode: 'off',
        normalizationConnectionId: null,
        normalizationModelOverride: '',
        debugLoggingEnabled: false,
      },
    },
    userId,
  )
  responses.length = 0
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'debug.log.request',
      requestId: 'debug-log-read-off',
    },
    userId,
  )
  const disabled = responses.at(-1)?.payload
  assert.equal(disabled?.type, 'debug.log.response')
  if (disabled?.type === 'debug.log.response') {
    assert.ok(disabled.entries.some((entry) => entry.includes('Debug logging is currently off.')))
  }
})

test('cleaner end-to-end matrix', async () => {
  interface CleanerCase {
    name: string
    draft: string
    instruction: string
    expected: string
    plan?: unknown
    glossary?: { canonical: string; variants: string[]; hint: string }
  }

  const cases: CleanerCase[] = [
    {
      name: 'article agreement',
      draft: 'Earlier one. This is a wide entrance.',
      instruction: 'Replace wide with accessible.',
      expected: 'Earlier one. This is an accessible entrance.',
    },
    {
      name: 'sentence capitalization',
      draft: 'She waited. the room was quiet.',
      instruction: 'Replace quiet with silent.',
      expected: 'She waited. The room was silent.',
    },
    {
      name: 'repeated word',
      draft: 'The the draft is ready.',
      instruction: 'Replace ready with final.',
      expected: 'The draft is final.',
    },
    {
      name: 'repeated spaces',
      draft: 'This is a very  wide entrance.',
      instruction: 'Replace entrance with doorway.',
      expected: 'This is a very wide doorway.',
    },
    {
      name: 'missing space after a comma',
      draft: "This is fine,isn't it?",
      instruction: 'Replace fine with good.',
      expected: "This is good, isn't it?",
    },
    {
      name: 'spaces inside quotation marks',
      draft: 'He said “ hello ”.',
      instruction: 'Replace said with whispered.',
      expected: 'He whispered “hello”.',
    },
    {
      name: 'spaces inside parentheses',
      draft: 'A ( note ) here.',
      instruction: 'Replace here with there.',
      expected: 'A (note) there.',
    },
    {
      name: 'capitalized article at a sentence opening',
      draft: 'A apple fell.',
      instruction: 'Replace fell with dropped.',
      expected: 'An apple dropped.',
    },
    {
      name: 'errant punctuation after a sentence ending',
      draft: 'This is fine.',
      instruction: 'Replace fine. with good.,',
      expected: 'This is good.',
    },
    {
      name: 'errant question mark punctuation',
      draft: 'This is fine.',
      instruction: 'Replace fine. with “good.?”',
      expected: 'This is good?',
    },
    {
      name: 'repeated period',
      draft: 'This is fine.',
      instruction: 'Replace fine. with “good..”',
      expected: 'This is good.',
    },
    {
      name: 'separator run before a sentence ending',
      draft: 'This is fine.',
      instruction: 'Replace fine. with good;;.',
      expected: 'This is good.',
      plan: {
        schemaVersion: 2,
        draftVersion: 1,
        explanation: 'Leave separators for local cleanup.',
        operations: [
          {
            id: 'separator-run',
            type: 'replace',
            target: { paragraphOrdinal: 1, exactText: 'fine.' },
            text: 'good;;.',
          },
        ],
      },
    },
    {
      name: 'period before an exclamation mark',
      draft: 'This is fine.',
      instruction: 'Replace fine. with “good.!”',
      expected: 'This is good!',
    },
    {
      name: 'abbreviation guard',
      draft: 'Mr.Smith arrived. He waited.',
      instruction: 'Replace arrived with came.',
      expected: 'Mr.Smith came. He waited.',
    },
    {
      name: 'domain guard',
      draft: 'Visit example.com for details.',
      instruction: 'Replace details with info.',
      expected: 'Visit example.com for info.',
    },
    {
      name: 'url guard',
      draft: 'Open https://example.com/?a=b now.',
      instruction: 'Replace now with today.',
      expected: 'Open https://example.com/?a=b today.',
    },
    {
      name: 'email and dotted identifier guard',
      draft: 'user@example.com is here.',
      instruction: 'Replace here with present.',
      expected: 'user@example.com is present.',
    },
    {
      name: 'speech tag guard',
      draft: 'He said “Stop!” and left.',
      instruction: 'Replace left with stayed.',
      expected: 'He said “Stop!” and stayed.',
    },
    {
      name: 'quoted text casing guard',
      draft: 'He said “this is fine.” and left.',
      instruction: 'Replace left with stayed.',
      expected: 'He said “this is fine.” and stayed.',
    },
    {
      name: 'unaffected sentence scope',
      draft: 'this one stays lower. This is a wide entrance.',
      instruction: 'Replace wide with accessible.',
      expected: 'this one stays lower. This is an accessible entrance.',
    },
    {
      name: 'explicit lowercase command',
      draft: 'First sentence. Second sentence.',
      instruction: 'Lowercase paragraph 1.',
      expected: 'first sentence. second sentence.',
      plan: {
        schemaVersion: 2,
        draftVersion: 1,
        explanation: 'Lowercase the paragraph.',
        operations: [
          {
            id: 'lowercase-paragraph',
            type: 'case',
            caseMode: 'lowercase',
            target: { paragraphOrdinal: 1 },
          },
        ],
      },
    },
    {
      name: 'protected glossary term',
      draft: 'ebay is here.',
      instruction: 'Replace here with present.',
      expected: 'ebay is present.',
      glossary: { canonical: 'eBay', variants: [], hint: '' },
    },
    {
      name: 'sentence replacement payload',
      draft: 'First sentence. Second sentence. So, I guess you can name your price and speech.',
      instruction: 'Replace the last sentence with, so I guess you can name your price now.',
      expected: 'First sentence. Second sentence. So I guess you can name your price now.',
    },
    {
      name: 'positional sentence deletion',
      draft: 'First sentence. Second sentence. And speech.',
      instruction: 'Delete the last sentence.',
      expected: 'First sentence. Second sentence.',
    },
    {
      name: 'per-command insertion spacing',
      draft: 'First sentence. Second sentence.',
      instruction: 'Insert before the sentence Second with New',
      expected: 'First sentence. New second sentence.',
    },
    {
      name: 'per-command replacement casing',
      draft: 'She said my answer was ready.',
      instruction: 'Replace my answer with My response.',
      expected: 'She said my response was ready.',
    },
    {
      name: 'per-command append spacing',
      draft: 'A list',
      instruction: 'Append of items to paragraph 1.',
      expected: 'A list of items',
      plan: {
        schemaVersion: 2,
        draftVersion: 1,
        explanation: 'Append the dictated words.',
        operations: [
          {
            id: 'append-words',
            type: 'append',
            target: { paragraphOrdinal: 1 },
            text: 'of items',
          },
        ],
      },
    },
  ]

  for (const [index, testCase] of cases.entries()) {
    const userId = `cleaner-e2e-user-${index}`
    const chatId = `cleaner-e2e-chat-${index}`
    activeChatId = chatId
    responses.length = 0
    generationRequests.length = 0
    editPlanResponse = testCase.plan ?? null
    grammarRepairResponse = null

    if (testCase.glossary) {
      await dispatch(
        {
          protocolVersion: PROTOCOL_VERSION,
          type: 'glossary.upsert.request',
          requestId: `cleaner-e2e-glossary-${index}`,
          ...testCase.glossary,
        },
        userId,
      )
    }

    await seedDraft(userId, chatId, testCase.draft)
    responses.length = 0
    generationRequests.length = 0

    await dispatch(
      {
        protocolVersion: PROTOCOL_VERSION,
        type: 'edit.interpret.request',
        requestId: `cleaner-e2e-interpret-${index}`,
        operationId: `cleaner-e2e-operation-${index}`,
        chatId,
        expectedVersion: 1,
        instructionTranscript: testCase.instruction,
      },
      userId,
    )

    const proposal = responses.at(-1)?.payload
    assert.equal(proposal?.type, 'edit.proposal.response', testCase.name)
    if (proposal?.type !== 'edit.proposal.response') continue
    assert.equal(proposal.proposal.afterText, testCase.expected, testCase.name)

    const grammarRequests = generationRequests.filter((request) => {
      const input = JSON.parse(request.messages?.at(-1)?.content ?? '{}') as { task?: string }
      return input.task === 'Conservatively repair edit-caused grammar in editable paragraphs.'
    })
    assert.equal(grammarRequests.length, 0, `${testCase.name}: expected no provider grammar pass`)
  }
})

function recordingAppendRequest(
  chatId: string,
  operationId: string,
  expectedVersion: number,
  rawTranscript: string,
  quotationBoundaryHint?: 'double' | 'single',
) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: 'transcript.normalize.request' as const,
    requestId: `request-${operationId}`,
    operationId,
    chatId,
    expectedVersion,
    rawTranscript,
    ...(quotationBoundaryHint ? { quotationBoundaryHint } : {}),
  }
}

async function normalizeAndConfirmRecording(
  request: ReturnType<typeof recordingAppendRequest>,
  userId: string,
): Promise<void> {
  await dispatch(request, userId)
  const proposal = responses.at(-1)?.payload
  assert.equal(proposal?.type, 'transcript.normalization.response')
  if (proposal?.type !== 'transcript.normalization.response') return
  assert.equal(proposal.outcome, 'review')
  assert.equal(proposal.snapshot, undefined)
  await dispatch(
    {
      protocolVersion: PROTOCOL_VERSION,
      type: 'transcript.confirm.request',
      requestId: `confirm-${request.operationId}`,
      operationId: request.operationId,
      chatId: request.chatId,
      expectedVersion: request.expectedVersion,
    },
    userId,
  )
}

async function dispatch(payload: unknown, userId: string): Promise<void> {
  assert.ok(frontendHandler)
  frontendHandler(payload, userId, `frontend-${userId}`)
  await settleAsyncWork()
}

async function settleAsyncWork(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

test('hint boundary batch runs the settled configuration with variants excluded', async () => {
  const userId = 'golden-user'
  const chatId = 'golden-chat'
  activeChatId = chatId
  decisionsEnabled = true
  await dispatch({ protocolVersion: PROTOCOL_VERSION, type: 'glossary.upsert.request', requestId: 'golden-entry', canonical: 'Tudor', variants: ['Tudors'], hint: "Midland's enemy", scope: 'global' }, userId)
  await seedDraft(userId, chatId, '')
  hintSemanticDecision = () => 0.99
  const before = decisionRequests.length
  await dispatch(recordingAppendRequest(chatId, 'golden-segment', 1, "They faced the Tudor army hint Midland's long-term enemy."), userId)
  const hintCalls = decisionRequests.slice(before).filter((request) =>
    Object.keys((request as { questions?: Record<string, unknown> }).questions ?? {}).some((key) => key.startsWith('reference_')),
  ) as Array<{ questions: Record<string, { instructions: string }>; state: { candidates: Array<Record<string, unknown>> } }>
  assert.equal(hintCalls.length, 1, 'the boundary batch evaluates once')
  const call = hintCalls[0]!
  assert.ok(call.questions.reference_0_0_0!.instructions.includes('complete clarification span'), 'boundary prompt uses the settled reduced form')
  assert.ok(call.questions.semantic_0_0_0!.instructions.includes('Compare only'), 'semantic prompt uses the settled reduced form')
  assert.ok(call.questions.command_0_0_0!.instructions.includes('is the wording an instruction'), 'command prompt keeps the original wording')
  assert.ok(!JSON.stringify(call.state.candidates).includes('variants'), 'payload excludes glossary variants')
  responses.length = 0
})
