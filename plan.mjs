// What running an AI on one of the person's own plans has in common: a program they installed and signed in to, run as it is.
// It keeps its own sign-in, which the app never sees.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { AIError } from './error.mjs'

// The rest of the environment is left out: an API key found there would be used, and billed, instead of the plan.
const KEPT = ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'CLAUDE_CONFIG_DIR', 'HTTPS_PROXY', 'https_proxy']

const clock = seconds => {
  const d = new Date(seconds * 1000), time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('en-US', { weekday: 'long' })}, ${time}`
}

export class Plan {
  /** A subclass sets owner, program, signIn and guide (a page about installing it), and has covers(model), check() and ask(). */
  constructor({ app, bin, name }) {
    const usual = ['.local/bin', `.${name}/local`].map(p => path.join(os.homedir(), p, name))
    this.app = app
    this.bins = bin ? [bin] : [...usual, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]
    this.kind = ''        // which plan they're signed in to, or '' if they aren't
    this.used = null      // how much of it is gone, from 0 to 1: { hours, week }
    this.until = 0        // when it starts again, once it has run out, in seconds
    this.running = new Set()
    process.on('exit', () => { for (const p of this.running) p.kill() })
  }

  get bin() { return this.bins.find(b => fs.existsSync(b)) }
  get installed() { return !!this.bin }

  start(args, cwd, env = {}) {
    if (!this.bin) throw new AIError(`${this.program} isn’t installed on this computer.`, 'plan')
    const kept = Object.fromEntries(KEPT.filter(k => process.env[k]).map(k => [k, process.env[k]]))
    const PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`
    const p = spawn(this.bin, args, { cwd, env: { ...kept, PATH, ...env } })
    this.running.add(p)
    p.on('close', () => this.running.delete(p))
    p.stdin.on('error', () => {})
    return p
  }

  /** Runs a short command that costs nothing, and gives what it said. */
  async said(args) {
    const p = this.start(args, os.tmpdir())
    let out = ''
    p.stdin.end()
    p.stdout.setEncoding('utf8').on('data', d => out += d)
    p.stderr.resume()
    const timer = setTimeout(() => p.kill(), 15000)
    await new Promise(done => p.on('error', done).on('close', done))
    clearTimeout(timer)
    return out
  }

  full() {
    const until = this.until * 1000 > Date.now() ? ` until ${clock(this.until)}` : ''
    return new AIError(`Your ${this.owner} plan has reached its limit${until}. You can wait, or choose another AI in Settings.`, 'plan')
  }
  signedOut() { return new AIError(`${this.program} isn’t signed in. ${this.signIn}`, 'plan') }
  confused() { return new AIError('The AI’s answer didn’t make sense to me.', 'parse') }
  slow() { return new AIError('The AI took too long to answer.', 'network') }
}

/** Calls each() with every complete line of a stream, and gives a function that passes on what's left at the end. */
export const lines = (stream, each) => {
  let rest = ''
  stream.setEncoding('utf8').on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); l.forEach(each) })
  return () => { if (rest) each(rest); rest = '' }
}
