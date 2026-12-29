// Pretend programs stand in for Claude Code and Antigravity, and a pretend OpenAI for the real one, so nothing here reaches an AI or a plan.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { ChatGPTPlan, ClaudePlan, GooglePlan, OpenRouter, OwnAI } from '../index.mjs'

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

// OpenAI's sign-in and its API. What it was asked is in `asked`, and `next` changes how it answers.
async function openai(t) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
  const me = { asked: [], next: {}, sub: 'me', scope: 'openid email chatgpt.tokens.use.direct', renewals: 0 }, codes = new Map()
  const server = http.createServer(async (q, r) => {
    let b = ''; for await (const d of q) b += d
    const u = new URL(q.url, me.url), say = (o, status = 200) => r.writeHead(status).end(JSON.stringify(o))
    if (u.pathname === '/.well-known/openid-configuration') return say({ issuer: 'https://openai.test', jwks_uri: `${me.url}/keys`, revocation_endpoint: `${me.url}/revoke` })
    if (u.pathname === '/keys') return say({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] })
    if (u.pathname === '/revoke') { me.revoked = Object.fromEntries(new URLSearchParams(b)); return r.end() }
    if (u.pathname === '/api/accounts/oauth/token') {
      const f = Object.fromEntries(new URLSearchParams(b)), t = { access_token: `a${++me.renewals}`, refresh_token: `r${me.renewals}`, expires_in: 3600, scope: me.scope }
      me.asked.push(f)
      if (me.next.token) return say({ error: me.next.token }, 400)
      if (f.grant_type === 'refresh_token') return say(t)
      const a = codes.get(f.code)
      if (createHash('sha256').update(f.code_verifier).digest('base64url') !== a.code_challenge || f.redirect_uri !== a.redirect_uri) return say({ error: 'invalid_grant' }, 400)
      const body = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://openai.test', aud: f.client_id, nonce: me.next.nonce || a.nonce, sub: me.sub, email: 'reader@example.com', exp: Date.now() / 1000 + 60 })}`
      return say({ ...t, id_token: `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}` })
    }
    if (u.pathname === '/v1/models') return say({ models: [{ slug: 'gpt-x', display_name: 'GPT X', visibility: 'list' }, { slug: 'hidden', display_name: 'H', visibility: 'hide' }] })
    const got = JSON.parse(b); me.asked.push({ ...got, token: q.headers.authorization })
    if (me.next.status) { const n = me.next; me.next = n.then || {}; return say(n.body || {}, n.status) }
    const send = o => r.write(`event: x\ndata: ${JSON.stringify(o)}\n\n`)
    if (me.next.failed) { send({ type: 'response.failed', response: { error: { code: me.next.failed } } }); return r.end() }
    send({ type: 'response.output_item.done', item: { type: 'reasoning' } })
    send({ type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'output_text', text: '{"x":"é"}', annotations: [{ type: 'url_citation', url: 'https://a.example', title: 'A' }] }] } })
    if (!me.next.cut) send({ type: 'response.completed', response: { usage: { input_tokens: 4, output_tokens: 2 } } })
    r.end()
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => { server.closeAllConnections(); server.close() })
  me.url = `http://127.0.0.1:${server.address().port}`
  // The browser: the person signs in, and is sent back to the app.
  me.browser = (more = {}) => async url => {
    const a = me.seen = Object.fromEntries(new URL(url).searchParams), code = `c${codes.size}`; codes.set(code, a)
    const back = q => fetch(`${a.redirect_uri}?${new URLSearchParams(q)}`)
    assert.equal((await back({ code: 'x', state: 'forged' })).status, 404)
    me.page = back({ state: a.state, ...(a.client_id === 'dynamic_agent_client' ? { client_id: 'oaiapp_1' } : {}), ...(more.error ? more : { code }) }).then(r => r.text())
  }
  me.plan = folder => new ChatGPTPlan({ title: 'Test App', folder, auth: me.url, api: `${me.url}/v1` })
  return me
}

test('ChatGPT plan: signs in through the browser, keeps it privately, and asks', async t => {
  const o = await openai(t), dir = path.join(tmp, 'gpt'), plan = o.plan(dir)
  assert.equal(plan.kind, ''); await assert.rejects(plan.ask({ model: 'openai/gpt-x', messages: ask('hi'), schema: {} }), /signed out/)
  await plan.signIn({ open: o.browser() })
  assert.deepEqual([o.seen.client_id, o.seen.agent_name_hint, o.seen.resource], ['dynamic_agent_client', 'Test App', `${o.url}/v1`]); assert.match(o.seen.ext_agent_host_id, /^urn:uuid:/); assert.match(await o.page, /You’re signed in/)
  assert.deepEqual([plan.kind, plan.account, plan.models], ['chatgpt', 'reader@example.com', [{ id: 'openai/gpt-x', name: 'GPT X' }]])
  assert.equal(fs.statSync(path.join(dir, 'chatgpt.json')).mode & 0o777, 0o600)
  const again = o.plan(dir), picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }
  const r = await again.ask({ model: 'openai/gpt-x', messages: ask([{ type: 'text', text: 'hi' }, picture]), schema: { type: 'object' } }), q = o.asked.at(-1)
  assert.deepEqual([r.data, r.found, r.in, r.out, r.cost], [{ x: 'é' }, [{ title: 'A', url: 'https://a.example' }], 4, 2, 0])
  assert.deepEqual([q.model, q.instructions, q.store, q.stream, q.token, q.input[0].content.map(c => c.type)], ['gpt-x', 'Be brief.', false, true, 'Bearer a1', ['input_text', 'input_image']])
})

test('ChatGPT plan: renews the sign-in once, explains failures, and signs out', async t => {
  const o = await openai(t), plan = o.plan(path.join(tmp, 'gpt2')), say = () => plan.ask({ model: 'openai/gpt-x', messages: ask('hi'), schema: {} }), error = code => ({ status: 400, body: { error: { code } } })
  await plan.signIn({ open: o.browser() })
  plan.save({ until: 0 }); await Promise.all([say(), say()]); assert.equal(o.asked.filter(a => a.grant_type === 'refresh_token').length, 1); assert.equal(plan.saved.refresh, 'r2')
  o.next = { status: 401 }; assert.ok((await say()).data); assert.equal(plan.saved.access, 'a3')
  o.next = { status: 401, then: { status: 401 } }; await assert.rejects(say(), /didn’t accept your sign-in/)
  o.next = { failed: 'subscription_sharing_usage_limit_exceeded' }; await assert.rejects(say(), e => e.kind === 'plan' && /limit of your ChatGPT plan/.test(e.message))
  o.next = error('subscription_sharing_user_not_eligible'); await assert.rejects(say(), /can’t be used in other apps/)
  o.next = { cut: true }; await assert.rejects(say(), { kind: 'network' })
  o.next = { token: 'server_error' }; plan.save({ until: 0 }); await assert.rejects(say(), { kind: 'network' }); assert.equal(plan.kind, 'chatgpt', 'a passing problem doesn’t sign anyone out')
  o.next = { token: 'refresh_token_reused' }; await assert.rejects(say(), /signed out/); assert.equal(plan.kind, '')
  o.next = {}; await plan.signIn({ open: o.browser() }); assert.deepEqual([o.seen.client_id, o.seen.login_hint, o.seen.agent_name_hint], ['oaiapp_1', 'reader@example.com', undefined])
  await plan.signOut(); assert.equal(o.revoked.client_id, 'oaiapp_1'); assert.deepEqual([plan.kind, plan.saved.access, plan.account], ['', '', 'reader@example.com'])
})

test('ChatGPT plan: a sign-in that’s refused, forged, incomplete or for someone else changes nothing', async t => {
  const o = await openai(t), plan = o.plan(path.join(tmp, 'gpt3')), go = more => plan.signIn({ open: o.browser(more) })
  await assert.rejects(go({ error: 'access_denied' }), /turned down/); assert.match(await o.page, /didn’t work/)
  o.next = { nonce: 'wrong' }; await assert.rejects(go(), /couldn’t sign you in/); assert.equal(plan.kind, '')
  o.next = {}; const scope = o.scope; o.scope = 'openid email'; await assert.rejects(go(), /permission/); assert.equal(plan.kind, '')
  o.scope = scope; await go(); assert.equal(o.seen.prompt, 'consent'); assert.equal(plan.kind, 'chatgpt')
  o.sub = 'other'; await assert.rejects(go(), /different ChatGPT account/); assert.equal(plan.saved.sub, 'me')
  await plan.signIn({ open: o.browser(), other: true }); assert.equal(plan.saved.sub, 'other')
  const first = plan.signIn({ open: () => {} }), stopped = assert.rejects(first, { kind: 'stopped' }); await new Promise(r => setTimeout(r, 50)); await go(); await stopped
})

test('ways: lists each way, whether it’s ready, and only the models it can reach', async () => {
  const ai = new OwnAI({ app: 'test', programs: { claude, google: '/no/agy' } })
  assert.equal(await ai.check(), true)
  const [c, g, o] = ai.ways(), all = new OwnAI({ app: 'test', title: 'Test', folder: tmp, programs: { claude, google: '/no/agy' } }).ways()
  assert.deepEqual([all[0].id, all[0].installed, all[0].ready], ['chatgpt', true, false]); assert.ok(all[0].models.length)
  assert.deepEqual([c.ready, g.installed, g.ready, o.ready], [true, false, false, false])
  assert.ok(c.models.every(m => m.id.startsWith('anthropic/'))); assert.ok(o.models.length > c.models.length)
  assert.ok((await ai.ask({ way: 'claude', model: CLAUDE, messages: ask('hi'), schema: {} })).data)
})
