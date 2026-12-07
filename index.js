/**
 * Session board, Host half.
 *
 * One board belongs to one conversation. A board holds outline cards (short
 * summaries the model produced for one round) and excerpt cards (text the user
 * selected in an answer), plus the set of cards the user chose to keep in the
 * model context. The board document is a small JSON file under
 * `$DSH_HOME/session-board/boards.json`, written atomically and serialized.
 *
 * This half owns three jobs:
 * - a `/session-board` RPC channel the browser half calls (state, mutations,
 *   outline generation);
 * - one `systemPrompt.context()` provider that adds the context-selected cards
 *   to every model assembly of that session;
 * - the one-shot outline call through `ctx.llm.stream()` using the session's
 *   own model selection, never writing a user-visible message.
 *
 * The module deliberately imports nothing from DSH packages so it can load
 * from a linked profile bundle, exactly like the other local plugins.
 *
 * @module dsh-session-board
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Cordis plugin name. */
export const name = 'dsh-session-board'

/** Core services consumed directly; the web-only bridge is injected separately. */
export const inject = ['agents', 'llm', 'systemPrompt']

/** Exact Fetch route below `/api` the browser half posts to. */
const ROUTE_PATH = '/api/session-board'

/** Version of the on-disk document. */
const FILE_VERSION = 1

/** Bounds that keep one board small enough to feed the model comfortably. */
const MAX_TEXT_CHARS = 2000
const MAX_SNIPPET_ITEMS = 50
const MAX_ROUNDS = 30
const MAX_OUTLINE_ITEMS = 8
const MAX_OUTLINE_ITEM_CHARS = 240
const MAX_CONTEXT_CHARS = 4000

/** Order of the board block among runtime context contributions. */
const CONTEXT_ORDER = 130

/** Instruction for the auxiliary outline request. */
const OUTLINE_SYSTEM = [
  '你是对话看板的大纲助手。用户会给你最近一轮对话中的问题和回答。',
  '请把回答压缩成一份“缩略大纲”，供用户稍后快速回顾并挑选要点。',
  '要求：',
  '- 输出 5 到 8 条要点，每条 8 到 30 个字，是短语或短句，不要长段落。',
  '- 覆盖核心结论、关键步骤或依据、重要限制或前提。',
  '- 不复述客套话，不编造回答里没有的内容。',
  '- 使用对话的主要语言输出。',
  '- 只输出严格 JSON：{"items":["要点一","要点二"]}，不要 Markdown 代码围栏，不要其他文字。',
].join('\n')

/** One expected, user-facing board failure. */
class BoardError extends Error {
  /**
   * @param {string} code - stable machine code returned to the browser half.
   * @param {string} message - localized-free message the browser half displays.
   */
  constructor(code, message) {
    super(message)
    this.name = 'BoardError'
    this.code = code
  }
}

/** Absolute path of the board document. */
function boardsFile() {
  const override = process.env.DSH_SESSION_BOARD_FILE?.trim()
  if (override) return override
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'session-board', 'boards.json')
}

/** Create one empty board record. */
function emptyBoard(sessionId) {
  return {
    sessionId,
    nextId: 1,
    nextRound: 1,
    rounds: [],
    snippets: [],
    contextIds: [],
  }
}

/** Mint one unique card id inside a board. */
function mintItemId(board) {
  const id = `i${board.nextId}`
  board.nextId += 1
  return id
}

/** Validate one stored card and return a detached copy. */
function normalizeItem(raw, where) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${where} is not a card object`)
  }
  if (typeof raw.id !== 'string' || !/^i[1-9]\d*$/u.test(raw.id)) {
    throw new Error(`${where}.id is not a card id`)
  }
  if (typeof raw.text !== 'string' || raw.text.trim() === '') {
    throw new Error(`${where}.text is not a non-empty string`)
  }
  return { id: raw.id, text: raw.text.slice(0, MAX_TEXT_CHARS) }
}

/** Validate one stored round. */
function normalizeRound(raw, index) {
  const where = `rounds[${index}]`
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where} is not an object`)
  if (typeof raw.id !== 'string' || !/^r[1-9]\d*$/u.test(raw.id)) throw new Error(`${where}.id is not a round id`)
  if (!Number.isInteger(raw.round) || raw.round < 1) throw new Error(`${where}.round is not a positive integer`)
  if (typeof raw.createdAt !== 'string') throw new Error(`${where}.createdAt is not a string`)
  if (!Array.isArray(raw.items)) throw new Error(`${where}.items is not an array`)
  return {
    id: raw.id,
    round: raw.round,
    createdAt: raw.createdAt,
    ...(Number.isInteger(raw.turn) ? { turn: raw.turn } : {}),
    items: raw.items.map((item, itemIndex) => normalizeItem(item, `${where}.items[${itemIndex}]`)),
  }
}

/** Validate one stored board document entry. */
function normalizeBoard(sessionKey, raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('board is not an object')
  const board = emptyBoard(sessionKey)
  if (raw.sessionId !== undefined && raw.sessionId !== sessionKey) {
    throw new Error('board session id differs from its key')
  }
  board.nextId = Number.isInteger(raw.nextId) && raw.nextId > 0 ? raw.nextId : 1
  board.nextRound = Number.isInteger(raw.nextRound) && raw.nextRound > 0 ? raw.nextRound : 1
  if (!Array.isArray(raw.rounds)) throw new Error('board.rounds is not an array')
  if (!Array.isArray(raw.snippets)) throw new Error('board.snippets is not an array')
  board.rounds = raw.rounds.map((round, index) => normalizeRound(round, index))
  board.snippets = raw.snippets.map((item, index) => normalizeItem(item, `snippets[${index}]`))
  const contextIds = raw.contextIds ?? []
  if (!Array.isArray(contextIds) || contextIds.some(id => typeof id !== 'string')) {
    throw new Error('board.contextIds is not a string array')
  }
  board.contextIds = [...new Set(contextIds)]

  const seen = new Set()
  for (const item of [...board.rounds.flatMap(round => round.items), ...board.snippets]) {
    if (seen.has(item.id)) throw new Error(`duplicate card id ${item.id}`)
    seen.add(item.id)
  }
  for (const id of board.contextIds) {
    if (!seen.has(id)) throw new Error(`context card ${id} does not exist`)
  }
  const maxRound = Math.max(0, ...board.rounds.map(round => round.round))
  if (board.nextRound <= maxRound) throw new Error(`nextRound ${board.nextRound} must exceed round ${maxRound}`)
  return board
}

/** In-memory document and its lifecycle. */
const state = {
  boards: {},
  ready: null,
  chain: Promise.resolve(),
}

/** Read the document once, quarantining an unreadable file instead of failing activation. */
async function load(ctx) {
  const file = boardsFile()
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return
    ctx.logger.warn(`session-board: cannot read ${file}: ${error?.message ?? String(error)}`)
    return
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    await quarantine(ctx, file)
    return
  }
  try {
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== FILE_VERSION) {
      throw new Error(`unsupported document version ${JSON.stringify(parsed?.version)}`)
    }
    if (parsed.boards === null || typeof parsed.boards !== 'object' || Array.isArray(parsed.boards)) {
      throw new Error('document.boards is not an object')
    }
    const boards = {}
    for (const [sessionId, board] of Object.entries(parsed.boards)) {
      boards[sessionId] = normalizeBoard(sessionId, board)
    }
    state.boards = boards
  } catch (error) {
    ctx.logger.warn(`session-board: ${file} is invalid (${error?.message ?? String(error)}); starting empty and keeping the file as a backup`)
    await quarantine(ctx, file)
  }
}

/** Move one unreadable document aside so a later write cannot destroy it. */
async function quarantine(ctx, file) {
  const target = `${file}.corrupt-${Date.now()}`
  try {
    await rename(file, target)
    ctx.logger.warn(`session-board: unreadable board file kept at ${target}`)
  } catch (error) {
    ctx.logger.warn(`session-board: cannot quarantine ${file}: ${error?.message ?? String(error)}`)
  }
}

/** Persist the current document after every earlier write, atomically. */
function persist(ctx) {
  const task = state.chain.then(async () => {
    const file = boardsFile()
    await mkdir(dirname(file), { recursive: true })
    const payload = JSON.stringify({ version: FILE_VERSION, boards: state.boards }, null, 2)
    const temporary = `${file}.tmp`
    await writeFile(temporary, payload, 'utf8')
    await rename(temporary, file)
  })
  state.chain = task.catch(error => {
    ctx.logger.warn(`session-board: save failed: ${error?.message ?? String(error)}`)
  })
  return task
}

/** Return the live board for one session, creating an empty one on first use. */
function ensureBoard(sessionId) {
  let board = state.boards[sessionId]
  if (board === undefined) {
    board = emptyBoard(sessionId)
    state.boards[sessionId] = board
  }
  return board
}

/** Validate a session id arriving from the browser. */
function requireSessionId(payload) {
  const sessionId = payload?.sessionId
  if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.length > 200) {
    throw new BoardError('bad-session', 'missing or invalid session id')
  }
  return sessionId
}

/** Validate an id list from the browser. */
function requireIds(payload, field = 'ids') {
  const ids = payload?.[field]
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || ids.some(id => typeof id !== 'string')) {
    throw new BoardError('bad-ids', `"${field}" must be a non-empty array of card ids`)
  }
  return ids
}

/** Validate one user excerpt. */
function requireSnippetText(value) {
  if (typeof value !== 'string') throw new BoardError('bad-text', 'a selected excerpt must be a string')
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (text === '') throw new BoardError('bad-text', 'a selected excerpt must not be empty')
  if (text.length > MAX_TEXT_CHARS) throw new BoardError('text-too-long', `a selected excerpt must stay within ${MAX_TEXT_CHARS} characters`)
  return text
}

/** Every card of a board, in display order, with its round when it came from an outline. */
function cardsOf(board) {
  const cards = []
  for (const round of board.rounds) {
    for (const item of round.items) cards.push({ ...item, kind: 'outline', round: round.round })
  }
  for (const item of board.snippets) cards.push({ ...item, kind: 'snippet' })
  return cards
}

/** Cards the user keeps in the model context. */
function contextCards(board) {
  const selected = new Set(board.contextIds)
  return cardsOf(board).filter(card => selected.has(card.id))
}

/** Render the context block appended to the session's runtime context. */
function renderContext(board) {
  const cards = contextCards(board)
  if (cards.length === 0) return ''
  let used = 0
  const lines = []
  for (const card of cards) {
    if (used >= MAX_CONTEXT_CHARS) break
    const text = card.text.replace(/\s+/gu, ' ').trim()
    if (text === '') continue
    lines.push(`- ${text}`)
    used += text.length + 3
  }
  if (lines.length === 0) return ''
  return [
    '## 对话看板',
    '以下要点来自用户在该会话的对话看板，用户希望把它们作为后续回答的已知背景。',
    '需要时优先参考这些要点，但不要逐条复述；与当前问题无关时可以忽略。',
    ...lines,
  ].join('\n')
}

/** Extract text from one message's content blocks. */
function messageText(message) {
  if (message === null || typeof message !== 'object') return ''
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/** Locate the latest user question and assistant answer in one session. */
function latestRound(session) {
  const nodes = session.surface?.nodes ?? []
  let userText = ''
  let assistantText = ''
  let turn
  let userSeq = -1
  let assistantSeq = -1
  for (const seq of nodes) {
    // Synchronous reads are deprecated for new callers but remain the only
    // way a plain plugin can fold a live Session without a projection.
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type === 'user/message' && seq > userSeq) {
      const text = messageText(event.data)
      if (text !== '') {
        userText = text
        userSeq = seq
      }
    } else if (event.type === 'assistant/message' && seq > assistantSeq) {
      const text = messageText(event.data.message)
      if (text !== '') {
        assistantText = text
        assistantSeq = seq
        turn = event.data.turn
      }
    }
  }
  return { userText, assistantText, turn }
}

/** Resolve the model route the session would use for its next ordinary step. */
function modelSelectionOf(ctx, agent) {
  const current = agent.model.current()
  if (current !== undefined) return current
  let fallback
  try {
    fallback = ctx.get?.('agentDefaultModel')
  } catch {
    fallback = undefined
  }
  const selection = fallback?.currentSelection?.()
  if (selection !== undefined && selection !== null) return selection
  throw new BoardError('no-model', 'this session has no model selection yet; send one message first')
}

/** Build the auxiliary request's user message. */
function outlinePrompt(round) {
  return [
    '【最近一轮的用户问题】',
    round.userText === '' ? '（没有找到用户问题，只总结回答本身）' : round.userText.slice(0, 6000),
    '',
    '【最近一轮的助手回答】',
    round.assistantText.slice(0, 12000),
  ].join('\n')
}

/** Run the model call and return its raw text. */
async function streamOutline(ctx, agent, selection, prompt, signal) {
  const messages = [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
  const config = {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
  }
  let raw = ''
  let finish
  const resolved = await ctx.llm.resolveCallConfig(config, signal)
  for await (const chunk of ctx.llm.stream({
    ...resolved,
    messages,
    system: OUTLINE_SYSTEM,
    maxTokens: 900,
    temperature: 0.2,
    sessionId: agent.session.id,
    signal,
  })) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish !== undefined) {
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      const failure = finish.failure ?? {}
      throw new BoardError('outline-failed', `模型调用失败：${failure.message ?? finish.kind}`)
    }
    if (finish.kind === 'max-tokens' && raw.trim() === '') {
      throw new BoardError('outline-failed', '模型输出在 token 上限处被截断，没有可用大纲')
    }
  }
  return raw
}

/** Pull the first JSON object or array out of a model answer. */
function firstJsonSlice(raw) {
  const fenced = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)].map(match => match[1].trim())
  const candidates = [...fenced, raw.trim()]
  for (const candidate of candidates) {
    for (const [open, close] of [['{', '}'], ['[', ']']]) {
      const start = candidate.indexOf(open)
      const end = candidate.lastIndexOf(close)
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(candidate.slice(start, end + 1))
        } catch {
          // Try the next shape.
        }
      }
    }
  }
  return undefined
}

/** Normalize one outline item to a short single-line card text. */
function normalizeOutlineText(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/u, ''))
    .filter(line => line.trim() !== '')
    .join(' / ')
    .replace(/\s+/gu, ' ')
    .replace(/^["'“”]+|["'“”]+$/gu, '')
    .trim()
    .slice(0, MAX_OUTLINE_ITEM_CHARS)
}

/** Parse model output into outline card texts, with a line fallback. */
function parseOutline(raw) {
  const parsed = firstJsonSlice(raw)
  let values
  if (Array.isArray(parsed)) values = parsed
  else if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.items)) values = parsed.items
  if (values === undefined) {
    values = raw.split('\n')
  }
  const items = []
  const seen = new Set()
  for (const value of values) {
    const text = normalizeOutlineText(value)
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    items.push(text)
    if (items.length >= MAX_OUTLINE_ITEMS) break
  }
  if (items.length === 0) throw new BoardError('outline-empty', '模型没有返回可用的大纲内容')
  return items
}

/** Run one outline request and append its round to the board. */
async function generateOutline(ctx, sessionId, signal) {
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) {
    throw new BoardError('session-not-live', '这个会话当前没有活动的助手，先发一条消息再生成大纲')
  }
  const round = latestRound(agent.session)
  if (round.assistantText === '') {
    throw new BoardError('no-answer', '这个会话还没有可总结的助手回答')
  }
  const selection = modelSelectionOf(ctx, agent)
  const raw = await streamOutline(ctx, agent, selection, outlinePrompt(round), signal)
  const texts = parseOutline(raw)
  const board = ensureBoard(sessionId)
  const number = board.nextRound
  board.nextRound += 1
  const id = `r${number}`
  board.rounds.push({
    id,
    round: number,
    createdAt: new Date().toISOString(),
    ...(round.turn === undefined ? {} : { turn: round.turn }),
    items: texts.map(text => ({ id: mintItemId(board), text })),
  })
  while (board.rounds.length > MAX_ROUNDS) {
    const removed = board.rounds.shift()
    const removedIds = new Set(removed.items.map(item => item.id))
    board.contextIds = board.contextIds.filter(cardId => !removedIds.has(cardId))
  }
  await persist(ctx)
  return { board, roundId: id }
}

/** Add selected excerpts to a board. */
async function addSnippets(ctx, payload) {
  const sessionId = requireSessionId(payload)
  const raw = payload?.items
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) {
    throw new BoardError('bad-items', '"items" must hold between 1 and 10 excerpts')
  }
  const texts = raw.map(requireSnippetText)
  const board = ensureBoard(sessionId)
  for (const text of texts) {
    board.snippets.push({ id: mintItemId(board), text, createdAt: new Date().toISOString() })
  }
  while (board.snippets.length > MAX_SNIPPET_ITEMS) {
    const removed = board.snippets.shift()
    board.contextIds = board.contextIds.filter(id => id !== removed.id)
  }
  await persist(ctx)
  return { board }
}

/** Remove cards and their context flags. */
async function removeItems(ctx, payload) {
  const sessionId = requireSessionId(payload)
  const ids = new Set(requireIds(payload))
  const board = ensureBoard(sessionId)
  for (const round of board.rounds) {
    round.items = round.items.filter(item => !ids.has(item.id))
  }
  board.rounds = board.rounds.filter(round => round.items.length > 0)
  board.snippets = board.snippets.filter(item => !ids.has(item.id))
  board.contextIds = board.contextIds.filter(id => !ids.has(id))
  await persist(ctx)
  return { board }
}

/** Toggle persistent context membership for selected cards. */
async function setContext(ctx, payload) {
  const sessionId = requireSessionId(payload)
  const ids = requireIds(payload)
  if (typeof payload?.inContext !== 'boolean') throw new BoardError('bad-context', '"inContext" must be a boolean')
  const board = ensureBoard(sessionId)
  const existing = new Set(cardsOf(board).map(card => card.id))
  for (const id of ids) {
    if (!existing.has(id)) throw new BoardError('unknown-card', `看板里没有卡片 ${id}`)
  }
  board.contextIds = payload.inContext
    ? [...new Set([...board.contextIds, ...ids])]
    : board.contextIds.filter(id => !ids.includes(id))
  await persist(ctx)
  return { board }
}

/** Reset one board. */
async function clearBoard(ctx, payload) {
  const sessionId = requireSessionId(payload)
  state.boards[sessionId] = emptyBoard(sessionId)
  await persist(ctx)
  return { board: state.boards[sessionId] }
}

/** Return the board for one session. */
async function boardState(ctx, payload) {
  const sessionId = requireSessionId(payload)
  return { board: ensureBoard(sessionId) }
}

/**
 * The board's public Host face. The RPC channel and any future agent tool call
 * the same methods, so one operation never has two implementations.
 * @param {object} ctx - Host plugin context.
 */
function createApi(ctx) {
  return {
    state: sessionId => boardState(ctx, { sessionId }),
    addSnippets: (sessionId, items) => addSnippets(ctx, { sessionId, items }),
    removeItems: (sessionId, ids) => removeItems(ctx, { sessionId, ids }),
    setContext: (sessionId, ids, inContext) => setContext(ctx, { sessionId, ids, inContext }),
    clear: sessionId => clearBoard(ctx, { sessionId }),
    outline: (sessionId, signal) => generateOutline(ctx, sessionId, signal),
    contextText(sessionId) {
      const board = state.boards[sessionId]
      return board === undefined ? '' : renderContext(board)
    },
  }
}

/** Endpoint table: name to a call on the public Host face. */
const ENDPOINTS = {
  state: (service, payload) => service.state(requireSessionId(payload)),
  addSnippets: (service, payload) => service.addSnippets(requireSessionId(payload), payload?.items),
  removeItems: (service, payload) => service.removeItems(requireSessionId(payload), payload?.ids),
  setContext: (service, payload) => service.setContext(requireSessionId(payload), payload?.ids, payload?.inContext),
  clear: (service, payload) => service.clear(requireSessionId(payload)),
  outline: (service, payload, signal) => service.outline(requireSessionId(payload), signal),
}

/** Turn a thrown value into the RPC failure envelope. */
function failureOf(error) {
  if (error instanceof BoardError) {
    return { ok: false, error: { code: error.code, message: error.message, details: {} } }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: 'internal', message, details: {} } }
}

/**
 * Register the board store, the RPC channel, and the context provider.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  state.ready = load(ctx).catch(error => {
    ctx.logger.warn(`session-board: board load failed: ${error?.message ?? String(error)}`)
  })

  // One Host face shared by the exact Fetch route below (and any later tool caller).
  const api = createApi(ctx)
  ctx.provide('sessionBoard', api)

  // Wait for the store before answering a request so the first query already
  // reflects the durable document.
  const handler = async (endpoint, payload, signal) => {
    const run = ENDPOINTS[endpoint]
    if (run === undefined) {
      return { ok: false, error: { code: 'unknown-endpoint', message: `unknown endpoint ${endpoint}`, details: {} } }
    }
    try {
      await state.ready
      const value = await run(api, payload ?? {}, signal)
      return { ok: true, value }
    } catch (error) {
      return failureOf(error)
    }
  }

  // The board link: one exact POST route below `/api`, reachable only by the
  // owner Peer of this Host (the page's authenticated session). A dedicated
  // RPC channel would need a web-server registration the caller cannot own.
  const connection = ctx.get?.('connection')
  if (connection === undefined) {
    ctx.logger.warn('session-board: no connection service; the board UI cannot reach the Host')
  } else {
    const registration = ctx.effect(() => connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body
        try {
          body = await request.json()
        } catch {
          return Response.json({
            ok: false,
            error: { code: 'bad-request', message: 'request body must be JSON', details: {} },
          }, { status: 400 })
        }
        const result = await handler(body?.endpoint, body?.payload ?? {}, request.signal)
        return Response.json(result)
      },
    }), 'session-board: fetch route')
    void Promise.resolve(registration).catch(error => {
      ctx.logger.warn(`session-board: cannot register the board route: ${error?.message ?? String(error)}`)
    })
  }

  // Context-selected cards ride along with every assembly of their Session.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'session-board:context',
    order: CONTEXT_ORDER,
    required: true,
    text: (assembly) => {
      const session = assembly?.agent?.session
      if (session === undefined || session === null) return ''
      return api.contextText(session.id)
    },
  }), 'session-board: model context')
}

/** Pure helpers exercised by the package's local tests. */
export const __internal = {
  FILE_VERSION,
  ROUTE_PATH,
  CONTEXT_ORDER,
  MAX_TEXT_CHARS,
  boardsFile,
  emptyBoard,
  normalizeBoard,
  normalizeItem,
  renderContext,
  contextCards,
  cardsOf,
  latestRound,
  messageText,
  parseOutline,
  normalizeOutlineText,
  firstJsonSlice,
  outlinePrompt,
  ensureBoard,
  createApi,
  state,
}
