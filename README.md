# own-ai

Lets an app use the AI a person already pays for. The app makes one call; the person chooses whether it goes through their ChatGPT plan, their Claude plan, their Google plan or an OpenRouter key.

```js
import { OwnAI } from 'own-ai'

const ai = new OwnAI({ app: 'my-app', title: 'My App', folder: '/where/my-app/keeps/things', key: () => savedKey })
await ai.check()          // which plans are installed and signed in
ai.ways()                 // for your settings screen: name, ready, how much is used, models

const { data } = await ai.ask({
  way: 'claude',
  model: 'anthropic/claude-opus-5.6',
  messages: [{ role: 'system', content: 'You are brief.' }, { role: 'user', content: 'Name three rivers.' }],
  schema: { type: 'object', properties: { rivers: { type: 'array', items: { type: 'string' } } }, required: ['rivers'], additionalProperties: false },
})
```

Answers always follow the JSON Schema you pass. Errors are `AIError`s whose message can be shown to the person as it is.

## How plans work

| Way | What runs |
|---|---|
| `chatgpt` | Nothing else. The person signs in and allows it in their browser, the way [OpenAI provides for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source) |
| `claude` | [Claude Code](https://claude.com/claude-code), as the person installed it and signed in to it |
| `google` | Google's Antigravity program (`agy`), the same way |
| `openrouter` | Any model, paid for with the person's own [OpenRouter](https://openrouter.ai) key |

- Claude and Google sign-ins stay with their own programs: it never sees them, and has no sign-in for them. API keys in the environment are not passed to the programs.
- For ChatGPT, `ai.signIn('chatgpt', { open })` calls `open(url)` and resolves once the person is back. The sign-in is kept in `folder`, in a file only they can read, and `ai.signOut('chatgpt')` ends it.
- The programs get no files, no commands and none of the person's own settings. Web search is off unless you ask for it.
- At a plan's limit it stops and says so. It never moves on to something that costs money.

## Before you publish an app with this

The ChatGPT way is for open-source apps that run on the person's own computer and don't charge for it. Others have to [ask OpenAI](https://openai.com/form/sign-in-with-chatgpt-interest/). Read [their terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) and [design guidelines](https://developers.openai.com/siwc/ui-ux-guidelines).

Read each provider's current terms. As of December 2026, [Anthropic's](https://code.claude.com/docs/en/legal-and-compliance) say an app may not offer Claude sign-in or handle people's sign-ins, and that people may sign in to the unmodified Claude Code themselves. They don't say in so many words that an app like yours is fine. Leave plans off until the person turns one on, and offer the API key as well.

## Adding another AI

Add a file like `claude.mjs`: a class that extends `Plan`, with `covers(model)`, `check()` and `ask()`. Then list it in `index.mjs`.

Needs Node 22 or later. It has no dependencies. `npm test` never reaches a real AI.
