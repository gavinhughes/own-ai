// One way to ask any AI. An app creates OwnAI once, shows the person `ways()`, and calls `ask()` with the one they chose.
import { ChatGPTPlan } from './chatgpt.mjs'
import { ClaudePlan } from './claude.mjs'
import { GooglePlan } from './google.mjs'
import { OpenRouter } from './openrouter.mjs'

export { AIError } from './error.mjs'
export { Plan } from './plan.mjs'
export { ChatGPTPlan, ClaudePlan, GooglePlan, OpenRouter }
export const EFFORTS = ['low', 'medium', 'high']

// Model names are OpenRouter's, whichever way they're reached.
export const MODELS = [
  { id: 'anthropic/claude-opus-5.6', name: 'Claude Opus 5.6' },
  { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6' },
  { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon' },
  { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon' },
  { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
  { id: 'openai/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
  { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol' },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7' },
]

export class OwnAI {
  /**
   * app: a short name for temporary folders, such as "anki-read".
   * key: a function that returns the person's OpenRouter key, or ''.
   * title and folder: the app's name as people know it, and where to keep the sign-in to ChatGPT. Without them that way isn't offered.
   * programs: where a program is, when it isn't in the usual places: { claude, google }.
   */
  constructor({ app, title, folder, key = () => '', programs = {} }) {
    this.key = key
    this.plans = {
      ...(title && folder ? { chatgpt: new ChatGPTPlan({ title, folder }) } : {}),
      claude: new ClaudePlan({ app, bin: programs.claude }),
      google: new GooglePlan({ app, bin: programs.google }),
    }
    this.openrouter = new OpenRouter({ app, key })
  }

  /** Looks up which plans are installed and signed in. Free, and quick. Resolves to true if anything changed. */
  async check() {
    const changed = await Promise.all(Object.values(this.plans).map(p => p.installed ? p.check() : false))
    return changed.some(Boolean)
  }

  /** Every way to reach an AI, whether or not it's ready, for the app's settings. */
  ways() {
    const plans = Object.entries(this.plans).map(([id, p]) => ({
      id, name: `${p.owner} plan`, program: p.program, signIn: p.signIn, guide: p.guide, account: p.account, installed: p.installed, ready: !!p.kind, used: p.used,
      models: p.models?.length ? p.models : MODELS.filter(m => p.covers(m.id)),
    }))
    return [...plans, { id: 'openrouter', name: 'OpenRouter', installed: true, ready: !!this.key(), used: null, models: MODELS }]
  }

  /** Only ChatGPT is signed in to from the app. open: shows a web address in the browser. other: another account than last time. */
  signIn(way, { open, other }) { return this.plans[way].signIn({ open, other }) }
  signOut(way) { return this.plans[way].signOut() }

  /**
   * way: 'chatgpt', 'claude', 'google' or 'openrouter'. messages: [{ role: 'system', content }, { role: 'user', content }]. schema: a JSON Schema.
   * Resolves to { data, found, model, in, out, cost }, or throws an AIError whose message can be shown as it is.
   * It never moves from a plan to something that costs money: the person chooses that.
   */
  ask({ way, ...request }) {
    const to = way === 'openrouter' ? this.openrouter : this.plans[way]
    if (!to) throw new Error(`Unknown way: ${way}`)
    return to.ask(request)
  }
}
