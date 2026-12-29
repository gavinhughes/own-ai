// Pretend programs stand in for Claude Code and Antigravity, so nothing here reaches an AI or a plan.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ClaudePlan, GooglePlan, OpenRouter, OwnAI } from '../index.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'own-ai-test-'))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
const program = (name, js) => { const f = path.join(tmp, name); fs.writeFileSync(f, `#!/usr/bin/env node\n${js}`, { mode: 0o755 }); return f }
const ask = text => [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: text }]
const after = (args, name) => args[args.indexOf(name) + 1]
const CLAUDE = 'anthropic/claude-sonnet-5.6', GEMINI = 'google/gemini-4-neon'

const claude = program('claude', `
const a = process.argv.slice(2), out = o => console.log(JSON.stringify(o))
if (a[0] === 'auth') { out({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }); process.exit() }
let b = ''; process.stdin.on('data', d => b += d).on('end', () => {
  const content = JSON.parse(b).message.content, t = content[0].text
  if (t === 'SIGNED OUT') { out({ type: 'result', is_error: true, result: 'Please log in' }); process.exit(1) }
  if (t === 'OVER') { out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true, resetsAt: Date.now() / 1000 + 3600 } }); return setTimeout(() => {}, 5000) }
  if (t === 'NONSENSE') { out({ type: 'result', subtype: 'error_max_structured_output_retries', is_error: true }); process.exit(1) }
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: .4 }, seven_day: { utilization: .2 } } } })
  out({ type: 'result', is_error: false, modelUsage: { m: { inputTokens: 3, cacheReadInputTokens: 4, outputTokens: 5 } }, structured_output: { a, kinds: content.map(c => c.type), key: process.env.ANTHROPIC_API_KEY || '' } })
})`)

test('Claude plan: runs the person’s own program, with no key and nothing visible to other programs', async () => {
  process.env.ANTHROPIC_API_KEY = 'secret'
  const plan = new ClaudePlan({ app: 'test', bin: claude })
  assert.equal(await plan.check(), true); assert.equal(plan.kind, 'pro'); assert.equal(await plan.check(), false)
  const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }
  const r = await plan.ask({ model: CLAUDE, messages: ask([{ type: 'text', text: 'How deep?' }, picture]), schema: {} })
  assert.equal(r.data.key, ''); assert.deepEqual(r.data.kinds, ['text', 'image'])
  assert.equal(after(r.data.a, '--model'), 'claude-sonnet-5-6'); assert.equal(after(r.data.a, '--tools'), ''); assert.ok(r.data.a.includes('--safe-mode'))
  assert.ok(!r.data.a.join(' ').includes('How deep?'))
  assert.deepEqual([r.in, r.out, r.cost, plan.used], [7, 5, 0, { hours: .4, week: .2 }])
  delete process.env.ANTHROPIC_API_KEY
})

test('Claude plan: says what’s wrong, and stops at the limit without paying', async () => {
  const plan = new ClaudePlan({ app: 'test', bin: claude }), say = t => plan.ask({ model: CLAUDE, messages: ask(t), schema: {} })
  await assert.rejects(say('SIGNED OUT'), e => e.kind === 'plan' && /isn’t signed in.*type claude/.test(e.message))
  await assert.rejects(say('NONSENSE'), { kind: 'parse' })
  await assert.rejects(say('OVER'), /reached its limit until/)
  await assert.rejects(async () => say('again'), /limit/)
  await assert.rejects(async () => new ClaudePlan({ bin: '/no/claude' }).ask({ model: CLAUDE, messages: ask('x'), schema: {} }), /isn’t installed/)
})

const log = path.join(tmp, 'log'), REAL = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/Real-1_a=', FAKE = REAL.replace('Real', 'Fake')
const agy = program('agy', `
const fs = require('fs'), a = process.argv.slice(2), out = o => console.log(JSON.stringify(o)), over = fs.existsSync('${log}.over')
if (a[0] === 'usage') { out({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: .9, reset_time: '2099-01-01T00:00:00Z' }, { window: '5h', remaining_fraction: over ? undefined : .75, reset_time: new Date(Date.now() + 36e5).toISOString() }] }] } } }); process.exit() }
if (a[0] === 'conversations') { fs.appendFileSync('${log}', a.join(' ')); process.exit() }
let b = ''; process.stdin.on('data', d => b += d).on('end', () => {
  const t = JSON.parse(b).message.content.map(x => x.text).join(' ')
  out({ event: 'init', conversation_id: '00000000-0000-4000-8000-000000000000' })
  if (t === 'OVER') { fs.writeFileSync('${log}.over', ''); out({ event: 'result', result: { status: 'ERROR', error: 'quota exhausted' } }); process.exit(1) }
  out({ event: 'result', result: { status: 'SUCCESS', usage: { input_tokens: 10, output_tokens: 5 }, structured_output: { a, dir: process.cwd(), agent: fs.readFileSync('.agents/agents/own-ai.md', 'utf8'), links: ['${REAL}', '${FAKE}'] } } })
})`)

test('Google plan: only the tools it needs, real links, nothing left behind, and it stops at the limit', async () => {
  const plan = new GooglePlan({ app: 'test', bin: agy }), was = globalThis.fetch
  globalThis.fetch = async u => ({ headers: new Headers(u === REAL ? { location: 'https://a.example/p' } : {}) })
  try {
    await plan.check(); assert.deepEqual([plan.kind, plan.used.hours], ['google', .25])
    const r = await plan.ask({ model: GEMINI, messages: ask('How deep?'), schema: {}, effort: 'low' })
    assert.equal(after(r.data.a, '--model'), 'gemini-4-neon-low'); assert.ok(!r.data.a.join(' ').includes('How deep?'))
    assert.match(r.data.agent, /tools:\n {2}- finish\nexcludeDefaultComponents: true/); assert.match(r.data.agent, /Be brief\./)
    assert.equal(JSON.parse(after(r.data.a, '--settings')).useG1Credits, false)
    assert.deepEqual([r.data.links, r.found], [['https://a.example/p', ''], [{ title: '', url: 'https://a.example/p' }]])
    assert.equal(fs.existsSync(r.data.dir), false)
    for (let i = 0; i < 100 && !fs.existsSync(log); i++) await new Promise(r => setTimeout(r, 20))
    assert.match(fs.readFileSync(log, 'utf8'), /clean --yes 00000000-/)
    await assert.rejects(plan.ask({ model: GEMINI, messages: ask('OVER'), schema: {} }), /Google plan has reached its limit until/)
  } finally { globalThis.fetch = was }
})

test('OpenRouter: asks privately, reads the answer, and explains failures', async () => {
  const sent = [], answers = []
  const or = new OpenRouter({ app: 'test', key: () => 'k', fetch: async (url, o) => { sent.push({ url, ...JSON.parse(o.body || '{}') }); const [status, body] = answers.shift(); return Response.json(body, { status }) } })
  answers.push([200, { choices: [{ finish_reason: 'stop', message: { content: '```json\n{"x":1}\n```' } }], usage: { prompt_tokens: 9, completion_tokens: 2, cost: .01 } }])
  const r = await or.ask({ model: CLAUDE, messages: ask('hi'), schema: { type: 'object' } })
  assert.deepEqual([r.data, r.cost], [{ x: 1 }, .01])
  assert.equal(sent[0].provider.data_collection, 'deny'); assert.deepEqual(sent[0].messages[0].content[0].cache_control, { type: 'ephemeral' })
  answers.push([200, { choices: [{ finish_reason: 'length', message: { content: '{"x"' } }] }]); await assert.rejects(or.ask({ model: GEMINI, messages: ask('hi'), schema: {} }), { kind: 'length' })
  answers.push([402, {}]); await assert.rejects(or.ask({ model: GEMINI, messages: ask('hi'), schema: {} }), { kind: 'credit' })
  await assert.rejects(new OpenRouter({ key: () => '' }).ask({ model: GEMINI, messages: ask('hi'), schema: {} }), { kind: 'key' })
})

test('ways: lists each way, whether it’s ready, and only the models it can reach', async () => {
  const ai = new OwnAI({ app: 'test', programs: { claude, google: '/no/agy' } })
  assert.equal(await ai.check(), true)
  const [c, g, o] = ai.ways()
  assert.deepEqual([c.ready, g.installed, g.ready, o.ready], [true, false, false, false])
  assert.ok(c.models.every(m => m.id.startsWith('anthropic/'))); assert.ok(o.models.length > c.models.length)
  assert.ok((await ai.ask({ way: 'claude', model: CLAUDE, messages: ask('hi'), schema: {} })).data)
})
