export type TokenCounts = {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

export type CostParts = {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

export type ModelRow = {
  model: string
  tokens: number
  cost: number
  isPriced: boolean
}

export type HourRow = {
  tokens: number
  cost: number
}

export type DayRow = {
  date: string
  tokens: number
  cost: number
}

export type WindowSpend = {
  start: number
  tokens: number
  cost: number
  requests: number
}

export type LastCall = {
  at: number
  model: string
  newTokens: number
  cachedTokens: number
  outputTokens: number
}

export type Stats = {
  date: string
  updatedAt: number
  tokens: TokenCounts
  cost: CostParts
  hours: HourRow[]
  days: DayRow[]
  models: ModelRow[]
  sessionTokens: number
  sessionCost: number
  sessionCalls: number
  sessionHit: number | null
  lastCall: LastCall | null
  sessions: number
  requests: number
  spend5h: WindowSpend | null
  spend7d: WindowSpend | null
  error: string | null
}

export type LimitRow = {
  kind: string
  percentUsed: number
  resetsAt: string | null
}

export type Live = {
  updatedAt: number
  limits: LimitRow[]
  contextTokens: number | null
  contextWindow: number
  contextPercent: number | null
}

export type Call = {
  at: number
  model: string
  durationMs: number
  outputTokens: number
  tokensPerSecond: number | null
  newTokens: number
  cachedTokens: number
  stepHit: number | null
  turnMs: number | null
  turns: number
}

declare module 'claude-code' {
  interface PluginState {
    'daily-tokens': {
      stats: Shaped<Stats | null>
      live: Shaped<Live | null>
      call: Shaped<Call | null>
      collapsed: boolean
    }
  }
}
