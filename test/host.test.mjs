/** Local checks for the pure Host helpers; no DSH runtime is required. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { __internal as api } from '../index.js'

function validBoard(overrides = {}) {
  return {
    sessionId: 's1',
    nextId: 4,
    nextRound: 2,
    rounds: [{ id: 'r1', round: 1, createdAt: '2026-12-06T00:00:00.000Z', items: [{ id: 'i1', text: '要点一' }, { id: 'i2', text: '要点二' }] }],
    snippets: [{ id: 'i3', text: '摘录一' }],
    contextIds: ['i3'],
    ...overrides,
  }
}

test('normalizeBoard accepts a well-formed board', () => {
  const board = api.normalizeBoard('s1', validBoard())
  assert.equal(board.sessionId, 's1')
  assert.equal(board.rounds[0].items.length, 2)
  assert.equal(board.snippets[0].text, '摘录一')
  assert.deepEqual(board.contextIds, ['i3'])
})

test('normalizeBoard rejects structural corruption', () => {
  assert.throws(() => api.normalizeBoard('s1', validBoard({ contextIds: ['missing'] })), /does not exist/)
  const duplicate = validBoard({ snippets: [{ id: 'i1', text: '重复 id' }] })
  assert.throws(() => api.normalizeBoard('s1', duplicate), /duplicate card id/)
  assert.throws(() => api.normalizeBoard('s1', validBoard({ nextRound: 1 })), /must exceed round/)
  assert.throws(() => api.normalizeBoard('s1', null), /not an object/)
})

test('parseOutline reads strict JSON, fenced JSON, item arrays, and falls back to lines', () => {
  assert.deepEqual(api.parseOutline('{"items":["甲","乙"]}'), ['甲', '乙'])
  assert.deepEqual(api.parseOutline('```json\n{"items":["甲","乙","丙"]}\n```'), ['甲', '乙', '丙'])
  assert.deepEqual(api.parseOutline('["甲","乙"]'), ['甲', '乙'])
  assert.deepEqual(api.parseOutline('- 甲\n- 乙\n1. 丙'), ['甲', '乙', '丙'])
  assert.throws(() => api.parseOutline('   \n  '), /没有返回可用的大纲内容/)
})

test('parseOutline deduplicates, caps length, and strips list markers', () => {
  const long = '长'.repeat(400)
  const items = api.parseOutline(`{"items":["- 甲","甲","${long}"]}`)
  assert.equal(items[0], '甲')
  assert.equal(items[1].length, 240)
  assert.equal(items.length, 2)
})

test('renderContext only includes context cards and stays bounded', () => {
  const board = api.normalizeBoard('s1', validBoard())
  const text = api.renderContext(board)
  assert.match(text, /## 对话看板/)
  assert.match(text, /摘录一/)
  assert.doesNotMatch(text, /要点一/)
  assert.equal(api.renderContext(api.normalizeBoard('s1', validBoard({ contextIds: [] }))), '')
})

test('contextCards follow display order', () => {
  const board = api.normalizeBoard('s1', validBoard({ contextIds: ['i1', 'i3'] }))
  assert.deepEqual(api.contextCards(board).map(card => card.id), ['i1', 'i3'])
})

test('latestRound returns the last user and assistant texts', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '问题一' }] } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '回答一' }] } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '问题二' }] } },
    { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: '回答二' }, { type: 'text', text: '补充' }] } } },
  ]
  const session = { surface: { nodes: [0, 1, 2, 3] }, eventAt: seq => events[seq] }
  const round = api.latestRound(session)
  assert.equal(round.userText, '问题二')
  assert.equal(round.assistantText, '回答二\n补充')
  assert.equal(round.turn, 2)
})

test('messageText ignores non-text blocks and missing content', () => {
  assert.equal(api.messageText({ content: [{ type: 'text', text: '甲' }, { type: 'image' }, { type: 'text', text: '乙' }] }), '甲\n乙')
  assert.equal(api.messageText({}), '')
  assert.equal(api.messageText(null), '')
})

test('empty board starts empty and mints monotonic ids', () => {
  api.state.boards = {}
  assert.deepEqual(api.ensureBoard('fresh'), {
    sessionId: 'fresh', nextId: 1, nextRound: 1, rounds: [], snippets: [], contextIds: [],
  })
})

test('outline prompt carries both sides and truncates long input', () => {
  const prompt = api.outlinePrompt({ userText: '问', assistantText: '答'.repeat(20000), turn: 1 })
  assert.match(prompt, /【最近一轮的用户问题】/)
  assert.match(prompt, /问/)
  assert.ok(prompt.length < 20000)
})

test('Host service runs the outline, snippet, context, and persistence path', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'session-board-test-'))
  const previous = process.env.DSH_SESSION_BOARD_FILE
  process.env.DSH_SESSION_BOARD_FILE = join(directory, 'boards.json')
  api.state.boards = {}

  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '问题' }] } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '回答' }] } } },
  ]
  const session = { id: 's1', surface: { nodes: [0, 1] }, eventAt: seq => events[seq] }
  const agent = { session, model: { current: () => ({ provider: 'test', model: 'test' }) } }
  const fakeContext = {
    logger: { warn() {} },
    agents: { get: id => id === 's1' ? agent : undefined },
    llm: {
      resolveCallConfig: async config => config,
      stream: async function* () {
        yield { type: 'text-delta', index: 0, text: '{"items":["要点甲","要点乙"]}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    get: () => undefined,
  }

  try {
    const service = api.createApi(fakeContext)
    assert.equal((await service.state('s1')).board.rounds.length, 0)

    const generated = await service.outline('s1')
    assert.equal(generated.board.rounds.length, 1)
    assert.deepEqual(generated.board.rounds[0].items.map(item => item.text), ['要点甲', '要点乙'])
    const outlineId = generated.board.rounds[0].items[0].id

    await service.addSnippets('s1', ['摘录文字'])
    let board = (await service.state('s1')).board
    assert.equal(board.snippets.length, 1)
    assert.equal(board.snippets[0].text, '摘录文字')

    await service.setContext('s1', [outlineId], true)
    board = (await service.state('s1')).board
    assert.deepEqual(board.contextIds, [outlineId])
    assert.match(service.contextText('s1'), /要点甲/)
    assert.doesNotMatch(service.contextText('s1'), /摘录文字/)

    await service.setContext('s1', [outlineId], false)
    assert.equal(service.contextText('s1'), '')

    await service.removeItems('s1', [outlineId])
    await assert.rejects(() => service.addSnippets('s1', ['']), /must not be empty/)
    await assert.rejects(() => service.setContext('s1', ['missing'], true), /没有卡片/)

    const stored = JSON.parse(await readFile(process.env.DSH_SESSION_BOARD_FILE, 'utf8'))
    assert.equal(stored.version, 1)
    assert.ok(Array.isArray(stored.boards.s1.rounds))

    await service.clear('s1')
    const cleared = JSON.parse(await readFile(process.env.DSH_SESSION_BOARD_FILE, 'utf8'))
    assert.deepEqual(cleared.boards.s1.rounds, [])
    assert.deepEqual(cleared.boards.s1.snippets, [])
  } finally {
    if (previous === undefined) delete process.env.DSH_SESSION_BOARD_FILE
    else process.env.DSH_SESSION_BOARD_FILE = previous
    api.state.boards = {}
    await rm(directory, { recursive: true, force: true })
  }
})
