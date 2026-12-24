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
  requests: number
  /** Output and cache-read tokens, of `tokens`. */
  output: number
  cacheRead: number
}

export type HeatCell = {
  tokens: number
  cost: number
  requests: number
}

/** The part of a total that subagents used; the main conversations used the rest. */
export type Share = {
  tokens: number
  cost: number
  requests: number
  /** Subagent transcripts that made a request (0 where not counted). */
  agents: number
}

export type DayRow = {
  date: string
  tokens: number
  cost: number
  requests: number
  t: TokenCounts
  c: CostParts
  sub: Share
}

export type ProjectRow = {
  name: string
  tokens: number
  cost: number
  todayCost: number
  requests: number
  sessions: number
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

/** Usage from one client (desktop app, CLI, IDE, SDK), from each entry's `entrypoint`. */
export type ClientRow = {
  name: string
  tokens: number
  cost: number
  requests: number
}

/** Totals for the last `days` days, today included. */
export type RangeAgg = {
  days: number
  tokens: number
  cost: number
  requests: number
  activeDays: number
  models: ModelRow[]
  projects: ProjectRow[]
  sub: Share
  clients: ClientRow[]
}

export type LifeDay = {
  date: string
  tokens: number
  cost: number
  requests: number
}

/** Every day on record in the local transcripts (Claude Code may have deleted older ones). */
export type Life = {
  tokens: number
  cost: number
  requests: number
  activeDays: number
  firstDate: string | null
  best: { date: string; tokens: number; cost: number } | null
  /** The longest task: from a typed prompt to the last reply before a quiet spell or the next prompt. */
  longestTaskMs: number
  longestTaskAt: number | null
  longestTaskProject: string | null
  longestStreak: number
  /** Days in a row up to today (or yesterday, while today has no use yet). */
  currentStreak: number
  /** The activity grid: from the Monday 52 weeks before this week's to today. */
  days: LifeDay[]
}

export type Settings = {
  /** Open the details pane when a session starts. */
  openOnStart: boolean
  /** Draw the card and strip above the prompt. */
  showBand: boolean
  /** Days the pane's trend chart and rankings cover: 7, 30 or 90. */
  range: number
  /** What the heat map's colour measures. */
  heatMetric: 'tokens' | 'cost'
  /** The period the strip's cost figure covers: 1 (today), 7, 30 or 90 days. */
  stripPeriod: number
  /** The subscription's monthly price in USD, for the value estimate; 0 when unset. */
  plan: number
  /** The heat map's cell: an hour of the last 7 days, or a day of the last 3 months. */
  heatGrain: 'hour' | 'day'
  /** Which items the collapsed strip may show: tps, ctx, hit, five_hour, seven_day. */
  stripItems: string[]
  /** Pane sections hidden by the person (keys of SECTIONS). */
  hidden: string[]
  /** The pane's page: which sections it shows, or the settings. */
  page: 'overview' | 'detail' | 'cost' | 'history' | 'all' | 'settings'
  /** The settings page's own tab. */
  settingsTab: 'general' | 'alerts' | 'card' | 'strip' | 'pane' | 'order'
  /** What the lifetime grid colours: each day, each week's total, or the running total. */
  lifeMode: 'day' | 'week' | 'total'
  /** Percent-used thresholds of a limit window that raise a reminder (from ALERT_STEPS); empty for none. */
  alerts: number[]
  /** Also send a reminder as a native notification, not only a toast. */
  notify: boolean
  /** Extra places the usage shows: statusline (terminal), beside (next to the prompt), menu (desktop right-click), pin (a pinned status line). */
  extras: string[]
  /** What the call list shows: every call, slow first tokens, or low cache hits. */
  callFilter: 'all' | 'slow' | 'lowcache'
  /** Every pane section, in the order they are drawn (hidden ones included). */
  order: string[]
  /** How the pane draws a limit window: a ring gauge, ten cells, or one line. */
  limitStyle: 'ring' | 'cells' | 'line'
  /** The card above the prompt: the full one, or one row of meters. */
  cardStyle: 'full' | 'slim'
  /** Effects on the big figures: none, a gradient with a glow, or also a sweep of light when they change. */
  fx: 'off' | 'still' | 'motion'
}

export type Stats = {
  date: string
  updatedAt: number
  tokens: TokenCounts
  cost: CostParts
  /** Oldest first; the last is today. */
  days: DayRow[]
  /** Today's models. */
  models: ModelRow[]
  /** 7, 30 and 90 days. */
  ranges: RangeAgg[]
  /** Dates of the heat rows, oldest first; the last is today. */
  heatDays: string[]
  /** heat[day][hour] for the last 7 days. */
  heat: HeatCell[][]
  sessionTokens: number
  sessionCost: number
  sessionCalls: number
  sessionHit: number | null
  lastCall: LastCall | null
  sessions: number
  requests: number
  /** Today's subagent part. */
  sub: Share
  life: Life
  spend5h: WindowSpend | null
  spend7d: WindowSpend | null
  /** Why the whole scan failed, or null. */
  error: string | null
  /** Files the last scan could not read (tried again next time), or null. */
  skipped: string | null
}

export type LimitRow = {
  kind: string
  percentUsed: number
  resetsAt: string | null
}

/** One row of the context window's breakdown, as /context lists it. */
export type CtxPart = {
  name: string
  tokens: number
  kind: string
}

export type Live = {
  updatedAt: number
  limits: LimitRow[]
  contextTokens: number | null
  contextWindow: number
  contextPercent: number | null
  /** The window by category (an estimate); null until a breakdown was read. */
  ctxParts: CtxPart[] | null
  /** The window the breakdown measured against (may be the compaction window). */
  ctxMax: number | null
  /** The main conversation's prompt cache: warm, and when it expires. */
  cacheWarm: boolean | null
  cacheExpiresAt: number | null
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
  /** From sending the request to the first streamed piece; null when none came. */
  ttftMs: number | null
  /** The call at API list prices. */
  cost: number
}

declare module 'claude-code' {
  interface PluginState {
    'daily-tokens': {
      stats: Shaped<Stats | null>
      live: Shaped<Live | null>
      call: Shaped<Call | null>
      /** This session's main-loop calls, newest last (at most CALL_LOG). */
      calls: Shaped<Call[]>
      collapsed: boolean
      settings: Shaped<Settings>
    }
  }
}
