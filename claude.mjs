// Claude on the person's own Claude plan, through Claude Code. It may search the web if asked to, and nothing else: no files, no
// commands, and none of the person's own Claude Code settings, tools or memory.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AIError } from './error.mjs'
import { Plan, lines } from './plan.mjs'

const LIMIT_MS = 900000
const slug = id => id.replace(/^anthropic\//, '').replace(/\./g, '-')

const blocks = content => typeof content === 'string' ? [{ type: 'text', text: content }] : content.map(b => {
  const [, media_type, data] = (b.image_url?.url || b.file?.file_data || '').match(/^data:([^;]+);base64,(.*)$/s) || []
  return data ? { type: b.type === 'file' ? 'document' : 'image', source: { type: 'base64', media_type, data } } : b
})

// Every web page mentioned anywhere in a search result.
const pages = (x, found = []) => {
  if (x && typeof x === 'object') {
    if (typeof x.url === 'string') found.push({ title: x.title || '', url: x.url })
    for (const v of Object.values(x)) pages(v, found)
  }
  return found
}

export class ClaudePlan extends Plan {
  constructor({ app = 'own-ai', bin } = {}) {
    super({ app, bin, name: 'claude' })
    this.owner = 'Claude'
    this.program = 'Claude Code'
    this.guide = 'https://code.claude.com/docs/en/setup'
    this.signIn = 'Open Terminal, type claude, and sign in.'
  }
  covers(model) { return /^anthropic\//.test(model) }

  async check() {
    const was = this.kind
    try {
      const s = JSON.parse(await this.said(['auth', 'status']))
      this.kind = s.loggedIn && s.authMethod === 'claude.ai' && s.subscriptionType || ''
    } catch { this.kind = '' }
    return this.kind !== was
  }

  ask({ model, messages, schema, effort = 'medium', search = false }) {
    if (this.until * 1000 > Date.now()) throw this.full()
    const cwd = path.join(os.tmpdir(), `${this.app}-claude`)
    fs.mkdirSync(cwd, { recursive: true })
    const p = this.start([
      '-p', '--safe-mode', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '',
      '--model', slug(model), '--effort', effort,
      '--tools', search ? 'WebSearch' : '', ...(search ? ['--allowedTools', 'WebSearch'] : []),
      '--system-prompt', messages[0].content, '--json-schema', JSON.stringify(schema),
    ], cwd, { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000' })

    return new Promise((resolve, reject) => {
      const found = []
      let err = '', end
      const stop = e => { clearTimeout(timer); p.kill(); reject(e) }
      const timer = setTimeout(() => stop(this.slow()), LIMIT_MS)
      const flush = lines(p.stdout, l => {
        let e; try { e = JSON.parse(l) } catch { return }
        if (e.type === 'user') found.push(...pages(e.tool_use_result))
        if (e.type === 'result') end = e
        if (e.type === 'rate_limit_event') {
          const i = e.rate_limit_info || {}, w = i.unifiedWindows || {}
          this.used = { hours: w.five_hour?.utilization ?? null, week: w.seven_day?.utilization ?? null }
          // Past the plan's limit Claude Code goes on and charges for it, if the person allows that. This doesn't.
          if (i.isUsingOverage || i.status === 'rejected') { this.until = i.resetsAt || Date.now() / 1000 + 900; stop(this.full()) }
        }
      })
      p.stderr.on('data', d => err += d)
      p.on('error', () => stop(new AIError('I couldn’t start Claude Code.', 'plan')))
      p.on('close', () => {
        clearTimeout(timer)
        flush()
        const uses = Object.values(end?.modelUsage || {}), sum = k => uses.reduce((s, m) => s + (m[k] || 0), 0)
        const meta = { model, in: sum('inputTokens') + sum('cacheReadInputTokens') + sum('cacheCreationInputTokens'), out: sum('outputTokens'), cost: 0, plan: true }
        if (end && !end.is_error && end.structured_output) return resolve({ data: end.structured_output, found, ...meta })
        const said = `${end?.result || ''} ${err}`
        console.error('Claude Code', end?.subtype || 'stopped', said.slice(0, 400))
        reject(Object.assign(this.problem(said, end), end ? { meta } : {}))
      })
      p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: blocks(messages[1].content) } }) + '\n')
    })
  }

  problem(said, end) {
    if (/log ?in|authenticat|oauth/i.test(said)) { this.check(); return this.signedOut() }
    if (/limit/i.test(said)) return this.full()
    if (/structured/.test(end?.subtype || '') || end && !end.is_error) return this.confused()
    return new AIError('Claude Code stopped before it finished.', 'network')
  }
}
