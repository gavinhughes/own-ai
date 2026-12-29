/** kind: 'plan', 'key', 'credit', 'model', 'network', 'length' or 'parse'. The message is written for the person using the app. */
export class AIError extends Error {
  constructor(message, kind, cost = 0) { super(message); this.kind = kind; this.cost = cost }
}
