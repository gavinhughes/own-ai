// Any AI, paid for by the reply with the person's own OpenRouter key.
import https from 'node:https'
import { AIError } from './error.mjs'

const API = 'https://openrouter.ai/api/v1'
// One search engine for every AI, so results, price and limits are the same whichever one is asked.
const SEARCH = { type: 'openrouter:web_search', parameters: { engine: 'exa', max_results: 5, max_uses: 5, max_total_results: 15 } }
const SEARCH_COST = 5 * .007, SEARCH_TOKENS = 60000
const wait = ms => new Promise(r => setTimeout(r, ms))

// Like fetch, which gives up after five minutes with no answer. Thinking hard can take longer.
const patient = (url, { method, headers, body, signal }) => new Promise((ok, no) => {
  const q = https.request(url, { method, headers, signal }, r => {
    const l = []
    r.on('data', b => l.push(b)).on('error', no).on('end', () => ok({ ok: r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(Buffer.concat(l)) }))
  })
  q.on('error', no).end(body)
})

export class OpenRouter {
  /** fetch: a stand-in for tests. */
  constructor({ app = 'own-ai', key, fetch }) { this.app = app; this.key = key; this.stand = fetch; this.prices = new Map() }
  get fetch() { return this.stand || globalThis.fetch }
  headers(key = this.key()) { return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }

  async loadPrices() {
    if (this.prices.size) return
    const r = await this.fetch(`${API}/models`, { signal: AbortSignal.timeout(20000) })
    if (!r.ok) throw new AIError('OpenRouter’s price list isn’t available right now.', 'network')
    for (const m of (await r.json()).data) this.prices.set(m.id, { in: +m.pricing.prompt, out: +m.pricing.completion })
  }

  /** Resolves to { limit, remaining, used } in dollars, or throws if the key is wrong. */
  async checkKey(key) {
    const r = await this.fetch(`${API}/key`, { headers: this.headers(key), signal: AbortSignal.timeout(15000) })
    if (r.status === 401) throw new AIError('OpenRouter doesn’t recognise that key.', 'key')
    if (!r.ok) throw new AIError('OpenRouter couldn’t check the key just now.', 'network')
    const d = (await r.json()).data
    return { limit: d.limit, remaining: d.limit_remaining, used: d.usage }
  }

  /** The most a request could cost, so an app can refuse before spending. Needs loadPrices() first. */
  worst({ model, messages, maxTokens, search }) {
    const p = this.prices.get(model)
    if (!p) throw new AIError('That AI isn’t available through OpenRouter right now.', 'model')
    let chars = 0, media = 0
    for (const m of messages) for (const c of [].concat(m.content)) typeof c === 'string' ? chars += c.length : c.type === 'text' ? chars += c.text.length : media++
    return (chars / 3 + media * 30000 + (search ? SEARCH_TOKENS : 0)) * p.in * 1.25 + maxTokens * p.out + (search ? SEARCH_COST : 0)
  }

  async ask({ model, messages, schema, name = 'answer', maxTokens = 16000, effort = 'medium', search = false }) {
    if (!this.key()) throw new AIError('There’s no OpenRouter key yet. Add one in Settings.', 'key')
    // The instructions are often the same every time. Read again within five minutes they cost a tenth: Claude has to be asked, the
    // others do it by themselves. session_id keeps the requests going to the same place, where they're remembered.
    const [first, ...rest] = messages
    const sent = /^anthropic\//.test(model) ? [{ ...first, content: [{ type: 'text', text: first.content, cache_control: { type: 'ephemeral' } }] }, ...rest] : messages
    const body = JSON.stringify({
      model, messages: sent, session_id: this.app, max_tokens: maxTokens, reasoning: { effort, exclude: true },
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      provider: { require_parameters: true, data_collection: 'deny' }, ...(search ? { tools: [SEARCH] } : {}),
    })
    const long = effort === 'high', post = long && !this.stand ? patient : this.fetch
    let d
    for (let i = 0; ; i++) {
      let r
      try {
        r = await post(`${API}/chat/completions`, { method: 'POST', headers: this.headers(), body, signal: AbortSignal.timeout(long ? 900000 : 280000) })
        d = await r.json().catch(() => null)
      } catch (e) {
        throw new AIError((e.cause?.name || e.name) === 'TimeoutError' ? 'The AI took too long to answer.' : 'I couldn’t reach OpenRouter. Check the internet connection.', 'network')
      }
      const code = d?.error?.code || (r.ok ? 0 : r.status)
      if ((code === 429 || code >= 500) && i < 2) { await wait(1500 * 2 ** i); continue }
      if (code === 401) throw new AIError('OpenRouter didn’t accept the key.', 'key')
      if (code === 402) throw new AIError('The OpenRouter key has run out of credit or reached its own limit.', 'credit')
      if (code || !d) {
        console.error('OpenRouter error', code, d?.error?.message, JSON.stringify(d?.error?.metadata || '').slice(0, 400))
        throw new AIError('The AI service returned an error.', 'network')
      }
      break
    }
    const c = d.choices?.[0], u = d.usage || {}, p = this.prices.get(model)
    const cost = u.cost ?? (p ? (u.prompt_tokens || 0) * p.in + (u.completion_tokens || 0) * p.out : 0)
    const found = (c?.message?.annotations || []).map(a => a.url_citation).filter(x => x?.url).map(x => ({ title: x.title || '', url: x.url }))
    const meta = { model, in: u.prompt_tokens || 0, out: u.completion_tokens || 0, cost, cached: u.prompt_tokens_details?.cached_tokens || 0 }
    if (c?.finish_reason === 'length') throw Object.assign(new AIError('The answer was cut off before the end.', 'length', cost), { meta })
    try { return { data: JSON.parse(String(c.message.content).replace(/^```(?:json)?\s*|\s*```$/g, '')), found, ...meta } }
    catch { throw Object.assign(new AIError('The AI’s answer didn’t make sense to me.', 'parse', cost), { meta }) }
  }
}
