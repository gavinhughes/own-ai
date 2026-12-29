// Gemini on the person's own Google plan, through Google's Antigravity program. An agent made for each request holds it to searching
// the web if asked to and, when files are attached, looking at those: no other files, no commands, none of its usual tools.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AIError } from './error.mjs'
import { Plan, lines } from './plan.mjs'

const LIMIT_MS = 900000
const SETTINGS = JSON.stringify({
  agentMode: '', useG1Credits: false,      // never go on to paid credits
  permissions: { allow: [], deny: ['command(*)', 'write_file(*)', 'mcp(*)', 'execute_url(*)', 'download_url(*)'] },
})
const LINK = /https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[\w=-]+/g

// Its search gives Google's own forwarding links. Where one leads is the real page, and one the AI made up leads nowhere.
async function pages(data) {
  const s = JSON.stringify(data)
  const to = new Map(await Promise.all([...new Set(s.match(LINK))].map(async u => {
    const at = await fetch(u, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10000) }).then(r => r.headers.get('location'), () => null)
    return [u, /^https?:\/\//.test(at || '') ? at : '']
  })))
  return {
    data: JSON.parse(s.replace(LINK, u => JSON.stringify(to.get(u)).slice(1, -1))),
    found: [...to.values()].filter(Boolean).map(url => ({ title: '', url })),
  }
}

export class GooglePlan extends Plan {
  constructor({ app = 'own-ai', bin } = {}) {
    super({ app, bin, name: 'agy' })
    this.owner = 'Google'
    this.program = 'Google’s Antigravity program'
    this.guide = 'https://antigravity.google/docs/cli-install'
    this.signIn = 'Open Terminal, type agy, and sign in.'
  }
  covers(model) { return /^google\//.test(model) }

  async check() {
    const was = JSON.stringify([this.kind, this.used])
    try {
      const groups = JSON.parse(await this.said(['usage', '--json'])).command.data.groups
      const buckets = groups.find(g => /^Gemini/.test(g.name)).buckets.map(b => ({ ...b, left: b.remaining_fraction ?? 0 }))
      const used = w => { const b = buckets.find(b => b.window === w); return b ? 1 - b.left : null }
      this.kind = 'google'
      this.used = { hours: used('5h'), week: used('weekly') }
      this.until = Math.max(0, ...buckets.filter(b => b.left <= 0).map(b => Date.parse(b.reset_time) / 1000 || 0))
    } catch { this.kind = ''; this.used = null }
    return JSON.stringify([this.kind, this.used]) !== was
  }

  async ask({ model, messages, schema, effort = 'medium', search = false }) {
    if (this.until * 1000 > Date.now()) throw this.full()
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${this.app}-google-`)))
    let id = ''
    try {
      let files = 0
      const text = [].concat(messages[1].content).map(b => {
        if (typeof b === 'string') return b
        const [, type, data] = (b.image_url?.url || b.file?.file_data || '').match(/^data:[^;]+\/([a-z]+);base64,(.*)$/s) || []
        if (!data) return b.text
        const f = path.join(dir, `attached-${++files}.${type}`)
        fs.writeFileSync(f, Buffer.from(data, 'base64'))
        return `The next attached picture or PDF is ${f}. Look at it with your file tool before you answer.`
      })
      const agents = path.join(dir, '.agents/agents'), form = path.join(dir, 'answer.json')
      fs.mkdirSync(agents, { recursive: true })
      fs.writeFileSync(form, JSON.stringify(schema))
      const tools = ['finish', ...(search ? ['search_web'] : []), ...(files ? ['view_file'] : [])]
      fs.writeFileSync(path.join(agents, 'own-ai.md'), [
        '---', 'name: own-ai', 'description: Answers one request', 'tools:', ...tools.map(t => `  - ${t}`),
        'excludeDefaultComponents: true', 'mainAgent: true', 'subagent: false', 'commandExecutionPolicy: off', '---', '',
        messages[0].content, ...(search ? ['', 'Search at most 6 times for one reply, then answer with what you have.'] : []), '',
      ].join('\n'))
      const p = this.start([
        '--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', 'own-ai',
        '--model', `${model.replace(/^google\//, '')}-${effort}`, '--settings', SETTINGS, '--disable-slash-commands', '--json-schema', form,
      ], dir)

      let err = '', end, late = false
      const timer = setTimeout(() => { late = true; p.kill() }, LIMIT_MS)
      const flush = lines(p.stdout, l => {
        let e; try { e = JSON.parse(l) } catch { return }
        if (e.event === 'init') id = e.conversation_id
        if (e.event === 'result') end = e.result
      })
      p.stderr.on('data', d => err += d)
      p.stdin.end(JSON.stringify({ event: 'user', message: { content: text.map(text => ({ type: 'text', text })) } }) + '\n')
      const failed = await new Promise(done => p.on('error', done).on('close', () => done()))
      clearTimeout(timer)
      flush()
      if (failed) throw new AIError('I couldn’t start Google’s Antigravity program.', 'plan')
      if (late) throw this.slow()

      const u = end?.usage || {}, meta = { model, in: u.input_tokens || 0, out: u.output_tokens || 0, cost: 0, plan: true }
      if (end?.status === 'SUCCESS' && end.structured_output) return { ...await pages(end.structured_output), ...meta }
      const said = `${end?.error || ''} ${err}`
      console.error('Antigravity', end?.status || 'stopped', said.slice(0, 400))
      throw Object.assign(await this.problem(said, end), end ? { meta } : {})
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      if (/^[0-9a-f-]{36}$/.test(id)) this.forget(id)
      this.check()
    }
  }

  async problem(said, end) {
    if (/quota|limit|exhausted/i.test(said)) { await this.check(); return this.full() }      // check: when it starts again
    if (/authenticat|log ?in|sign ?in/i.test(said)) return this.signedOut()
    if (/not recognized as a known model/.test(said)) return new AIError('Your Google plan doesn’t offer this Gemini any more. Choose another AI in Settings.', 'plan')
    if (end?.status === 'SUCCESS') return this.confused()
    return new AIError('Google’s Antigravity program stopped before it finished.', 'network')
  }

  // It keeps every conversation. Keeping a record is the app's business.
  async forget(id) {
    await this.said(['conversations', 'clean', '--yes', id]).catch(() => {})
    fs.rmSync(path.join(os.homedir(), '.gemini/antigravity-cli/brain', id), { recursive: true, force: true })
  }
}
