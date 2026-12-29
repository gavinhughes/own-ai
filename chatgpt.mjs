// ChatGPT on the person's own ChatGPT plan, the way OpenAI lets open-source apps do it: they sign in and allow it in their browser, and
// the app asks OpenAI directly. Nothing has to be installed. See https://developers.openai.com/siwc/token-sharing-open-source
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { AIError } from './error.mjs'

const AUTH = 'https://auth.openai.com', API = 'https://api.openai.com/v1'
const PLAN = 'chatgpt.tokens.use.direct', SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`
const NEW = 'dynamic_agent_client'                 // stands in for the app's id the first time an account signs in
const LIMIT_MS = 900000, SIGN_IN_MS = 600000, EARLY_MS = 300000, MODELS_EVERY = 3600000
const OVER = /^(invalid_grant|invalid_refresh_token|token_expired|refresh_token_(expired|invalidated|reused))$/
const wait = ms => new Promise(r => setTimeout(r, ms))
const secret = () => randomBytes(32).toString('base64url')
const json = part => JSON.parse(Buffer.from(part, 'base64url'))
const page = text => `<!doctype html><meta charset="utf-8"><title>${text}</title><body style="font:17px system-ui;display:grid;place-items:center;height:90vh">${text}`

const parts = content => typeof content === 'string' ? [{ type: 'input_text', text: content }] : content.map(b =>
  b.image_url ? { type: 'input_image', image_url: b.image_url.url } : b.file ? { type: 'input_file', filename: b.file.filename || 'file.pdf', file_data: b.file.file_data } : { type: 'input_text', text: b.text })

export class ChatGPTPlan {
  owner = 'ChatGPT'
  installed = true
  used = null                // OpenAI shows it to the person, in ChatGPT's settings, and not to apps

  /** title: the app's name, as people know it. folder: where the sign-in is kept, readable only by the person. auth, api: stand-ins for tests. */
  constructor({ title, folder, auth = AUTH, api = API }) {
    Object.assign(this, { title, auth, api, file: path.join(folder, 'chatgpt.json') })
    try { this.saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.saved = {} }
    this.looked = 0
  }
  get kind() { return this.saved.refresh && this.saved.scopes.includes(PLAN) ? 'chatgpt' : '' }
  /** Who is signed in, or was last. */
  get account() { return this.saved.email || '' }
  get models() { return this.saved.models || [] }
  covers(model) { return /^openai\//.test(model) }

  save(patch) {
    this.saved = { ...this.saved, ...patch }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(`${this.file}.part`, JSON.stringify(this.saved), { mode: 0o600 })
    fs.renameSync(`${this.file}.part`, this.file)
  }

  /** Which models this account can use. It asks at most once an hour. */
  async check() {
    if (!this.kind || Date.now() - this.looked < MODELS_EVERY) return false
    const was = JSON.stringify([this.kind, this.models])
    try {
      const r = await fetch(`${this.api}/models`, { headers: { Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(15000) })
      const models = r.ok && (await r.json()).models.filter(m => m.visibility === 'list').map(m => ({ id: `openai/${m.slug}`, name: m.display_name }))
      if (models?.length) { this.looked = Date.now(); this.save({ models }) }
    } catch (e) { if (!(e instanceof AIError)) console.error('ChatGPT models', e.message) }
    return JSON.stringify([this.kind, this.models]) !== was
  }

  // MARK: signing in

  /**
   * open: shows a web address in the person's browser. other: choose another account than last time.
   * Resolves once they've signed in and allowed it. Starting again gives up on an earlier try.
   */
  async signIn({ open, other = false }) {
    this.giveUp?.()
    const old = !other && this.saved.client ? this.saved : null
    if (!this.saved.host) this.save({ host: `urn:uuid:${randomUUID()}` })
    const state = secret(), nonce = secret(), verifier = secret()
    const server = http.createServer(), stop = () => { server.close(); server.closeIdleConnections() }
    await new Promise((ok, no) => server.on('error', no).listen(0, '127.0.0.1', ok))
    const back = `http://127.0.0.1:${server.address().port}/auth/callback`
    let answer = () => {}
    try {
      const got = await new Promise((ok, no) => {
        const timer = setTimeout(() => no(new AIError('The sign-in took too long. Try again.', 'plan')), SIGN_IN_MS)
        timer.unref()
        this.giveUp = () => { clearTimeout(timer); no(new AIError('Another sign-in was started.', 'stopped')) }
        server.on('request', (q, r) => {
          const u = new URL(q.url, back)
          if (u.pathname !== '/auth/callback' || u.searchParams.get('state') !== state) return r.writeHead(404).end()
          clearTimeout(timer)
          answer = text => r.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' }).end(page(text))
          ok(u.searchParams)
        })
        open(`${this.auth}/api/accounts/authorize?` + new URLSearchParams({
          client_id: old?.client || NEW, ...(old ? {} : { agent_name_hint: this.title }), ext_agent_host_id: this.saved.host,
          ...(old?.id ? { id_token_hint: old.id } : {}), ...(old?.email ? { login_hint: old.email } : {}),
          ...(old && !old.scopes.includes(PLAN) ? { prompt: 'consent' } : {}),
          response_type: 'code', redirect_uri: back, scope: SCOPE, resource: this.api, state, nonce,
          code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }))
      })
      if (got.get('error') === 'access_denied') throw new AIError('ChatGPT wasn’t connected, because the request was turned down.', 'plan')
      const client = got.get('client_id') || old?.client
      if (got.get('error') || !got.get('code') || !client || client === NEW || old && client !== old.client) throw this.failed(got.get('error') || 'incomplete answer')
      const t = await this.post('token', { grant_type: 'authorization_code', client_id: client, code: got.get('code'), code_verifier: verifier, redirect_uri: back, resource: this.api })
      const who = await this.identity(t.id_token, client, nonce)
      if (old && who.sub !== old.sub) throw new AIError('That’s a different ChatGPT account. Choose “Use Another Account” to switch.', 'plan')
      this.save({ client, sub: who.sub, email: who.email || '', id: t.id_token, ...(old ? {} : { models: [] }), ...this.tokens(t) })
      if (!this.kind) throw new AIError('You’re signed in, but ChatGPT didn’t get your permission to use your plan here. Try again and allow it.', 'plan')
      this.looked = 0
      await this.check()
      answer(`You’re signed in. You can go back to ${this.title}.`)
    } catch (e) {
      answer(`That didn’t work. Go back to ${this.title} to see why.`)
      throw e instanceof AIError ? e : this.failed(e.message)
    } finally { stop() }
  }

  /** Ends the sign-in here and at OpenAI. The account's id stays, for the next time. */
  async signOut() {
    const { refresh, client } = this.saved
    this.save({ refresh: '', access: '', id: '', until: 0 })
    if (!refresh) return
    for (let i = 0; ; i++) {
      try {
        const at = (await (await fetch(`${this.auth}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15000) })).json()).revocation_endpoint
        const r = await fetch(at, { method: 'POST', body: new URLSearchParams({ token: refresh, token_type_hint: 'refresh_token', client_id: client }), signal: AbortSignal.timeout(15000) })
        if (r.ok) return
        throw new Error(r.status)
      } catch {
        if (i === 2) throw new AIError(`You’re signed out here, but I couldn’t tell OpenAI. To be sure, disconnect ${this.title} in ChatGPT’s settings.`, 'network')
        await wait(1000 * 2 ** i)
      }
    }
  }

  failed(why) { console.error('ChatGPT sign-in', why); return new AIError('ChatGPT couldn’t sign you in. Try again.', 'plan') }
  signedOut() { return new AIError('You’re signed out of ChatGPT. Sign in again in Settings.', 'plan') }
  tokens(t) { return { access: t.access_token, refresh: t.refresh_token, until: Date.now() + t.expires_in * 1000, scopes: String(t.scope).split(' ') } }

  async post(to, form) {
    const r = await fetch(`${this.auth}/api/accounts/oauth/${to}`, { method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(30000) })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(`${r.status} ${JSON.stringify(d.error)}`), { code: d.error?.code || d.error })
    return d
  }

  // Makes sure the answer is OpenAI's, and is for this app and this try.
  async identity(token, client, nonce) {
    const [head, body, signature] = token.split('.'), { kid, alg } = json(head), who = json(body)
    const { issuer, jwks_uri } = await (await fetch(`${this.auth}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15000) })).json()
    const jwk = (await (await fetch(jwks_uri, { signal: AbortSignal.timeout(15000) })).json()).keys.find(k => k.kid === kid)
    const good = alg === 'RS256' && jwk?.kty === 'RSA' && verify('sha256', Buffer.from(`${head}.${body}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))
    if (!good || who.iss !== issuer || ![].concat(who.aud).includes(client) || who.nonce !== nonce || who.exp * 1000 < Date.now()) throw new Error('the ID token isn’t valid')
    return who
  }

  /** A working access token. They last an hour, and each renewal replaces the old sign-in, so only one runs at a time. */
  async token(renew = false) {
    if (!this.kind) throw this.signedOut()
    if (!renew && this.saved.until - EARLY_MS > Date.now()) return this.saved.access
    this.renewing ||= this.post('token', { grant_type: 'refresh_token', client_id: this.saved.client, refresh_token: this.saved.refresh, resource: this.api })
      .then(t => this.save(this.tokens({ ...t, scope: t.scope || this.saved.scopes.join(' ') })), e => {
        if (OVER.test(e.code)) { this.save({ refresh: '', access: '', until: 0 }); throw this.signedOut() }
        console.error('ChatGPT renewal', e.message)
        throw this.away()
      }).finally(() => { this.renewing = null })
    await this.renewing
    return this.saved.access
  }

  // MARK: asking

  async ask({ model, messages, schema, name = 'answer', effort = 'medium', search = false }) {
    const body = JSON.stringify({
      model: model.replace(/^openai\//, ''), instructions: messages[0].content, input: [{ role: 'user', content: parts(messages[1].content) }],
      reasoning: { effort }, text: { format: { type: 'json_schema', name, strict: true, schema } }, ...(search ? { tools: [{ type: 'web_search' }] } : {}),
      store: false, stream: true,
    })
    const signal = AbortSignal.timeout(LIMIT_MS)
    try {
      for (let i = 0; ; i++) {
        const r = await fetch(`${this.api}/responses`, { method: 'POST', headers: { Authorization: `Bearer ${await this.token(false)}`, 'Content-Type': 'application/json' }, body, signal })
        if (r.ok) return await this.read(r, model)
        const said = await r.text()
        if (r.status === 401 && !i) { await this.token(true); continue }
        if (r.status === 503 && i < 2) { await wait(1500 * 2 ** i); continue }
        let error; try { error = JSON.parse(said).error } catch {}
        throw this.problem(error?.code, r.status, said)
      }
    } catch (e) {
      if (e instanceof AIError) throw e
      throw signal.aborted ? new AIError('The AI took too long to answer.', 'network') : this.away()
    }
  }

  async read(r, model) {
    const items = [], text = new TextDecoder()
    let rest = '', end
    for await (const chunk of r.body) {
      const l = (rest + text.decode(chunk, { stream: true })).split('\n')
      rest = l.pop()
      for (const line of l) {
        if (!line.startsWith('data:')) continue
        let e; try { e = JSON.parse(line.slice(5)) } catch { continue }
        if (e.type === 'response.output_item.done') items.push(e.item)
        if (/^response\.(completed|failed|incomplete)$/.test(e.type)) end = e
        if (e.type === 'error') throw this.problem(e.code || e.error?.code, 0, line)
      }
    }
    const d = end?.response || {}, u = d.usage || {}, meta = { model, in: u.input_tokens || 0, out: u.output_tokens || 0, cost: 0, plan: true }
    if (end?.type === 'response.failed') throw this.problem(d.error?.code, 0, JSON.stringify(d.error))
    if (end?.type === 'response.incomplete') throw Object.assign(new AIError('The answer was cut off before the end.', 'length'), { meta })
    if (!end) throw this.away()
    const content = (items.length ? items : d.output || []).filter(i => i.type === 'message').flatMap(i => i.content)
    const found = content.flatMap(c => c.annotations || []).filter(a => a.url).map(a => ({ title: a.title || '', url: a.url }))
    try { return { data: JSON.parse(content.filter(c => c.type === 'output_text').map(c => c.text).join('')), found, ...meta } }
    catch { throw Object.assign(new AIError('The AI’s answer didn’t make sense to me.', 'parse'), { meta }) }
  }

  away() { return new AIError('I couldn’t reach ChatGPT. Check the internet connection, or try again in a minute.', 'network') }
  problem(code = '', status, said) {
    console.error('ChatGPT', status, code, said.slice(0, 400))
    if (/usage_limit_exceeded$/.test(code)) return new AIError(`You’ve reached the limit of your ChatGPT plan, or the one set for ${this.title}. ChatGPT shows both under Settings > Usage.`, 'plan')
    if (/user_not_eligible$/.test(code)) return new AIError('Your ChatGPT plan or workspace can’t be used in other apps. Choose another AI in Settings.', 'plan')
    if (/unsupported_capability$|^model_not_found$/.test(code)) return new AIError('Your ChatGPT plan doesn’t offer this AI here. Choose another in Settings.', 'model')
    if (status === 401) return new AIError('ChatGPT didn’t accept your sign-in. Sign out in Settings, then sign in again.', 'plan')
    if (status === 403) return new AIError('ChatGPT doesn’t allow this here. It may not be available in your country.', 'plan')
    if (status === 503 || /unavailable$/.test(code)) return this.away()
    return new AIError('ChatGPT stopped before it finished.', 'network')
  }
}
