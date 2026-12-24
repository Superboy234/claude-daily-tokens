import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Call, ClientRow, CostParts, CtxPart, DayRow, HeatCell, LastCall, Life, LifeDay, LimitRow, Live, ModelRow, Settings, Share, Stats, TokenCounts, WindowSpend } from '../types'

// Claude usage at a glance: the account's 5-hour and weekly limits (as Claude
// Code reports them), the context window, and token usage across every local
// session (subagents included) priced at Anthropic's API list prices.

const PANE = 'daily-tokens'
// The same dashboard opened in the window's full seat, and as a small widget.
const PANE_FULL = 'daily-tokens-full'
const PANE_MINI = 'daily-tokens-mini'
const PANE_IDS = [PANE, PANE_FULL, PANE_MINI]
const TITLE = 'Claude 用量'
const CHUNK = 4 * 1024 * 1024 - 1
const BUCKET = 10 * 60 * 1000 // 10-minute buckets
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const SPAN: Record<string, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY }
const LIMIT_NAME: Record<string, string> = { five_hour: '5 小时额度', seven_day: '每周额度', spend_limit: '消费额度' }

const stats = atom({ plugin: 'daily-tokens', key: 'stats' } as const, null, { shape: 'stats-9' })
const live = atom({ plugin: 'daily-tokens', key: 'live' } as const, null, { shape: 'live-2' })
const call = atom({ plugin: 'daily-tokens', key: 'call' } as const, null, { shape: 'call-2' })
const calls = atom({ plugin: 'daily-tokens', key: 'calls' } as const, [] as Call[], { shape: 'calls-1' })
const CALL_LOG = 50 // calls kept in the session's call list
const QUIET_MAX = 5 * 60 * 1000 // unchanged figures are published again after this
const SLOW_TTFT = 8000 // a first token later than this is slow
const LOW_HIT = 50 // a call with a cache hit under this (%) is a cache miss
const collapsed = atom({ plugin: 'daily-tokens', key: 'collapsed' } as const, false)

const STRIP_ITEMS: [string, string][] = [['tps', '速度'], ['ttft', '首字'], ['ctx', '上下文'], ['hit', '缓存'], ['five_hour', '5h'], ['seven_day', '7d']]
// Pane sections the person may hide.
const SECTIONS: [string, string][] = [['limits', '额度'], ['context', '上下文'], ['today', '今日'], ['calls', '调用明细'], ['week', '本周'], ['estimate', '费用估算'], ['value', '订阅价值'], ['life', '生涯'], ['heat', '热力图'], ['trend', '趋势'], ['rank', '排行']]
const SECTION_KEYS = SECTIONS.map(([k]) => k)
// Ready-made pane layouts: the sections each shows, in order; the rest are hidden.
const LAYOUTS: [string, string, string[]][] = [
  ['default', '默认', SECTION_KEYS],
  ['simple', '极简', ['limits', 'context', 'today']],
  ['cost', '费用优先', ['value', 'estimate', 'today', 'week', 'trend', 'rank', 'limits']],
  ['speed', '性能优先', ['calls', 'context', 'limits', 'today', 'heat']],
]
// The pane's pages: each shows some of the sections, so a page is short enough
// to need little scrolling and a redraw makes few charts. `all` has every one.
const PAGES: [Settings['page'], string, string[]][] = [
  ['overview', '概览', ['limits', 'context', 'today']],
  ['detail', '明细', ['calls', 'week']],
  ['cost', '费用', ['estimate', 'value', 'trend', 'rank']],
  ['history', '历史', ['life', 'heat']],
  ['all', '全部', SECTION_KEYS],
  ['settings', '设置', []],
]
const SETTINGS_TABS: [Settings['settingsTab'], string][] = [['general', '通用'], ['alerts', '提醒'], ['card', '卡片'], ['strip', '状态条'], ['pane', '样式'], ['order', '布局']]
// How the pane draws a limit window, and how tall the card above the prompt is.
const LIMIT_STYLES: [Settings['limitStyle'], string][] = [['ring', '圆环'], ['cells', '分段格'], ['line', '单行']]
const CARD_STYLES: [Settings['cardStyle'], string][] = [['full', '完整'], ['slim', '精简']]
// Effects on the big figures: none, a gradient with a glow, or also a sweep of light when they change.
const FX_STYLES: [Settings['fx'], string][] = [['off', '关'], ['still', '静态'], ['motion', '动态']]
const DEFAULT_SETTINGS: Settings = {
  openOnStart: false, showBand: true, range: 30, heatMetric: 'tokens', stripPeriod: 1, plan: 0,
  heatGrain: 'hour', stripItems: STRIP_ITEMS.map(([k]) => k), hidden: [], page: 'overview', settingsTab: 'general', lifeMode: 'day',
  alerts: [80, 95], notify: false, extras: ['statusline', 'beside', 'menu'], callFilter: 'all',
  order: SECTION_KEYS, limitStyle: 'ring', cardStyle: 'full', fx: 'motion',
}
// Reminder thresholds the pane offers, in percent used of a limit window.
const ALERT_STEPS = [50, 70, 80, 90, 95]
// Other places the usage can show, besides the band and the pane.
const EXTRAS: [string, string, string][] = [
  ['statusline', '状态栏', '终端状态栏'],
  ['beside', '胶囊', '输入框右侧'],
  ['menu', '右键菜单', '桌面版对话右键'],
  ['pin', '固定行', '没有状态栏处固定一行'],
]
const ALERTS_KEY = 'alerts-1' // in $.store: reminders already raised, shared by every session
// Monthly list prices of the Claude plans, as the pane offers them.
// Max was Max 5x; Ultra was Max 20x (renamed 2026-10-30) and has no 5-hour
// window, only the weekly one.
const PLANS: [number, string][] = [[0, '未设置'], [20, 'Pro $20'], [100, 'Max $100'], [200, 'Ultra $200']]
const ULTRA = 200

// The limit rows the chosen plan has: Ultra has no 5-hour window, so a 5h row
// (an old reading carried over by mergeLimits) is left out.
function forPlan(lv: Live | null, plan: number): Live | null {
  if (!lv || plan !== ULTRA) return lv
  return { ...lv, limits: lv.limits.filter(l => l.kind !== 'five_hour') }
}
const STRIP_PERIODS = [1, 7, 30, 90]
const STRIP_LABEL: Record<number, string> = { 1: '今日', 7: '近 1 周', 30: '近 1 月', 90: '近 3 月' }
const settings = atom({ plugin: 'daily-tokens', key: 'settings' } as const, DEFAULT_SETTINGS, { shape: 'settings-10' })
const SETTINGS_KEY = 'settings-1' // in $.store, shared by every session
const RANGES = [7, 30, 90]

// ---------------------------------------------------------------- pricing

// USD per million tokens: [input, output, cache read]. Cache writes are
// 1.25x input (5-minute TTL) and 2x input (1-hour TTL). Fast mode is 2x.
const PRICES: [RegExp, number, number, number][] = [
  [/fable-5-2|mythos-5-2/, 8, 40, 0.2],
  [/fable-5-1|mythos-5-1/, 10, 50, 0.25],
  [/fable-5|mythos-5/, 10, 50, 1],
  [/opus-5-5/, 4, 20, 0.2],
  [/opus-5|opus-4-[5-9]/, 5, 25, 0.5],
  [/opus-4|opus-3/, 15, 75, 1.5],
  [/sonnet-5-5/, 2, 10, 0.1],
  [/sonnet-5/, 2, 10, 0.2],
  [/sonnet-4|sonnet-3/, 3, 15, 0.3],
  [/haiku-5-5/, 0.1, 0.5, 0.01],
  [/haiku-4/, 1, 5, 0.1],
  [/haiku-3/, 0.8, 4, 0.08],
]
const FALLBACK: [number, number, number] = [4, 20, 0.2] // priced as Opus 5.5

function priceOf(model: string): { p: [number, number, number]; isPriced: boolean } {
  for (const [re, i, o, r] of PRICES) if (re.test(model)) return { p: [i, o, r], isPriced: true }
  return { p: FALLBACK, isPriced: false }
}

// A reply's cost by kind at list prices, from its API usage.
function costOf(model: string, u: any): { c: CostParts; isPriced: boolean } {
  const write = u.cache_creation_input_tokens || 0
  const write1h = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens || 0)
  const { p, isPriced } = priceOf(model)
  const fast = u.speed === 'fast' ? 2 : 1
  const pi = (p[0] * fast) / 1e6, po = (p[1] * fast) / 1e6, pr = (p[2] * fast) / 1e6
  return {
    isPriced,
    c: {
      input: (u.input_tokens || 0) * pi,
      cacheWrite: (write - write1h) * pi * 1.25 + write1h * pi * 2,
      cacheRead: (u.cache_read_input_tokens || 0) * pr,
      output: (u.output_tokens || 0) * po,
    },
  }
}

// The client an entry came from, by its `entrypoint`.
function clientOf(entry: unknown): string {
  const ep = typeof entry === 'string' ? entry : ''
  if (ep === 'claude-desktop') return '桌面 App'
  if (ep === 'cli') return 'CLI'
  if (/vscode|cursor|windsurf/.test(ep)) return 'VS Code'
  if (/jetbrains|intellij/.test(ep)) return 'JetBrains'
  if (ep.startsWith('sdk')) return 'SDK / 无界面'
  if (/web|remote|cloud/.test(ep)) return '网页 / 云端'
  if (/mobile|ios|android/.test(ep)) return '手机'
  return ep ? ep : '未知'
}

// ---------------------------------------------------------------- scanning

type ProjectAgg = { tokens: number; cost: number; requests: number; files: Set<string> }

type Bucket = {
  t: TokenCounts
  c: CostParts
  requests: number
  models: Map<string, ModelRow>
  files: Set<string>
  projects: Map<string, ProjectAgg>
  sub: { tokens: number; cost: number; requests: number }
  clients: Map<string, { tokens: number; cost: number; requests: number }>
}

const HORIZON_DAYS = 90 // the longest range; the heat map uses the last 7
const LIFE_WEEKS = 53 // the lifetime activity grid: this week and the 52 before it
const TASK_GAP = 30 * 60 * 1000 // a quiet spell this long ends a task
const SCAN_PARALLEL = 6 // files read, or folders listed, at once
const RELIST_EVERY = 10 * 60 * 1000 // an idle project's folder
const LEAD_EVERY = 60_000 // how often one of the open sessions lists the projects
const IDLE_AFTER = 10 * 60 * 1000 // a session nobody used for this long
const IDLE_EVERY = 5 * 60 * 1000 // refreshes itself this often
const PANES_KEY = 'panes-1'

const zeroT = (): TokenCounts => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })

let state = {
  offsets: new Map<string, number>(),
  seen: new Set<string>(),
  buckets: new Map<number, Bucket>(),
  sessionTokens: 0,
  sessionCost: 0,
  sessionT: zeroT(),
  sessionCalls: 0,
  // Replies counted in this session's totals (its own file and subagents),
  // apart from `seen`: a cached scan has those replies seen already.
  sessionSeen: new Set<string>(),
  lastCall: null as LastCall | null,
  // Every day on record (all transcripts, not just the horizon), by local date.
  life: new Map<string, HeatCell>(),
  // Per main transcript: the task under way, from a prompt to its last reply.
  tasks: new Map<string, { start: number; last: number; project: string }>(),
  longestTask: null as { ms: number; start: number; project: string } | null,
  // Per session (path without .jsonl): its file's mtime when its subagents were last listed.
  subListed: new Map<string, number>(),
}
let busy = false
let turns = 0
let turnStartedAt = 0

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function midnight(ms: number): number {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

// The working folder's last segment; else the transcript's project folder.
function projectOf(e: any, file: string): string {
  const cwd = typeof e?.cwd === 'string' ? e.cwd.replace(/[\\/]+$/, '') : ''
  const name = cwd.split(/[\\/]/).pop()
  if (name) return name
  const m = file.match(/\/projects\/([^/]+)\//)
  return m?.[1] ?? '?'
}

function addEntry(e: any, file: string, isThisSession: boolean, horizon: number) {
  const msg = e?.message
  const u = msg?.usage
  if (e?.type !== 'assistant' || !u || typeof e.timestamp !== 'string') return
  const model = String(msg.model ?? 'unknown').replace(/\[.*\]$/, '')
  if (model === '<synthetic>') return
  const at = Date.parse(e.timestamp)
  if (!Number.isFinite(at)) return
  if (!file.includes('/subagents/')) extendTask(file, at, projectOf(e, file))
  // A copy of a reply in another session can carry all-zero usage: skip it
  // without marking the reply seen, so the real copy counts whichever is read first.
  if (!(u.input_tokens || u.cache_creation_input_tokens || u.cache_read_input_tokens || u.output_tokens)) return
  const key = msg.id ? seenKey(String(msg.id), String(e.requestId ?? '')) : null

  const input = u.input_tokens || 0
  const write = u.cache_creation_input_tokens || 0
  const readT = u.cache_read_input_tokens || 0
  const output = u.output_tokens || 0
  const { c, isPriced } = costOf(model, u)
  const tokens = input + write + readT + output
  const cost = c.input + c.cacheWrite + c.cacheRead + c.output
  if (isThisSession && !(key && state.sessionSeen.has(key))) {
    if (key) state.sessionSeen.add(key)
    state.sessionTokens += tokens
    state.sessionCost += cost
    state.sessionT.input += input
    state.sessionT.cacheWrite += write
    state.sessionT.cacheRead += readT
    state.sessionCalls += 1
    if (!state.lastCall || at >= state.lastCall.at) {
      state.lastCall = { at, model, newTokens: input + write, cachedTokens: readT, outputTokens: output }
    }
  }
  if (key) {
    if (state.seen.has(key)) return
    state.seen.add(key)
  }
  const date = localDate(new Date(at))
  const ld = state.life.get(date) ?? { tokens: 0, cost: 0, requests: 0 }
  ld.tokens += tokens
  ld.cost += cost
  ld.requests += 1
  state.life.set(date, ld)
  if (at < horizon) return

  const k = Math.floor(at / BUCKET) * BUCKET
  let b = state.buckets.get(k)
  if (!b) {
    b = { t: zeroT(), c: zeroT(), requests: 0, models: new Map(), files: new Set(), projects: new Map(), sub: { tokens: 0, cost: 0, requests: 0 }, clients: new Map() }
    state.buckets.set(k, b)
  }
  b.t.input += input
  b.t.cacheWrite += write
  b.t.cacheRead += readT
  b.t.output += output
  b.c.input += c.input
  b.c.cacheWrite += c.cacheWrite
  b.c.cacheRead += c.cacheRead
  b.c.output += c.output
  b.requests += 1
  b.files.add(file)
  if (file.includes('/subagents/')) {
    b.sub.tokens += tokens
    b.sub.cost += cost
    b.sub.requests += 1
  }
  const client = clientOf(e.entrypoint)
  const cl = b.clients.get(client) ?? { tokens: 0, cost: 0, requests: 0 }
  addShare(cl as Share, { tokens, cost, requests: 1 })
  b.clients.set(client, cl)
  const m = b.models.get(model) ?? { model, tokens: 0, cost: 0, isPriced, requests: 0, output: 0, cacheRead: 0 }
  m.tokens += tokens
  m.cost += cost
  m.requests += 1
  m.output += output
  m.cacheRead += readT
  b.models.set(model, m)
  const project = projectOf(e, file)
  const pa = b.projects.get(project) ?? { tokens: 0, cost: 0, requests: 0, files: new Set<string>() }
  pa.tokens += tokens
  pa.cost += cost
  pa.requests += 1
  pa.files.add(file.replace(/\/subagents\/[^/]+$/, ''))
  b.projects.set(project, pa)
}

// A task runs from a prompt to the last reply before the next prompt; a quiet
// spell longer than TASK_GAP (the person away, a background wake-up) ends it.
function extendTask(file: string, at: number, project: string) {
  const t = state.tasks.get(file)
  if (!t || at < t.start) return
  if (at - t.last > TASK_GAP) {
    state.tasks.set(file, { start: at, last: at, project })
    return
  }
  t.last = Math.max(t.last, at)
  const ms = t.last - t.start
  if (!state.longestTask || ms > state.longestTask.ms) state.longestTask = { ms, start: t.start, project: t.project }
}

// A prompt the person typed (not a tool result or an injected meta line) starts a task.
function addPrompt(e: any, file: string) {
  if (e?.type !== 'user' || e.isMeta || e.isSidechain || typeof e.timestamp !== 'string') return
  if (file.includes('/subagents/')) return
  const content = e.message?.content
  const typed = typeof content === 'string' ? !content.startsWith('<') : Array.isArray(content) && content.some((b: any) => b?.type === 'text' && !String(b.text ?? '').startsWith('<'))
  if (!typed) return
  const at = Date.parse(e.timestamp)
  if (Number.isFinite(at)) state.tasks.set(file, { start: at, last: at, project: projectOf(e, file) })
}

// UTF-8 length of a string, for turning a text read back into a byte offset.
function utf8Len(str: string): number {
  let n = 0
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) { n += 4; i++ }
    else n += 3
  }
  return n
}

// Hands each line holding "usage" (an API reply) or a user entry that is not a
// tool result to addEntry / addPrompt. Searching for the markers skips the
// rest without splitting the text into lines.
function scanText(text: string, end: number, file: string, isThisSession: boolean, horizon: number) {
  let nu = -2, np = -2, i = 0
  while (i < end) {
    if (nu !== -1 && nu < i) nu = text.indexOf('"usage"', i)
    if (np !== -1 && np < i) np = text.indexOf('"type":"user"', i)
    const at = nu < 0 ? np : np < 0 ? nu : Math.min(nu, np)
    if (at < 0 || at >= end) break
    const ls = text.lastIndexOf('\n', at) + 1
    let le = text.indexOf('\n', at)
    if (le < 0 || le > end) le = end
    i = le + 1
    const raw = text.slice(ls, le)
    if (at === np && at !== nu && raw.includes('"tool_use_id"') && !raw.includes('"usage"')) continue
    // A reply is written as several lines with one id, and resumed sessions copy
    // replies: a line whose id was seen needs no parsing, only its time.
    if (at === nu && !isThisSession && skipSeen(raw, file)) continue
    let e: any
    try { e = JSON.parse(raw) } catch { continue }
    if (e?.type === 'user') addPrompt(e, file)
    else addEntry(e, file, isThisSession, horizon)
  }
}

// The bytes of a range up to and through its last newline, read exactly from
// the range's end when the text read cannot tell (a character cut at the edge).
async function bytesThroughLastNl($: EngineInterface, file: string, offset: number, length: number, tail: string): Promise<number> {
  const m = Math.min(length, utf8Len(tail) + 8)
  const { base64 } = await $.fs.read(file, { as: 'bytes', offset: offset + length - m, length: m })
  const bytes = (Uint8Array as any).fromBase64(base64) as Uint8Array
  const nl = bytes.lastIndexOf(0x0a)
  return nl < 0 ? -1 : length - m + nl + 1
}

// The byte offset just past the next line end at or after `from`, or -1.
async function nextLineStart($: EngineInterface, file: string, from: number, size: number): Promise<number> {
  for (let at = from; at < size; at += CHUNK) {
    const { base64 } = await $.fs.read(file, { as: 'bytes', offset: at, length: Math.min(CHUNK, size - at) })
    const nl = ((Uint8Array as any).fromBase64(base64) as Uint8Array).indexOf(0x0a)
    if (nl >= 0) return at + nl + 1
  }
  return -1
}

// A reply's dedupe key, hashed (53 bits, base 36) to keep `seen` and the
// cache small: tens of thousands of replies take a few hundred KB.
function seenKey(id: string, req: string): string {
  const str = `${id}:${req}`
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const ID_RE = /"id":"(msg_[^"]+)"/
const REQ_RE = /"requestId":"([^"]*)"/
const TS_RE = /"timestamp":"([^"]+)"/
const CWD_RE = /"cwd":"((?:[^"\\]|\\.)*)"/

// True when the reply on this line was counted already; it still extends the task.
function skipSeen(raw: string, file: string): boolean {
  const id = ID_RE.exec(raw)?.[1]
  if (!id) return false
  if (!state.seen.has(seenKey(id, REQ_RE.exec(raw)?.[1] ?? ''))) return false
  if (!file.includes('/subagents/')) {
    const at = Date.parse(TS_RE.exec(raw)?.[1] ?? '')
    if (Number.isFinite(at)) {
      const raw1 = CWD_RE.exec(raw)?.[1]
      let cwd: string | undefined
      try { cwd = raw1 ? JSON.parse(`"${raw1}"`) : undefined } catch {}
      extendTask(file, at, projectOf({ cwd }, file))
    }
  }
  return true
}

// Reads what was appended since the last scan, as text (no base64 round trip),
// in ranges of up to 4 MiB that end at the last whole line.
async function scanFile($: EngineInterface, file: string, size: number, isThisSession: boolean, horizon: number) {
  let offset = state.offsets.get(file) ?? 0
  if (size < offset) offset = 0
  while (offset < size) {
    const length = Math.min(CHUNK, size - offset)
    const text: string = await $.fs.read(file, { offset, length })
    const lastNl = text.lastIndexOf('\n')
    if (lastNl < 0) {
      // A line still being written at the end: read it next time. A whole
      // range with no line end is one line over 4 MiB (a pasted image, a huge
      // tool result), never a reply's usage line: skip past it, or every
      // refresh would read this range again and never get further.
      if (offset + length >= size) break
      const after = await nextLineStart($, file, offset + length, size)
      if (after < 0) break
      offset = after
      continue
    }
    const tail = text.slice(lastNl + 1)
    const used = tail === '' ? length : !tail.includes('�') ? length - utf8Len(tail) : await bytesThroughLastNl($, file, offset, length, tail)
    if (used <= 0) break
    scanText(text, lastNl, file, isThisSession, horizon)
    offset += used
    // Kept range by range: a read that fails later resumes here.
    state.offsets.set(file, offset)
  }
  state.offsets.set(file, offset)
}

// Why a file call failed, short enough to show: the engine's message opens with
// the whole path, which used to push the reason out of view.
function whyFailed(err: unknown): string {
  const text = String((err as any)?.message ?? err)
  const code = /(?:^|:\s*)(E[A-Z]{3,})\b/.exec(text)?.[1] // after a colon: a folder may be named like one
  if (code) return code
  const rest = text.replace(/^.*?\$\.fs\.\w+\((?:[^()]|\([^()]*\))*\)\s*:?\s*/s, '').replace(/^HooksError:\s*/, '').trim()
  return (rest || text).slice(0, 80)
}

async function listJsonl($: EngineInterface, dir: string, since: number): Promise<{ path: string; size: number }[]> {
  let entries: { name: string; kind: string; size: number; mtimeMs: number }[]
  try { entries = await $.fs.list(dir) } catch { return [] }
  return entries
    .filter(f => f.kind === 'file' && f.name.endsWith('.jsonl') && f.mtimeMs >= since)
    .map(f => ({ path: `${dir}/${f.name}`, size: f.size }))
}

function claudeDir(transcriptPath: string): string | null {
  const m = transcriptPath.replace(/\\/g, '/').match(/^(.*)\/projects\/[^/]+\/[^/]+$/)
  return m?.[1] ?? null
}

// ---------------------------------------------------------------- scan cache
//
// A new session (and a hot reload) starts with empty module state, and would
// read every transcript again: on a busy machine over a gigabyte, the figures
// climbing from zero while it does. So the scan state is saved under
// ~/.claude/daily-tokens-cache/ and a new session starts from it, reading only
// what was appended since. A write is capped at 4 MiB, so the state is split
// into parts; the manifest naming them is renamed into place last, so a reader
// sees a whole generation or none. Anything that does not check out is ignored
// and the scan starts over.

// Bump when the cached fields or their meaning change; the prices are folded in,
// so a new price table rescans with it.
const CACHE_V = `scan-1|${PRICES.map(p => p.slice(1).join('/')).join(',')}|${FALLBACK.join('/')}`
const CACHE_PART = 3 * 1024 * 1024 // characters a part (ASCII: bytes)
const CACHE_MAX_PARTS = 40
const CACHE_EVERY = 60_000 // the most often a session saves

let cacheSavedAt = 0
let cacheGen = ''

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length < 4096
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

// JSON with every non-ASCII character escaped, so a part's characters are its
// bytes and a range read never cuts one.
const asciiJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)

function dumpState(): unknown {
  const files: string[] = []
  const fileNo = new Map<string, number>()
  const fid = (f: string) => {
    let n = fileNo.get(f)
    if (n === undefined) { n = files.length; files.push(f); fileNo.set(f, n) }
    return n
  }
  const offsets = [...state.offsets].map(([f, o]) => [fid(f), o])
  const buckets = [...state.buckets].map(([k, b]) => [
    k,
    KINDS.map(x => b.t[x]),
    KINDS.map(x => b.c[x]),
    b.requests,
    [...b.models.values()].map(m => [m.model, m.tokens, m.cost, m.isPriced ? 1 : 0, m.requests, m.output, m.cacheRead]),
    [...b.files].map(fid),
    [...b.projects].map(([name, p]) => [name, p.tokens, p.cost, p.requests, [...p.files].map(fid)]),
    [b.sub.tokens, b.sub.cost, b.sub.requests],
    [...b.clients].map(([name, c]) => [name, c.tokens, c.cost, c.requests]),
  ])
  return {
    v: CACHE_V,
    at: Date.now(),
    files,
    offsets,
    seen: [...state.seen],
    buckets,
    life: [...state.life].map(([d, v]) => [d, v.tokens, v.cost, v.requests]),
    tasks: [...state.tasks].map(([f, t]) => [fid(f), t.start, t.last, t.project]),
    longest: state.longestTask ? [state.longestTask.ms, state.longestTask.start, state.longestTask.project] : null,
    subListed: [...state.subListed],
  }
}

// Fills `state` from a cached dump; false (state untouched) when it does not check out.
function loadState(o: any, horizon: number): boolean {
  if (!o || typeof o !== 'object' || o.v !== CACHE_V || !Array.isArray(o.files) || !o.files.every(isStr)) return false
  const files: string[] = o.files
  const file = (n: unknown) => (isNum(n) && n >= 0 && n < files.length ? files[n]! : null)
  const next = {
    offsets: new Map<string, number>(),
    seen: new Set<string>(),
    buckets: new Map<number, Bucket>(),
    life: new Map<string, HeatCell>(),
    tasks: new Map<string, { start: number; last: number; project: string }>(),
    longestTask: null as { ms: number; start: number; project: string } | null,
    subListed: new Map<string, number>(),
  }
  for (const r of arr(o.offsets)) {
    const [n, off] = arr(r)
    const f = file(n)
    if (f !== null && isNum(off) && off >= 0) next.offsets.set(f, off)
  }
  for (const k of arr(o.seen)) if (typeof k === 'string' && k.length <= 16) next.seen.add(k)
  const counts = (v: unknown) => {
    const a = arr(v)
    return a.length === 4 && a.every(isNum) ? { input: a[0] as number, cacheWrite: a[1] as number, cacheRead: a[2] as number, output: a[3] as number } : null
  }
  for (const r of arr(o.buckets)) {
    const [k, t, c, requests, models, bfiles, projects, sub, clients] = arr(r)
    const tt = counts(t), cc = counts(c)
    const sb = arr(sub)
    if (!isNum(k) || k < horizon || !tt || !cc || !isNum(requests) || sb.length !== 3 || !sb.every(isNum)) continue
    const b: Bucket = {
      t: tt, c: cc, requests,
      models: new Map(), files: new Set(), projects: new Map(),
      sub: { tokens: sb[0] as number, cost: sb[1] as number, requests: sb[2] as number },
      clients: new Map(),
    }
    for (const m of arr(models)) {
      const [model, tokens, cost, priced, req, output, cacheRead] = arr(m)
      if (isStr(model) && [tokens, cost, req, output, cacheRead].every(isNum)) {
        b.models.set(model, { model, tokens: tokens as number, cost: cost as number, isPriced: priced === 1, requests: req as number, output: output as number, cacheRead: cacheRead as number })
      }
    }
    for (const n of arr(bfiles)) { const f = file(n); if (f !== null) b.files.add(f) }
    for (const pr of arr(projects)) {
      const [name, tokens, cost, req, pf] = arr(pr)
      if (!isStr(name) || ![tokens, cost, req].every(isNum)) continue
      const set = new Set<string>()
      for (const n of arr(pf)) { const f = file(n); if (f !== null) set.add(f) }
      b.projects.set(name, { tokens: tokens as number, cost: cost as number, requests: req as number, files: set })
    }
    for (const cl of arr(clients)) {
      const [name, tokens, cost, req] = arr(cl)
      if (isStr(name) && [tokens, cost, req].every(isNum)) b.clients.set(name, { tokens: tokens as number, cost: cost as number, requests: req as number })
    }
    next.buckets.set(k, b)
  }
  for (const r of arr(o.life)) {
    const [d, tokens, cost, req] = arr(r)
    if (typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && [tokens, cost, req].every(isNum)) next.life.set(d, { tokens: tokens as number, cost: cost as number, requests: req as number })
  }
  for (const r of arr(o.tasks)) {
    const [n, start, last, project] = arr(r)
    const f = file(n)
    if (f !== null && isNum(start) && isNum(last) && isStr(project)) next.tasks.set(f, { start, last, project })
  }
  const lt = arr(o.longest)
  if (lt.length === 3 && isNum(lt[0]) && isNum(lt[1]) && isStr(lt[2])) next.longestTask = { ms: lt[0], start: lt[1], project: lt[2] }
  for (const r of arr(o.subListed)) {
    const [base, mtime] = arr(r)
    if (isStr(base) && isNum(mtime)) next.subListed.set(base, mtime)
  }
  Object.assign(state, next)
  return true
}

// Reads the newest whole cache generation into `state`, unless `state` holds it
// already; true when it did. This session's own files (`mine`) go on from where
// both the cache and this session have read them, so its totals miss nothing:
// a reply read twice is counted once.
async function loadCache($: EngineInterface, root: string, horizon: number, mine: string): Promise<boolean> {
  const dir = `${root}/daily-tokens-cache`
  try {
    const manifest = JSON.parse(await $.fs.read(`${dir}/manifest.json`)) as { v?: unknown; gen?: unknown; parts?: unknown }
    if (manifest.v !== CACHE_V || typeof manifest.gen !== 'string' || !/^[a-z0-9]{1,20}$/.test(manifest.gen)) return false
    const parts = manifest.parts
    if (!isNum(parts) || parts < 1 || parts > CACHE_MAX_PARTS || manifest.gen === cacheGen) return false
    let text = ''
    for (let i = 0; i < parts; i++) text += await $.fs.read(`${dir}/${manifest.gen}-${i}.json`)
    const had = state.offsets
    if (!loadState(JSON.parse(text), horizon)) return false
    cacheGen = manifest.gen
    for (const [f, at] of [...state.offsets]) if (f === `${mine}.jsonl` || f.startsWith(`${mine}/`)) state.offsets.set(f, Math.min(at, had.get(f) ?? 0))
    state.subListed.delete(mine)
    return true
  } catch {
    return false // none yet, a part another session removed, or not whole
  }
}

async function saveCache($: EngineInterface, root: string): Promise<void> {
  const now = Date.now()
  if (now - cacheSavedAt < CACHE_EVERY) return
  const dir = `${root}/daily-tokens-cache`
  // Every open session scans the same files: one fresh copy a minute is enough.
  if (cacheSavedAt > 0) {
    try {
      const { mtimeMs } = await $.fs.stat(`${dir}/manifest.json`)
      if (now - mtimeMs >= 0 && now - mtimeMs < CACHE_EVERY / 2) return
    } catch {}
  }
  cacheSavedAt = now
  const text = asciiJson(dumpState())
  const parts = Math.ceil(text.length / CACHE_PART)
  if (parts > CACHE_MAX_PARTS) return
  const gen = now.toString(36)
  try {
    for (let i = 0; i < parts; i++) await $.fs.write(`${dir}/${gen}-${i}.json`, text.slice(i * CACHE_PART, (i + 1) * CACHE_PART))
    await $.fs.write(`${dir}/manifest.tmp-${gen}`, JSON.stringify({ v: CACHE_V, gen, parts }))
    await $.fs.rename(`${dir}/manifest.tmp-${gen}`, `${dir}/manifest.json`)
  } catch {
    return
  }
  // Keep the generation just replaced (a session may be reading it); remove older ones.
  const keep = new Set([gen, cacheGen])
  cacheGen = gen
  try {
    for (const f of await $.fs.list(dir)) {
      const m = /^([a-z0-9]+)-\d+\.json$|^manifest\.tmp-([a-z0-9]+)$/.exec(f.name)
      const g = m?.[1] ?? m?.[2]
      if (g && !keep.has(g) && now - f.mtimeMs > CACHE_EVERY) await $.fs.remove(`${dir}/${f.name}`).catch(() => {})
    }
  } catch {}
}

function windowStart(l: LimitRow | undefined, kind: string, now: number): number {
  const span = SPAN[kind]!
  const reset = l?.resetsAt ? Date.parse(l.resetsAt) : NaN
  return Number.isFinite(reset) ? reset - span : now - span
}

function spendSince(start: number): WindowSpend {
  const w: WindowSpend = { start, tokens: 0, cost: 0, requests: 0 }
  for (const [k, b] of state.buckets) {
    if (k + BUCKET <= start) continue
    w.tokens += b.t.input + b.t.cacheWrite + b.t.cacheRead + b.t.output
    w.cost += b.c.input + b.c.cacheWrite + b.c.cacheRead + b.c.output
    w.requests += b.requests
  }
  return w
}

const WEEK = '日一二三四五六'
const dayLabel = (date: string) => `${date.slice(5).replace('-', '/')} 周${WEEK[new Date(`${date}T12:00:00`).getDay()]}`

function addModels(into: Map<string, ModelRow>, b: Bucket) {
  for (const m of b.models.values()) {
    const r = into.get(m.model) ?? { model: m.model, tokens: 0, cost: 0, isPriced: m.isPriced, requests: 0, output: 0, cacheRead: 0 }
    r.tokens += m.tokens
    r.cost += m.cost
    r.requests += m.requests
    r.output += m.output
    r.cacheRead += m.cacheRead
    into.set(m.model, r)
  }
}

function zeroShare(): Share {
  return { tokens: 0, cost: 0, requests: 0, agents: 0 }
}

function addShare(to: Share, from: { tokens: number; cost: number; requests: number }) {
  to.tokens += from.tokens
  to.cost += from.cost
  to.requests += from.requests
}

function snapshot(lv: Live | null, error: string | null): Stats {
  const now = Date.now()
  const today0 = midnight(now)
  const tokens = zeroT()
  const cost = zeroT()
  const models = new Map<string, ModelRow>()
  type ProjAcc = { tokens: number; cost: number; todayCost: number; requests: number; files: Set<string> }
  const ranges = RANGES.map(n => ({ n, tokens: 0, cost: 0, requests: 0, models: new Map<string, ModelRow>(), projects: new Map<string, ProjAcc>(), sub: zeroShare(), agents: new Set<string>(), clients: new Map<string, ClientRow>() }))
  const files = new Set<string>()
  let requests = 0
  const sub = zeroShare()

  const days: DayRow[] = []
  for (let i = HORIZON_DAYS - 1; i >= 0; i--) {
    days.push({ date: localDate(new Date(midnight(now - i * DAY))), tokens: 0, cost: 0, requests: 0, t: zeroT(), c: zeroT(), sub: zeroShare() })
  }
  const dayIndex = new Map(days.map((d, i) => [d.date, i]))
  const heatDays = days.slice(-7).map(d => d.date)
  const heat = heatDays.map(() => Array.from({ length: 24 }, () => ({ tokens: 0, cost: 0, requests: 0 })))

  for (const [k, b] of state.buckets) {
    const bt = totalOf(b.t)
    const bc = totalOf(b.c)
    const date = localDate(new Date(k))
    const di = dayIndex.get(date)
    if (di !== undefined) {
      const d = days[di]!
      d.tokens += bt
      d.cost += bc
      d.requests += b.requests
      addShare(d.sub, b.sub)
      for (const kind of KINDS) {
        d.t[kind] += b.t[kind]
        d.c[kind] += b.c[kind]
      }
      const hi = di - (days.length - 7)
      if (hi >= 0) {
        const cell = heat[hi]![new Date(k).getHours()]!
        cell.tokens += bt
        cell.cost += bc
        cell.requests += b.requests
      }
    }
    const daysAgo = di === undefined ? Infinity : days.length - 1 - di
    for (const r of ranges) {
      if (daysAgo >= r.n) continue
      r.tokens += bt
      r.cost += bc
      r.requests += b.requests
      addShare(r.sub, b.sub)
      for (const f of b.files) if (f.includes('/subagents/')) r.agents.add(f)
      addModels(r.models, b)
      for (const [name, cl] of b.clients) {
        const row = r.clients.get(name) ?? { name, tokens: 0, cost: 0, requests: 0 }
        row.tokens += cl.tokens
        row.cost += cl.cost
        row.requests += cl.requests
        r.clients.set(name, row)
      }
      for (const [name, pa] of b.projects) {
        const p = r.projects.get(name) ?? { tokens: 0, cost: 0, todayCost: 0, requests: 0, files: new Set<string>() }
        p.tokens += pa.tokens
        p.cost += pa.cost
        if (k >= today0) p.todayCost += pa.cost
        p.requests += pa.requests
        for (const f of pa.files) p.files.add(f)
        r.projects.set(name, p)
      }
    }
    if (k < today0) continue
    for (const kind of KINDS) {
      tokens[kind] += b.t[kind]
      cost[kind] += b.c[kind]
    }
    requests += b.requests
    addShare(sub, b.sub)
    for (const f of b.files) files.add(f)
    addModels(models, b)
  }

  const l5 = lv?.limits.find(l => l.kind === 'five_hour')
  const l7 = lv?.limits.find(l => l.kind === 'seven_day')
  return {
    date: localDate(new Date(now)),
    updatedAt: now,
    tokens,
    cost,
    days,
    models: [...models.values()].sort((x, y) => y.cost - x.cost),
    ranges: ranges.map(r => ({
      days: r.n,
      tokens: r.tokens,
      cost: r.cost,
      requests: r.requests,
      activeDays: days.slice(-r.n).filter(d => d.requests > 0).length,
      models: [...r.models.values()].sort((x, y) => y.cost - x.cost),
      projects: [...r.projects]
        .map(([name, p]) => ({ name, tokens: p.tokens, cost: p.cost, todayCost: p.todayCost, requests: p.requests, sessions: p.files.size }))
        .sort((x, y) => y.cost - x.cost)
        .slice(0, 30),
      sub: { ...r.sub, agents: r.agents.size },
      clients: [...r.clients.values()].sort((x, y) => y.cost - x.cost),
    })),
    heatDays,
    heat,
    sessionTokens: state.sessionTokens,
    sessionCost: state.sessionCost,
    sessionCalls: state.sessionCalls,
    sessionHit: hitOf(state.sessionT),
    lastCall: state.lastCall,
    sessions: [...files].filter(f => !f.includes('/subagents/')).length,
    requests,
    sub: { ...sub, agents: [...files].filter(f => f.includes('/subagents/')).length },
    life: lifeOf(now),
    spend5h: spendSince(windowStart(l5, 'five_hour', now)),
    spend7d: spendSince(windowStart(l7, 'seven_day', now)),
    error,
    skipped: null,
  }
}

const dayNo = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY)

// Totals over every day on record, the streaks, and the last LIFE_WEEKS weeks
// (Monday first) for the activity grid.
function lifeOf(now: number): Life {
  let tokens = 0, cost = 0, requests = 0
  let best: Life['best'] = null
  const dates = [...state.life.keys()].filter(d => state.life.get(d)!.requests > 0).sort()
  for (const d of dates) {
    const v = state.life.get(d)!
    tokens += v.tokens
    cost += v.cost
    requests += v.requests
    if (!best || v.tokens > best.tokens) best = { date: d, tokens: v.tokens, cost: v.cost }
  }
  let longestStreak = 0, run = 0, prev = NaN
  for (const d of dates) {
    const n = dayNo(d)
    run = n === prev + 1 ? run + 1 : 1
    prev = n
    longestStreak = Math.max(longestStreak, run)
  }
  const active = new Set(dates)
  const today = localDate(new Date(now))
  let currentStreak = 0
  let cursor = midnight(now)
  if (!active.has(today)) cursor = midnight(cursor - DAY / 2)
  while (active.has(localDate(new Date(cursor)))) {
    currentStreak += 1
    cursor = midnight(cursor - DAY / 2)
  }
  const wd = (new Date(now).getDay() + 6) % 7
  const first = midnight(midnight(now) - (wd + (LIFE_WEEKS - 1) * 7) * DAY + DAY / 2)
  const days: LifeDay[] = []
  for (let t = first; t <= now; t = midnight(t + DAY + DAY / 2)) {
    const date = localDate(new Date(t))
    const v = state.life.get(date)
    days.push({ date, tokens: v?.tokens ?? 0, cost: v?.cost ?? 0, requests: v?.requests ?? 0 })
  }
  const lt = state.longestTask
  return {
    tokens, cost, requests,
    activeDays: dates.length,
    firstDate: dates[0] ?? null,
    best,
    longestTaskMs: lt?.ms ?? 0,
    longestTaskAt: lt?.start ?? null,
    longestTaskProject: lt?.project ?? null,
    longestStreak,
    currentStreak,
    days,
  }
}

// A measurement can leave out a window (after a reset the new 5-hour window has
// not started yet, or the reply carried no limits at all). Keep the 5h and 7d
// rows anyway: fall back to the last reading, and once its reset time has
// passed show it as a fresh, unstarted window (0%, no countdown).
function mergeLimits(fresh: LimitRow[], prev: LimitRow[], now: number): LimitRow[] {
  const out = fresh.slice()
  const subscribed = fresh.length > 0 || prev.length > 0
  for (const kind of ['five_hour', 'seven_day']) {
    if (out.some(l => l.kind === kind)) continue
    const p = prev.find(l => l.kind === kind)
    if (p) out.push(p)
    else if (subscribed) out.push({ kind, percentUsed: 0, resetsAt: null })
  }
  for (const p of prev) if (!out.some(l => l.kind === p.kind)) out.push(p)
  return out.map(l => {
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    return Number.isFinite(reset) && reset <= now ? { kind: l.kind, percentUsed: 0, resetsAt: null } : l
  })
}

const LIMITS_KEY = 'limits-1'

async function loadLimits($: EngineInterface): Promise<LimitRow[]> {
  try {
    const v = (await $.store.get(LIMITS_KEY)) as { limits?: LimitRow[] } | undefined
    return Array.isArray(v?.limits) ? v.limits.filter(l => typeof l?.kind === 'string' && typeof l.percentUsed === 'number') : []
  } catch {
    return []
  }
}

let savedLimits = ''

async function saveLimits($: EngineInterface, limits: LimitRow[]): Promise<void> {
  const json = JSON.stringify(limits)
  if (json === savedLimits) return
  try {
    await $.store.set(LIMITS_KEY, { at: Date.now(), limits })
    savedLimits = json
  } catch {
    // Another session holds the store's lock; the next reading saves it.
  }
}

function cleanSettings(v: any): Settings {
  const o = v && typeof v === 'object' ? v : {}
  return {
    openOnStart: typeof o.openOnStart === 'boolean' ? o.openOnStart : DEFAULT_SETTINGS.openOnStart,
    showBand: typeof o.showBand === 'boolean' ? o.showBand : DEFAULT_SETTINGS.showBand,
    range: RANGES.includes(o.range) ? o.range : DEFAULT_SETTINGS.range,
    heatMetric: o.heatMetric === 'cost' ? 'cost' : 'tokens',
    stripPeriod: STRIP_PERIODS.includes(o.stripPeriod) ? o.stripPeriod : DEFAULT_SETTINGS.stripPeriod,
    plan: PLANS.some(([v]) => v === o.plan) ? o.plan : DEFAULT_SETTINGS.plan,
    heatGrain: o.heatGrain === 'day' ? 'day' : 'hour',
    stripItems: Array.isArray(o.stripItems) ? STRIP_ITEMS.map(([k]) => k).filter(k => o.stripItems.includes(k)) : DEFAULT_SETTINGS.stripItems,
    hidden: Array.isArray(o.hidden) ? SECTIONS.map(([k]) => k).filter(k => o.hidden.includes(k)) : [],
    page: PAGES.some(([v]) => v === o.page) ? o.page : DEFAULT_SETTINGS.page,
    settingsTab: SETTINGS_TABS.some(([v]) => v === o.settingsTab) ? o.settingsTab : DEFAULT_SETTINGS.settingsTab,
    lifeMode: o.lifeMode === 'week' || o.lifeMode === 'total' ? o.lifeMode : 'day',
    alerts: Array.isArray(o.alerts) ? ALERT_STEPS.filter(n => o.alerts.includes(n)) : DEFAULT_SETTINGS.alerts,
    notify: typeof o.notify === 'boolean' ? o.notify : DEFAULT_SETTINGS.notify,
    extras: Array.isArray(o.extras) ? EXTRAS.map(([k]) => k).filter(k => o.extras.includes(k)) : DEFAULT_SETTINGS.extras,
    callFilter: o.callFilter === 'slow' || o.callFilter === 'lowcache' ? o.callFilter : 'all',
    order: cleanOrder(o.order),
    limitStyle: LIMIT_STYLES.some(([v]) => v === o.limitStyle) ? o.limitStyle : DEFAULT_SETTINGS.limitStyle,
    cardStyle: o.cardStyle === 'slim' ? 'slim' : 'full',
    fx: FX_STYLES.some(([v]) => v === o.fx) ? o.fx : DEFAULT_SETTINGS.fx,
  }
}

// Every section once: the stored order first, then any it does not name (a
// section added by a later version) in the default order.
function cleanOrder(v: unknown): string[] {
  const known = Array.isArray(v) ? v.filter((k): k is string => SECTION_KEYS.includes(k)) : []
  return [...new Set([...known, ...SECTION_KEYS])]
}

// The settings a ready-made layout stands for.
function layoutPatch(id: string): Partial<Settings> {
  const keys = LAYOUTS.find(([k]) => k === id)?.[2] ?? SECTION_KEYS
  return { order: cleanOrder(keys), hidden: SECTION_KEYS.filter(k => !keys.includes(k)) }
}

// Which ready-made layout the settings match, or '' once changed by hand.
function layoutOf(v: Settings): string {
  const shown = v.order.filter(k => !v.hidden.includes(k)).join()
  return LAYOUTS.find(([, , keys]) => keys.join() === shown)?.[0] ?? ''
}

// `key` moved one place up (-1) or down (1).
function moveKey(order: string[], key: string, by: -1 | 1): string[] {
  const i = order.indexOf(key), j = i + by
  if (i < 0 || j < 0 || j >= order.length) return order
  const out = [...order]
  out[i] = order[j]!
  out[j] = key
  return out
}

async function loadSettings($: EngineInterface): Promise<Settings> {
  let v: Settings = DEFAULT_SETTINGS
  try { v = cleanSettings(await $.store.get(SETTINGS_KEY)) } catch {}
  // A new session starts on the usage, not on the settings left open.
  if (v.page === 'settings') v = { ...v, page: DEFAULT_SETTINGS.page }
  await update($, settings, () => v)
  return v
}

async function changeSettings($: EngineInterface, patch: Partial<Settings>): Promise<void> {
  activeAt = Date.now()
  const next = cleanSettings({ ...cleanSettings(await read($, settings)), ...patch })
  await update($, settings, () => next)
  try { await $.store.set(SETTINGS_KEY, next) } catch {}
}

// With `withParts`, also reads the context window's breakdown (a local
// estimate, no request), which the periodic refresh does; other readings keep
// the last one.
async function refreshLive($: EngineInterface, withParts = false, force = false): Promise<Live | null> {
  try {
    const u = await $.session.usage(withParts ? { breakdown: 'summary' } : undefined)
    const prev = await read($, live)
    const bd = u.context.breakdown
    const lv: Live = {
      updatedAt: Date.now(),
      limits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt ?? null })),
      contextTokens: u.context.tokens ?? null,
      contextWindow: u.context.window,
      contextPercent: u.context.percent ?? null,
      ctxParts: bd
        ? bd.categories.filter(c => !c.isDeferred && c.tokens > 0).map(c => ({ name: c.name, tokens: c.tokens, kind: String(c.kind) }))
        : (prev?.ctxParts ?? null),
      ctxMax: bd ? bd.rawMaxTokens : (prev?.ctxMax ?? null),
      cacheWarm: u.promptCache ? u.promptCache.isWarm : null,
      cacheExpiresAt: u.promptCache?.expiresAt ?? null,
    }
    // The engine has limits only after an API response in this session, so a
    // new session starts with none: fall back to the last reading any session
    // saved in the shared store (mergeLimits zeroes windows that reset since).
    let prevLimits = prev?.limits ?? []
    if (prevLimits.length === 0) prevLimits = await loadLimits($)
    lv.limits = mergeLimits(lv.limits, prevLimits, lv.updatedAt)
    if (u.rateLimits.length > 0) await saveLimits($, lv.limits)
    // Unchanged readings are published once a minute, for the countdowns.
    const isSame = prev !== null && lv.updatedAt - prev.updatedAt < 55000 && JSON.stringify({ ...lv, updatedAt: 0 }) === JSON.stringify({ ...prev, updatedAt: 0 })
    if (!force) await scrollRest($)
    if (force || !isSame) await update($, live, () => lv)
    void checkAlerts($, lv).catch(() => {})
    return lv
  } catch {
    return await read($, live)
  }
}

// Every row a person scrolls makes the engine ask for the pane again, and the
// app then moves the pane to where the engine says it is: a late answer pulls
// it back. So a scroll is answered with the tree drawn last (`dashboard()`),
// and new figures wait until the scrolling rests.
const SCROLL_REST = 1200
let scrolledAt = 0
const scrollLog: { at: number; id: string; offset: number; isKept: boolean }[] = [] // for /tokens scroll

async function scrollRest($: EngineInterface): Promise<void> {
  for (let i = 0; i < 20 && Date.now() - scrolledAt < SCROLL_REST; i++) await $.clock.sleep(300)
}

function noteScroll(id: string, offset: number, isKept: boolean): void {
  const last = scrollLog.findLast(r => r.id === id)
  if (last?.offset === offset) return
  const at = Date.now()
  if (last) scrolledAt = at
  scrollLog.push({ at, id, offset, isKept })
  if (scrollLog.length > 80) scrollLog.shift()
}

// The rows the pane went through; a jump down right after a move up is marked.
function scrollText(): string {
  if (scrollLog.length < 2) return '还没有滚动记录：在面板里滚动几下再试。'
  const out: string[] = []
  scrollLog.forEach((r, i) => {
    const prev = scrollLog.slice(0, i).findLast(p => p.id === r.id)
    if (!prev) return
    const before = scrollLog.slice(0, scrollLog.indexOf(prev)).findLast(p => p.id === r.id)
    const by = r.offset - prev.offset
    const isBack = !!before && prev.offset < before.offset && by >= 2 && r.at - prev.at < 1500
    out.push(`${new Date(r.at).toTimeString().slice(0, 8)}.${String(r.at % 1000).padStart(3, '0')}  ${prev.offset} → ${r.offset}（${by > 0 ? '+' : ''}${by}）${r.isKept ? '' : ' 重画'}${isBack ? '  ← 被拉回' : ''}`)
  })
  return ['面板滚动记录（行）', ...out.slice(-40)].join('\n')
}

// Publishes a snapshot, unless it says what the last one did: each write draws
// the pane again, which a person scrolling it feels. `force` is their 刷新.
async function publish($: EngineInterface, snap: Stats, force = false): Promise<void> {
  // A window with no known reset starts "now minus its span": not a change.
  const said = (x: Stats) => JSON.stringify({ ...x, updatedAt: 0, spend5h: { ...x.spend5h, start: 0 }, spend7d: { ...x.spend7d, start: 0 } })
  const prev = await read($, stats)
  if (!force && prev && snap.updatedAt - prev.updatedAt < QUIET_MAX && said(prev) === said(snap)) return
  if (!force) await scrollRest($)
  await update($, stats, () => snap)
}

// Runs `fn` over the items, `n` at a time: each is mostly a wait for the host.
async function inParallel<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => { while (next < items.length) await fn(items[next++]!) }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
}

// Project folders as last listed: `mtimeMs` is the folder's own (it changes
// when a file is added), `newest` its latest transcript's.
const listedDirs = new Map<string, { at: number; mtimeMs: number; newest: number }>()
let refreshEndedAt = 0
let refreshMs = 0

let activeAt = Date.now() // the person's last turn or press here

// The timer's refresh. On a busy machine a scan takes long, so it rests five
// times as long as the last one took; a session left alone, or drawn nowhere,
// refreshes only now and then.
async function tick($: EngineInterface): Promise<void> {
  const now = Date.now()
  const rested = now - refreshEndedAt
  if (rested < refreshMs * 5) return
  if (rested < IDLE_EVERY) {
    if (now - activeAt > IDLE_AFTER) return
    let isDrawn = true
    try { isDrawn = (await $.session.surfaces()).length > 0 } catch {}
    if (!isDrawn) return
  }
  await refresh($)
}

// Every open session would list the same folders: one of them does it for all,
// once in LEAD_EVERY, and leaves a note of when and what it saw. The others
// take its cache. True when this session is the one.
async function takeLead($: EngineInterface, root: string, now: number): Promise<boolean> {
  try {
    const note = JSON.parse(await $.fs.read(`${root}/daily-tokens-cache/lead.json`)) as { at?: unknown; dirs?: unknown }
    if (isNum(note.at) && now >= note.at && now - note.at < LEAD_EVERY) return false
    for (const d of arr(note.dirs)) {
      const [name, at, mtimeMs, newest] = arr(d)
      if (isStr(name) && isNum(at) && isNum(mtimeMs) && isNum(newest) && at <= now && at > (listedDirs.get(name)?.at ?? 0)) listedDirs.set(name, { at, mtimeMs, newest })
    }
  } catch {} // no note yet, or one half written
  await leaveNote($, root, now)
  return true
}

async function leaveNote($: EngineInterface, root: string, at: number): Promise<void> {
  const dirs = [...listedDirs].map(([name, d]) => [name, d.at, d.mtimeMs, d.newest])
  try { await $.fs.write(`${root}/daily-tokens-cache/lead.json`, asciiJson({ at, dirs })) } catch {}
}

// Whether something on screen shows the context's parts, whose estimate costs
// the engine half a second.
async function wantsParts($: EngineInterface): Promise<boolean> {
  if (cleanSettings(await read($, settings)).hidden.includes('context')) return false
  try { return latestCard !== null || (await $.ui.panes()).length > 0 } catch { return true }
}

// Which panes each session has open, so a session started again shows them
// again. The engine's own list is what counts: it knows of the person's close,
// and a session's end stops this module before the list empties.
type OpenPanes = Record<string, { ids: string[]; at: number }>

async function openPanes($: EngineInterface): Promise<string[]> {
  try {
    const all = (await $.store.get(PANES_KEY)) as OpenPanes | undefined
    const ids = all?.[await $.session.id()]?.ids
    return Array.isArray(ids) ? ids.filter(id => PANE_IDS.includes(id)) : []
  } catch {
    return []
  }
}

let isRestored = false // before that the list is empty only because nothing opened yet

async function notePanes($: EngineInterface): Promise<void> {
  if (!isRestored) return
  try {
    const open = new Set((await $.ui.panes()).map(p => p.id))
    const ids = PANE_IDS.filter(id => open.has(id))
    if (ids.join() === (await openPanes($)).join()) return
    const sid = await $.session.id()
    const now = Date.now()
    const all = ((await $.store.get(PANES_KEY)) ?? {}) as OpenPanes
    const rows = Object.entries(all).filter(([id, v]) => id !== sid && isNum(v?.at) && now - v.at < 30 * DAY)
    if (ids.length > 0) rows.push([sid, { ids, at: now }])
    await $.store.set(PANES_KEY, Object.fromEntries(rows.sort((x, y) => y[1].at - x[1].at).slice(0, 60)))
  } catch {} // another session holds the store: the next refresh notes it
}

// A full view comes back as the dock: only a press can open one.
async function restorePanes($: EngineInterface, isDockWanted: boolean): Promise<void> {
  const had = await openPanes($)
  try {
    if (isDockWanted || had.includes(PANE) || had.includes(PANE_FULL)) await openPane($, PANE)
    if (had.includes(PANE_MINI)) await openPane($, PANE_MINI)
  } finally {
    isRestored = true
  }
  await notePanes($)
}

async function openPane($: EngineInterface, id: string): Promise<void> {
  if (id === PANE_FULL) await $.ui.open({ id, title: TITLE, placement: 'full', closeOnEscape: true })
  else if (id === PANE_MINI) await $.ui.open({ id, title: 'Claude 用量 · 小窗', placement: 'widget' })
  else await $.ui.open({ id, title: TITLE })
  activeAt = Date.now()
  await notePanes($)
  void refresh($).catch(() => {})
}

async function refresh($: EngineInterface, force = false): Promise<void> {
  if (busy) return
  busy = true
  const startedAt = Date.now()
  // Read alongside: right after a start it can take seconds, and the cached
  // figures should not wait for it.
  const reading = wantsParts($).then(isWanted => refreshLive($, isWanted, force)).catch(() => null)
  let lv: Live | null = null
  try {
    const now = Date.now()
    const horizon = midnight(now - (HORIZON_DAYS - 1) * DAY)
    for (const k of [...state.buckets.keys()]) if (k < horizon) state.buckets.delete(k)

    const { transcriptPath } = await $.session.info()
    const root = transcriptPath ? claudeDir(transcriptPath) : null
    if (!root) {
      lv = await reading
      await publish($, snapshot(lv, '找不到本地会话记录目录'), force)
      return
    }
    const mine = transcriptPath.replace(/\\/g, '/').replace(/\.jsonl$/, '')
    // A new session or a reload starts from the cache; later on this takes in
    // what the session in the lead has read since.
    const isNew = state.offsets.size === 0
    if (await loadCache($, root, horizon, mine) && isNew) {
      const seen = await read($, live)
      await update($, stats, () => snapshot(seen, null))
    }
    const isFirst = state.offsets.size === 0

    // This session's own files come first: its figures should not wait for
    // every project to be listed.
    try {
      const own = [{ path: `${mine}.jsonl`, size: (await $.fs.stat(`${mine}.jsonl`)).size }, ...await listJsonl($, `${mine}/subagents`, 0)]
      await inParallel(own.filter(f => f.size !== state.offsets.get(f.path)), SCAN_PARALLEL, f => scanFile($, f.path, f.size, true, horizon))
      if (isNew) {
        const seen = await read($, live)
        await update($, stats, () => snapshot(seen, null))
      }
    } catch {} // not written yet, or held: the next refresh tries again

    lv = await reading
    const isLead = await takeLead($, root, now)
    if (!isLead && !isFirst && !force) {
      const snap = snapshot(lv, null)
      await publish($, snap)
      await pinStatus($, snap, lv)
      return
    }
    // Only files that grew since the last scan, newest first, so today's
    // figures arrive before the lifetime totals finish on a first scan.
    type Job = { path: string; size: number; mtimeMs: number; isMine: boolean }
    const jobs: Job[] = []
    const projects = (await $.fs.list(`${root}/projects`)).filter(p => {
      if (p.kind !== 'dir') return false
      // A folder nobody works in is listed only now and then: a new transcript
      // changes the folder's time, only one resumed after hours does not.
      const was = listedDirs.get(p.name)
      return force || !was || was.mtimeMs !== p.mtimeMs || now - was.newest < 2 * HOUR || now - was.at > RELIST_EVERY
    })
    await inParallel(projects, SCAN_PARALLEL, async project => {
      const dir = `${root}/projects/${project.name}`
      let entries: { name: string; kind: string; size: number; mtimeMs: number }[]
      try { entries = await $.fs.list(dir) } catch { return }
      const dirs = new Set(entries.filter(f => f.kind === 'dir').map(f => f.name))
      let newest = 0
      for (const f of entries) {
        if (f.kind !== 'file' || !f.name.endsWith('.jsonl')) continue
        newest = Math.max(newest, f.mtimeMs)
        const path = `${dir}/${f.name}`
        const id = f.name.slice(0, -'.jsonl'.length)
        const base = `${dir}/${id}`
        const isMine = base === mine
        if (f.size !== state.offsets.get(path)) jobs.push({ path, size: f.size, mtimeMs: f.mtimeMs, isMine })
        // A session's subagents change only while it is active: list them on the
        // first scan, when the session's own file changed, or while it is recent.
        if (!dirs.has(id)) continue
        const listedAt = state.subListed.get(base)
        if (listedAt === f.mtimeMs && now - f.mtimeMs > 2 * HOUR) continue
        state.subListed.set(base, f.mtimeMs)
        for (const sub of await listJsonl($, `${base}/subagents`, 0)) {
          if (sub.size !== state.offsets.get(sub.path)) jobs.push({ path: sub.path, size: sub.size, mtimeMs: f.mtimeMs, isMine })
        }
      }
      listedDirs.set(project.name, { at: now, mtimeMs: project.mtimeMs, newest })
    })
    jobs.sort((x, y) => y.mtimeMs - x.mtimeMs)
    let shownAt = Date.now()
    // A few reads at once: each is a round trip to the host.
    // One that cannot be read now (deleted since the listing, held by another
    // program) is left for the next refresh; the rest still count.
    const failed: string[] = []
    await inParallel(jobs, SCAN_PARALLEL, async j => {
      try {
        await scanFile($, j.path, j.size, j.isMine, horizon)
      } catch (err) {
        const why = whyFailed(err)
        // List this session's subagents again next time, idle or not.
        state.subListed.delete(j.path.replace(/\/subagents\/[^/]+$/, ''))
        listedDirs.delete(j.path.slice(`${root}/projects/`.length).split('/')[0]!)
        if (why !== 'ENOENT') failed.push(why)
      }
      if (isFirst && Date.now() - shownAt > 2000) {
        shownAt = Date.now()
        await update($, stats, () => snapshot(lv, null))
      }
    })
    await leaveNote($, root, now)
    const skipped = failed.length > 0 ? `${failed.length} 个会话文件这次没读到（${[...new Set(failed)].slice(0, 2).join('、')}），下次刷新会重试` : null
    const snap: Stats = { ...snapshot(lv, null), skipped }
    await publish($, snap, force)
    await pinStatus($, snap, lv)
    if (jobs.length > 0) {
      if (isFirst) cacheSavedAt = 0
      await saveCache($, root)
    }
  } catch (err) {
    await publish($, snapshot(lv, `统计失败：${whyFailed(err)}`), force)
  } finally {
    busy = false
    void notePanes($).catch(() => {})
    refreshEndedAt = Date.now()
    refreshMs = refreshEndedAt - startedAt
  }
}

// ---------------------------------------------------------------- reminders

// Reminders raised this module run, and whether the context one was.
const alerted = new Set<string>()
let ctxAlerted = false

// A limit window that crossed one of the person's thresholds raises one
// reminder: a toast, and a native notification when they asked for one. The
// keys of those raised are kept in the shared store, so another session of the
// same window does not raise it again.
async function checkAlerts($: EngineInterface, lv: Live): Promise<void> {
  const prefs = cleanSettings(await read($, settings))
  const fresh: { key: string; text: string }[] = []
  if (prefs.alerts.length > 0) {
    for (const l of forPlan(lv, prefs.plan)?.limits ?? []) {
      if (!l.resetsAt || !SPAN[l.kind]) continue
      const step = Math.max(-1, ...prefs.alerts.filter(n => l.percentUsed >= n))
      if (step < 0) continue
      const key = `${l.kind}@${l.resetsAt}@${step}`
      if (alerted.has(key)) continue
      alerted.add(key)
      const left = fmtLeft(Date.parse(l.resetsAt) - Date.now())
      fresh.push({ key, text: `${LIMIT_NAME[l.kind] ?? l.kind}已用 ${Math.round(l.percentUsed)}%（过了 ${step}% 提醒线），${left}后重置` })
    }
  }
  if (lv.contextPercent !== null && lv.contextPercent >= 90 && !ctxAlerted) {
    ctxAlerted = true
    $.ui.toast(`上下文已用 ${Math.round(lv.contextPercent)}%，快要自动压缩了`, { timeoutMs: 6000 })
  }
  if (lv.contextPercent !== null && lv.contextPercent < 50) ctxAlerted = false
  if (fresh.length === 0) return
  // Only well-formed entries of the stored record, in an object with no prototype.
  const seen: Record<string, number> = Object.create(null)
  try {
    const got = await $.store.get(ALERTS_KEY)
    if (got && typeof got === 'object' && !Array.isArray(got)) {
      for (const [k, v] of Object.entries(got).slice(0, 500)) if (k.length < 200 && isNum(v)) seen[k] = v
    }
  } catch {}
  const now = Date.now()
  const todo = fresh.filter(f => !(f.key in seen))
  if (todo.length === 0) return
  for (const f of todo) seen[f.key] = now
  // Forget reminders of windows that ended more than 8 days ago.
  for (const k of Object.keys(seen)) if (now - seen[k]! > 8 * DAY) delete seen[k]
  try { await $.store.set(ALERTS_KEY, seen) } catch {}
  for (const f of todo) {
    $.ui.toast(`⚠ ${f.text}`, { timeoutMs: 8000 })
    if (prefs.notify) void $.ui.notify(f.text, { title: 'Claude 用量提醒', key: f.key }).catch(() => {})
  }
}

// The one-line summary the pinned status line, the menu and the report use.
function summaryLine(s: Stats | null, lv: Live | null, c: Call | null): string {
  const bits: string[] = []
  for (const l of lv?.limits ?? []) {
    if (l.kind !== 'five_hour' && l.kind !== 'seven_day') continue
    bits.push(`${l.kind === 'five_hour' ? '5h' : '7d'} ${Math.round(l.percentUsed)}%${l.resetsAt ? ` ↻${fmtReset(outlook(l, Date.now()).left, l.kind)}` : ''}`)
  }
  if (lv?.contextPercent != null) bits.push(`Ctx ${Math.round(lv.contextPercent)}%`)
  if (c?.tokensPerSecond != null) bits.push(`${Math.round(c.tokensPerSecond)} tok/s`)
  if (s) bits.push(`今日 ≈${fmtUsd(totalOf(s.cost))}`)
  return bits.join(' · ')
}

let pinned = ''

// Keeps the pinned status line (the `pin` extra) in step, or clears it.
async function pinStatus($: EngineInterface, s: Stats | null, lv: Live | null): Promise<void> {
  const prefs = cleanSettings(await read($, settings))
  const text = prefs.extras.includes('pin') ? `Claude 用量 · ${summaryLine(s, forPlan(lv, prefs.plan), await read($, call))}` : ''
  if (text === pinned) return
  pinned = text
  $.ui.status(text || undefined)
}

// ---------------------------------------------------------------- formatting

const COLORS = { input: '#5B9BF8', cacheWrite: '#EAB354', cacheRead: '#34C98E', output: '#B08DF8' }
const LABELS = { input: '输入', cacheWrite: '缓存写入', cacheRead: '缓存读取', output: '输出' }
const KINDS = ['input', 'cacheWrite', 'cacheRead', 'output'] as const
const ACCENT = '#E07A54'
const CARD_H = 176
const SLIM_H = 46 // the slim card's height
// Desktop px per reported column of the band, measured in a 150% screenshot, so
// in device px like the character widths fitStrip() compares it with.
const COL_PX = 13
const CARD_COL_PX = 8.6 // the same column in CSS px, which an Svg's width is in
// The pane's: CSS px a column (707 px at 88 columns). A measure taken from a
// screenshot has to be divided by the display's scale first.
const PANE_COL_PX = 8
const CARD_MIN_W = 480 // below this the card is laid out at 480 and scaled down
const CARD_BASE_W = 880 // above this the card also grows: laid out narrower, drawn larger
const CARD_MAX_ZOOM = 1.1
const MUTED = '#8F8C84'

// Unified dark design-system tokens (Warm Obsidian + Terracotta)
const UI = {
  bg: '#161614',
  bgTop: '#1C1B18',
  bgTile: '#1F1E1B',
  bgChip: '#262420',
  border: '#32302C',
  borderSubtle: '#282623',
  borderStrong: '#43403A',
  track: '#292724',
  tipBg: '#121110',
  tipBorder: '#43403A',
  good: '#34C98E',
  goodBorder: '#2C5E49',
  warn: '#EAB354',
  warnBorder: '#695124',
  danger: '#F06464',
  dangerBorder: '#742F2F',
  dangerBg: '#3B1919',
  dangerLight: '#FCA5A5',
  info: '#5B9BF8',
  infoLight: '#A8C8FA',
  infoBg: '#182B47',
  infoBorder: '#2F558F',
  cache: '#38C7B4',
  violet: '#B08DF8',
  violetBorder: '#644FA6',
  model: '#7595F8',
}
const MONO = "ui-monospace,'SF Mono',Consolas,monospace"

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`
  return String(n)
}

function fmtUsd(n: number): string {
  if (n > 0 && n < 0.01) return '<$0.01'
  return `$${n.toFixed(n >= 1000 ? 0 : 2)}`
}

function fmtClock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function fmtWhen(ms: number): string {
  const d = new Date(ms)
  const sameDay = localDate(d) === localDate(new Date())
  const wk = '日一二三四五六'[d.getDay()]
  return sameDay ? fmtClock(ms) : `周${wk} ${fmtClock(ms)}`
}

function fmtLeft(ms: number, short = false): string {
  if (ms <= 0) return short ? '0m' : '即将'
  const m = Math.round(ms / 60000)
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60
  if (short) return d > 0 ? `${d}d${h}h` : h > 0 ? `${h}h${mm}m` : `${mm}m`
  return d > 0 ? `${d} 天 ${h} 小时` : h > 0 ? `${h} 小时 ${mm} 分` : `${mm} 分钟`
}

const levelColor = (pct: number) => (pct >= 90 ? UI.danger : pct >= 70 ? UI.warn : UI.good)
const levelBorder = (pct: number) => (pct >= 90 ? UI.dangerBorder : pct >= 70 ? UI.warnBorder : UI.goodBorder)

function hitOf(t: TokenCounts): number | null {
  const all = t.input + t.cacheWrite + t.cacheRead
  return all > 0 ? (t.cacheRead / all) * 100 : null
}

function fmtReset(ms: number | null, kind: string): string {
  if (ms === null) return '未开始'
  const m = Math.max(0, Math.round(ms / 60000))
  if (kind === 'five_hour' || m < 1440) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
  return `${Math.round(m / 1440)}d`
}

const totalOf = (x: TokenCounts | CostParts) => x.input + x.cacheWrite + x.cacheRead + x.output

type Outlook = {
  pct: number
  resetAt: number | null
  left: number | null
  projected: number | null
  fullAt: number | null
}

function outlook(l: LimitRow, now: number): Outlook {
  const resetAt = l.resetsAt ? Date.parse(l.resetsAt) : NaN
  const span = SPAN[l.kind]
  if (!Number.isFinite(resetAt)) return { pct: l.percentUsed, resetAt: null, left: null, projected: null, fullAt: null }
  const left = resetAt - now
  if (!span) return { pct: l.percentUsed, resetAt, left, projected: null, fullAt: null }
  const elapsed = Math.max(1, span - left)
  if (elapsed < span * 0.05 || l.percentUsed <= 0) return { pct: l.percentUsed, resetAt, left, projected: null, fullAt: null }
  const rate = l.percentUsed / elapsed
  const projected = l.percentUsed + rate * Math.max(0, left)
  const toFull = (100 - l.percentUsed) / rate
  return {
    pct: l.percentUsed,
    resetAt,
    left,
    projected,
    fullAt: l.percentUsed < 100 && toFull < left ? now + toFull : null,
  }
}

function miniBar(pct: number, cells = 10): string {
  const n = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)))
  return '▰'.repeat(n) + '▱'.repeat(cells - n)
}

// A ring gauge: used share, the projected share at reset as a faint arc.
// Drawn at 80 px, two thirds of its own size, so its type is large here.
function ringSvg(pct: number, projected: number | null, key: string, fx: Fx): string {
  const R = 45, C = 2 * Math.PI * R
  const col = levelColor(pct)
  const used = Math.min(100, Math.max(0, pct)) / 100
  const proj = projected === null ? 0 : Math.min(100, Math.max(pct, projected)) / 100
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" font-family="${FONT}">`
  // subtle recessed plate + track
  s += `<circle cx="60" cy="60" r="52" fill="${UI.bgTile}" stroke="${UI.borderSubtle}" stroke-width="1"/>`
  s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${UI.track}" stroke-width="9.5"/>`
  if (proj > used) {
    s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${levelColor(projected ?? 0)}" stroke-opacity="0.26" stroke-width="9.5" stroke-linecap="round" stroke-dasharray="${(proj * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>`
  }
  if (used > 0) {
    // soft ambient halo behind the active arc
    s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${col}" stroke-opacity="0.16" stroke-width="14" stroke-linecap="round" stroke-dasharray="${Math.max(0.5, used * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>`
    s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${col}" stroke-width="9.5" stroke-linecap="round" stroke-dasharray="${Math.max(0.5, used * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>`
  }
  s += fxCss(fx) + figText('r', 60, 64, `${Math.round(pct)}%`, 27, col, fxNow(`ring:${key}`, String(Math.round(pct)), fx), { anchor: 'middle', hot: pct >= 90 })
  s += `<text x="60" y="84" text-anchor="middle" font-size="15" font-weight="500" fill="${T_DIM}">已用</text>`
  return s + '</svg>'
}

// Ten cells: the used share filled, the projected share at reset faint.
function cellsSvg(pct: number, projected: number | null): string {
  const W = 220, H = 14, n = 10, gap = 4
  const w = (W - gap * (n - 1)) / n
  const used = Math.min(100, Math.max(0, pct)) / 100
  const proj = projected === null ? 0 : Math.min(100, Math.max(0, projected)) / 100
  const col = levelColor(pct)
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`
  for (let i = 0; i < n; i++) {
    const x = i * (w + gap)
    const part = (v: number) => Math.min(1, Math.max(0, v * n - i)) * w
    s += `<rect x="${f1(x)}" y="0" width="${f1(w)}" height="${H}" rx="3" fill="${UI.track}"/>`
    if (part(proj) > part(used)) s += `<rect x="${f1(x)}" y="0" width="${f1(part(proj))}" height="${H}" rx="3" fill="${levelColor(projected ?? 0)}" fill-opacity="0.26"/>`
    if (part(used) > 0) s += `<rect x="${f1(x)}" y="0" width="${f1(part(used))}" height="${H}" rx="3" fill="${col}"/>`
  }
  return s + '</svg>'
}

// The slim card: speed, context and the limit windows as one row of meters,
// about a quarter as tall as the full card.
function slimCardSvg({ s, lv, c, now, width, zoom = 1, fx }: CardData): string {
  const W = Math.max(CARD_MIN_W, Math.round(width)), H = SLIM_H
  type Meter = { label: string; value: string; color: string; pct: number | null; note: string; hot?: boolean; to?: number | null }
  const ctx = lv?.contextPercent ?? null
  const meters: Meter[] = [
    { label: c?.ttftMs != null ? `首字 ${fmtMs(c.ttftMs)}` : '速度', value: c?.tokensPerSecond != null ? `${Math.round(c.tokensPerSecond)}` : '—', color: T_FG, pct: null, note: c?.tokensPerSecond != null ? 't/s' : '' },
    {
      label: '上下文', value: ctx !== null ? `${Math.round(ctx)}%` : '—', color: ctx !== null && ctx >= 80 ? levelColor(ctx) : UI.info, pct: ctx ?? 0,
      note: lv && lv.contextTokens !== null ? `余 ${fmtTokens(Math.max(0, lv.contextWindow - lv.contextTokens))}` : '',
    },
  ]
  const limits = (lv?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
  for (const l of limits) {
    const o = outlook(l, now)
    meters.push({ label: l.kind === 'five_hour' ? '5h' : '7d', value: `${Math.round(l.percentUsed)}%`, color: levelColor(l.percentUsed), pct: l.percentUsed, note: fmtReset(o.left, l.kind), hot: o.fullAt !== null, to: o.projected })
  }
  if (limits.length === 0) meters.push({ label: '缓存', value: s?.sessionHit != null ? `${s.sessionHit.toFixed(1)}%` : '—', color: UI.cache, pct: s?.sessionHit ?? 0, note: '' })
  // The speed has no bar, so it takes half a slot; the last meter needs no gap (14).
  const slot = (W - 32 + 14) / (meters.length - 0.5)
  let g = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${Math.round(W * zoom)}" height="${Math.round(H * zoom)}" font-family="${FONT}">`
  g += `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${UI.bg}" stroke="${UI.border}"/>` + fxCss(fx)
  let x = 16
  for (const [i, m] of meters.entries()) {
    const w = (m.pct === null ? slot / 2 : slot) - 14
    const num = 'style="font-variant-numeric:tabular-nums"'
    if (m.pct === null) {
      // The speed names itself by its unit; under it, the first token's time.
      g += figText(`m${i}`, x, 22, m.value, 15, m.color, fxNow(`slim:${i}`, m.value, fx), { tail: `<tspan font-size="11" font-weight="500" fill="${T_DIM}" dx="3">${esc(m.note)}</tspan>` })
      g += `<text x="${f1(x)}" y="37" font-size="10.5" fill="${c?.ttftMs != null && c.ttftMs >= SLOW_TTFT ? UI.warn : T_DIM}" ${num}>${esc(m.label)}</text>`
    } else {
      g += `<text x="${f1(x)}" y="22" font-size="11" font-weight="500" fill="${T_DIM}">${esc(m.label)}</text>` + figText(`m${i}`, x + textW(m.label, 11) + 6, 22, m.value, 15, m.color, fxNow(`slim:${m.label}`, m.value, fx), { hot: m.hot })
      g += `<text x="${f1(x + w)}" y="22" text-anchor="end" font-size="10.5" fill="${m.hot ? UI.danger : T_DIM}" ${num}>${esc(m.note)}</text>`
      g += `<rect x="${f1(x)}" y="31" width="${f1(w)}" height="5" rx="2.5" fill="${UI.track}"/>`
      if (m.to != null && m.to > m.pct) g += `<rect x="${f1(x)}" y="31" width="${f1((w * Math.min(100, m.to)) / 100)}" height="5" rx="2.5" fill="${m.hot ? UI.danger : m.color}" fill-opacity="0.3"/>`
      if (m.pct > 0) g += `<rect x="${f1(x)}" y="31" width="${f1(Math.max(4, (w * Math.min(100, m.pct)) / 100))}" height="5" rx="2.5" fill="${m.color}"/>`
    }
    x += w + 14
  }
  return g + '</svg>'
}

// The dense "latest call" card, drawn as one picture so it lays out exactly.
type CardData = { s: Stats | null; lv: Live | null; c: Call | null; now: number; width: number; zoom?: number; fx: Fx }

// Laid out for the width it is given (not scaled from a fixed design), so the
// tiles, bars and limit row use the whole slot at any window size.
function cardSvg({ s, lv, c, now, width, zoom = 1, fx }: CardData): string {
  const W = Math.max(CARD_MIN_W, Math.round(width)), H = CARD_H
  const compact = W < 640
  const fg = T_FG, dim = T_DIM, line = UI.border, tileBg = UI.bgTile
  const blue = UI.info, light = UI.infoLight, green = UI.good
  const last = s?.lastCall ?? null
  const model = c?.model ?? last?.model ?? ''
  const newT = c?.newTokens ?? last?.newTokens ?? null
  const cacheT = c?.cachedTokens ?? last?.cachedTokens ?? null
  const stepHit = c?.stepHit ?? (newT !== null && cacheT !== null && newT + cacheT > 0 ? (cacheT / (newT + cacheT)) * 100 : null)
  const ctxPct = lv?.contextPercent ?? null
  const ctxT = lv?.contextTokens ?? null
  const win = lv?.contextWindow ?? 0
  const left = ctxT !== null ? Math.max(0, win - ctxT) : null
  const t = (x: number, y: number, txt: string, o: string = '') => `<text x="${x}" y="${y}" ${o}>${esc(txt)}</text>`
  const bx = 16, bw = W - 32, by = 104

  let g = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${Math.round(W * zoom)}" height="${Math.round(H * zoom)}" font-family="${FONT}" font-size="12" fill="${fg}">`
  g += `<defs>`
  g += `<linearGradient id="cbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${UI.bgTop}"/><stop offset="100%" stop-color="${UI.bg}"/></linearGradient>`
  g += `<clipPath id="ctxClip"><rect x="${bx}" y="${by}" width="${bw}" height="8" rx="4"/></clipPath>`
  g += `</defs>`
  g += fxCss(fx) + `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="url(#cbg)" stroke="${line}"/>`
  g += `<line x1="14" y1="1.5" x2="${W - 14}" y2="1.5" stroke="#FFFFFF" stroke-opacity="0.06"/>`

  // header
  g += `<rect x="16" y="12" width="3" height="13" rx="1.5" fill="${ACCENT}"/>`
  g += t(25, 23, '最新调用', `font-size="13.5" font-weight="700" letter-spacing="0.2"`)
  let cx = W - 16
  const chip = (label: string, fill: string, stroke: string, color: string) => {
    const w = [...label].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 11.2 : 6.6), 0) + 18
    if (cx - w < 120) return '' // no room beside the title
    cx -= w
    const out = `<rect x="${cx}" y="8" width="${w}" height="20" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="0.9"/>` + t(cx + w / 2, 21.5, label, `text-anchor="middle" font-size="11" fill="${color}" font-weight="600" style="font-variant-numeric:tabular-nums"`)
    cx -= 6
    return out
  }
  // Chips run right to left and stop when the room is gone, so warnings go first.
  for (const l of lv?.limits ?? []) {
    const o = outlook(l, now)
    if (o.fullAt !== null) g += chip(`⚠ ${l.kind === 'five_hour' ? '5h' : '7d'} 约 ${fmtClock(o.fullAt)} 用满`, UI.dangerBg, UI.dangerBorder, UI.dangerLight)
  }
  if (c && now - c.at < 15000) g += chip('新步执行中…', UI.infoBg, UI.infoBorder, light)
  if (c?.cost != null) g += chip(`本次 ${callUsd(c.cost)}`, UI.bgChip, UI.borderStrong, UI.warn)
  if (c?.ttftMs != null) g += chip(`首字 ${fmtMs(c.ttftMs)}`, UI.bgChip, UI.borderStrong, c.ttftMs >= SLOW_TTFT ? UI.warn : light)
  if (s) g += chip(`第 ${s.sessionCalls} 次`, UI.bgChip, UI.borderStrong, dim)

  // tiles
  const tiles: [string, string, string, string, string, string][] = [
    ['生成速度', c?.tokensPerSecond != null ? c.tokensPerSecond.toFixed(1) : '—', 't/s', fg, ACCENT,
      c ? `${compact ? '' : '端到端 '}${fmtMs(c.durationMs)} · 输出 ${fmtTokens(c.outputTokens)}` : last ? `上次输出 ${fmtTokens(last.outputTokens)} · 待计时` : '等待下一次调用'],
    ['上下文窗口', ctxPct !== null ? `${Math.round(ctxPct)}%` : '—', '', blue, blue,
      left !== null ? `余 ${fmtTokens(left)} / ${fmtTokens(win)}` : win ? `窗口 ${fmtTokens(win)}` : ''],
    ['累计缓存命中', s?.sessionHit != null ? `${s.sessionHit.toFixed(1)}%` : '—', '', green, green,
      stepHit !== null ? `本次 ${stepHit.toFixed(1)}%` : ''],
  ]
  const tw = (W - 32 - 16) / 3
  tiles.forEach(([label, value, unit, color, dot, sub], i) => {
    const x = 16 + i * (tw + 8)
    g += `<rect x="${x}" y="35" width="${tw}" height="61" rx="9" fill="${tileBg}" stroke="${UI.borderSubtle}"/>`
    g += `<circle cx="${x + 14.5}" cy="46.5" r="2.5" fill="${dot}"/>`
    g += t(x + 21, 50, label, `font-size="11" font-weight="500" fill="${dim}"`)
    g += figText(`t${i}`, x + 12, 74, value, compact ? 19.5 : 21.5, color, fxNow(`card:${label}`, value, fx), { tail: unit ? `<tspan font-size="12" font-weight="500" fill="${dim}" dx="4">${unit}</tspan>` : '' })
    g += t(x + 12, 89, sub, `font-size="${compact ? 10.5 : 11}" fill="${dim}" style="font-variant-numeric:tabular-nums"`)
  })

  // context bar: the fill splits into cached and new input
  g += `<rect x="${bx}" y="${by}" width="${bw}" height="8" rx="4" fill="${UI.track}" stroke="${UI.borderSubtle}" stroke-width="0.6"/>`
  if (ctxT !== null && win > 0) {
    const total = Math.min(1, ctxT / win)
    const cachedShare = cacheT !== null && newT !== null && cacheT + newT > 0 ? cacheT / (cacheT + newT) : 1
    const wCached = bw * total * cachedShare
    const wNew = bw * total - wCached
    g += `<g clip-path="url(#ctxClip)">`
    g += `<rect x="${bx}" y="${by}" width="${Math.max(wCached, 0).toFixed(1)}" height="8" fill="${blue}"/>`
    if (wNew > 0.5) g += `<rect x="${(bx + wCached).toFixed(1)}" y="${by}" width="${wNew.toFixed(1)}" height="8" fill="${light}"/>`
    g += `</g>`
  }
  const newLabel = `新增 ${newT !== null ? fmtTokens(newT) : '—'}`
  g += `<rect x="17" y="118.5" width="7" height="7" rx="2" fill="${light}"/>` + t(28, 125.5, newLabel, `font-size="11" fill="${dim}" style="font-variant-numeric:tabular-nums"`)
  const cacheX = 28 + textW(newLabel, 11) + 16
  g += `<rect x="${f1(cacheX)}" y="118.5" width="7" height="7" rx="2" fill="${blue}"/>` + t(Math.round(cacheX + 11), 125.5, `缓存 ${cacheT !== null ? fmtTokens(cacheT) : '—'}`, `font-size="11" fill="${dim}" style="font-variant-numeric:tabular-nums"`)
  g += `<text x="${W - 16}" y="125.5" text-anchor="end" font-size="11" style="font-variant-numeric:tabular-nums"><tspan font-weight="700" fill="${fg}">${ctxT !== null ? ctxT.toLocaleString() : '—'}</tspan><tspan fill="${dim}"> / ${win ? fmtTokens(win) : '—'}</tspan></text>`

  // divider
  g += `<line x1="16" y1="137" x2="${W - 16}" y2="137" stroke="${UI.borderSubtle}"/>`

  // model + limits row
  const ry = 146
  g += t(16, ry + 13.5, shortModel(model) || '—', `font-size="12.5" font-weight="600" font-family="${MONO}" fill="${fg}"`)
  const limits = (lv?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
  // Limits share the space right of the model name equally.
  const lStart = compact ? 124 : Math.max(168, Math.min(300, W * 0.25))
  const slot = limits.length > 0 ? (W - 16 - lStart) / limits.length : 0
  let lx = lStart
  for (const l of limits) {
    const o = outlook(l, now)
    const col = levelColor(l.percentUsed)
    g += `<rect x="${lx}" y="${ry - 2}" width="28" height="22" rx="6" fill="${UI.bgChip}" stroke="${UI.border}" stroke-width="0.9"/>` + t(lx + 14, ry + 13, l.kind === 'five_hour' ? '5h' : '7d', `text-anchor="middle" font-size="11" font-weight="700" fill="${dim}"`)
    const barX = lx + 35, barW = Math.max(28, Math.min(280, slot - 35 - 96))
    g += `<rect x="${barX}" y="${ry + 6.5}" width="${barW}" height="5" rx="2.5" fill="${UI.track}"/>`
    // Where the window is heading at its average rate, behind the fill.
    if (o.projected !== null && o.projected > l.percentUsed) g += `<rect x="${barX}" y="${ry + 6.5}" width="${((barW * Math.min(100, o.projected)) / 100).toFixed(1)}" height="5" rx="2.5" fill="${o.fullAt !== null ? UI.danger : col}" fill-opacity="0.3"/>`
    if (l.percentUsed > 0) g += `<rect x="${barX}" y="${ry + 6.5}" width="${Math.max(4, (barW * Math.min(100, l.percentUsed)) / 100).toFixed(1)}" height="5" rx="2.5" fill="${col}"/>`
    g += figText(`l${l.kind}`, barX + barW + 9, ry + 13.5, `${Math.round(l.percentUsed)}%`, 13.5, col, fxNow(`card:${l.kind}`, String(Math.round(l.percentUsed)), fx), { hot: o.fullAt !== null || l.percentUsed >= 90 })
    g += t(barX + barW + (compact ? 45 : 50), ry + 13.5, fmtReset(o.left, l.kind), `font-size="11" fill="${o.fullAt !== null ? UI.danger : dim}" style="font-variant-numeric:tabular-nums"`)
    lx += slot
  }
  if (limits.length === 0) g += t(lx, ry + 13.5, '额度：等待下一次回复（仅订阅账户）', `font-size="11.5" fill="${dim}"`)
  return g + '</svg>'
}

const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')


// ---------------------------------------------------------------- text effects
//
// Only an Svg can draw text with more than a colour, so the big figures are
// Svgs where the surface has them. Motion runs a set number of times and only
// on a figure that has just changed (fxNow), never in a loop.

type Fx = Settings['fx']

const FX_FRESH = 1500 // a redraw this soon after a change keeps the motion going
const fxSeen = new Map<string, { txt: string; at: number }>()

// The effect for a figure as it stands: motion while its text is new, else
// still, so the redraw each minute (for the countdowns) does not replay it.
function fxNow(key: string, txt: string, fx: Fx): Fx {
  if (fx !== 'motion') return fx
  const seen = fxSeen.get(key)
  if (seen?.txt === txt) return Date.now() - seen.at < FX_FRESH ? 'motion' : 'still'
  fxSeen.set(key, { txt, at: Date.now() })
  return 'motion'
}

// `a` mixed with `share` of `b`.
function mixHex(a: string, b: string, share: number): string {
  const at = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16)
  return '#' + [1, 3, 5].map(i => Math.round(at(a, i) * (1 - share) + at(b, i) * share).toString(16).padStart(2, '0')).join('')
}

const FX_CSS =
  `<style>@keyframes fxs{to{transform:translateX(450%)}}@keyframes fxp{50%{opacity:.45}}` +
  `.fxs{transform-box:fill-box;animation:fxs 1.1s .2s ease-in-out 1 both}.fxp{animation:fxp 1.2s ease-in-out 3}` +
  `@media (prefers-reduced-motion:reduce){.fxs,.fxp{animation:none}}</style>`
const fxCss = (fx: Fx) => (fx === 'motion' ? FX_CSS : '')

// The width of a bold figure, erring wide: the Svg around it is cut to this.
const figW = (txt: string, px: number) =>
  [...txt].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 1.02 : /[%MW≈]/.test(ch) ? 0.95 : /[.,: ]/.test(ch) ? 0.3 : 0.63), 0) * px

type FigOpts = { anchor?: 'middle'; tail?: string; hot?: boolean }

// A bold figure. `id` names its gradient, so it must be unique in the Svg;
// `tail` is markup drawn after it (a unit) without the effect; `hot` blinks a few times.
function figText(id: string, x: number, y: number, txt: string, px: number, color: string, fx: Fx, o: FigOpts = {}): string {
  const attrs = `x="${f1(x)}" y="${f1(y)}" font-size="${f1(px)}" font-weight="700"${o.anchor ? ` text-anchor="${o.anchor}"` : ''} style="font-variant-numeric:tabular-nums"`
  const tail = o.tail ?? ''
  if (fx === 'off' || txt === '—') return `<text ${attrs} fill="${color}">${esc(txt)}${tail}</text>`
  const top = mixHex(color, '#FFFFFF', 0.55)
  const bottom = color === T_FG ? mixHex(T_FG, ACCENT, 0.4) : color
  let g = `<defs><linearGradient id="g${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f1(y - px * 0.78)}" y2="${f1(y)}"><stop offset="0%" stop-color="${top}"/><stop offset="85%" stop-color="${bottom}"/></linearGradient>` +
    `<filter id="b${id}" x="-15%" y="-40%" width="130%" height="180%"><feGaussianBlur stdDeviation="${f1(px / 8)}"/></filter></defs>`
  g += `<g${o.hot && fx === 'motion' ? ' class="fxp"' : ''}>`
  g += `<text ${attrs} fill="${bottom}" fill-opacity="0.5" filter="url(#b${id})" aria-hidden="true">${esc(txt)}</text>`
  g += `<text ${attrs} fill="url(#g${id})">${esc(txt)}${tail}</text></g>`
  if (fx === 'motion') {
    // A band of light, cut to the letters, from left of the figure to right of it.
    const w = figW(txt, px), left = o.anchor === 'middle' ? x - w / 2 : x
    const h = px * 1.3, band = w * 0.35
    g += `<clipPath id="c${id}"><text ${attrs}>${esc(txt)}</text></clipPath><linearGradient id="s${id}"><stop offset="0%" stop-color="#FFF" stop-opacity="0"/><stop offset="50%" stop-color="#FFF" stop-opacity="0.9"/><stop offset="100%" stop-color="#FFF" stop-opacity="0"/></linearGradient>`
    g += `<g clip-path="url(#c${id})"><rect class="fxs" x="${f1(left - band - 2)}" y="${f1(y - px)}" width="${f1(band)}" height="${f1(h)}" fill="url(#s${id})"/></g>`
  }
  return g
}

// One figure as an Svg of its own, for a place the pane would put a Text.
function figSvg(txt: string, px: number, color: string, fx: Fx): { source: string; width: number; height: number } {
  const width = Math.ceil(figW(txt, px)) + 8, height = Math.round(px * 1.5)
  return {
    width, height,
    source: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${FONT}">${fxCss(fx)}${figText('f', 1, px * 1.12, txt, px, color, fx)}</svg>`,
  }
}

// ---------------------------------------------------------------- pane charts
//
// Each chart is an interactive Svg (a script-less sandboxed frame where CSS
// :hover works). Tooltips are drawn by the chart itself: every hover target
// `#hN` has a tooltip group `#tN` in a top layer, shown by
// `svg:has(#hN:hover) #tN`, so a tooltip is never painted under later shapes.

const FONT = "system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif"
const T_FG = '#F3F2EE', T_DIM = '#9D9A93', T_LINE = '#2E2D2A'

type TipRow = { label: string; value: string; color?: string }
// `side`: beside the target (left of it in the right half) instead of above/below.
type Tip = { x: number; top: number; bottom: number; title: string; rows: TipRow[]; note?: string; side?: number }

const textW = (str: string, px: number) => [...str].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? px : px * 0.58), 0)

// Tooltip markup is styled by class so each one stays small: the heat map has
// up to 168 of them and an Svg source may be at most 131072 characters.
// Tooltip type sizes and spacing; tipHeight() is what a chart must leave room for.
const TIP = { title: 14, label: 12.5, value: 13, note: 11.5, row: 21, pad: 13 }
const tipHeight = (rows: number, note: boolean) => 40 + rows * TIP.row + (note ? 20 : 0)

const TIP_CSS =
  `.hv{cursor:default}.tp{opacity:0;pointer-events:none;transition:opacity .12s ease}` +
  `.tb{fill:${UI.tipBg};fill-opacity:.97;stroke:${UI.tipBorder};stroke-width:1;filter:url(#sh)}` +
  `.td{stroke:${UI.borderSubtle};stroke-width:1}` +
  `.tt{font-size:${TIP.title}px;font-weight:700;fill:${T_FG}}.tl{font-size:${TIP.label}px;fill:${T_DIM}}` +
  `.tv{font-size:${TIP.value}px;font-weight:600;fill:${T_FG};text-anchor:end;font-variant-numeric:tabular-nums}.tn{font-size:${TIP.note}px;fill:${MUTED}}` +
  `.ax{font-size:10.5px;fill:${T_DIM};font-variant-numeric:tabular-nums}`

const f1 = (n: number) => String(Math.round(n * 10) / 10)

function tipLayer(tips: Tip[], W: number, H: number): { css: string; layer: string } {
  let css = TIP_CSS
  let layer = ''
  tips.forEach((tip, i) => {
    css += `svg:has(#h${i}:hover) #t${i}{opacity:1}`
    const dots = tip.rows.some(r => r.color)
    const P = TIP.pad
    const lx = dots ? P + 15 : P
    const rowW = Math.max(0, ...tip.rows.map(r => textW(r.label, TIP.label) + 22 + textW(r.value, TIP.value))) + lx - P
    const w = Math.ceil(Math.max(textW(tip.title, TIP.title), rowW, tip.note ? textW(tip.note, TIP.note) : 0) + P * 2)
    const h = tipHeight(tip.rows.length, !!tip.note)
    let x: number, y: number
    if (tip.side !== undefined) {
      x = tip.x > W / 2 ? tip.x - tip.side - 10 - w : tip.x + tip.side + 10
      y = (tip.top + tip.bottom) / 2 - h / 2
    } else {
      x = tip.x - w / 2
      y = tip.top - h - 8
      if (y < 4) y = tip.bottom + 8
    }
    x = Math.max(4, Math.min(W - w - 4, x))
    y = Math.max(4, Math.min(H - h - 4, y))
    const rowY = (j: number) => 49 + j * TIP.row
    let g = `<g id="t${i}" class="tp" transform="translate(${f1(x)} ${f1(y)})"><rect class="tb" width="${w}" height="${h}" rx="10"/>`
    g += `<text class="tt" x="${P}" y="23">${esc(tip.title)}</text>`
    g += `<line class="td" x1="${P}" x2="${w - P}" y1="31" y2="31"/>`
    g += `<text class="tl">${tip.rows.map((r, j) => `<tspan x="${lx}" y="${rowY(j)}">${esc(r.label)}</tspan>`).join('')}</text>`
    g += `<text class="tv">${tip.rows.map((r, j) => `<tspan x="${w - P}" y="${rowY(j)}">${esc(r.value)}</tspan>`).join('')}</text>`
    if (dots) tip.rows.forEach((r, j) => { if (r.color) g += `<rect x="${P}" y="${rowY(j) - 9.5}" width="9" height="9" rx="2.5" fill="${r.color}"/>` })
    if (tip.note) g += `<text class="tn" x="${P}" y="${h - 11}">${esc(tip.note)}</text>`
    layer += g + '</g>'
  })
  return { css, layer }
}

// Charts are laid out at width / zoom and drawn zoom times larger, so a wide
// pane gets bigger type and marks rather than longer, thinner ones. The desktop
// pane shrinks an Svg drawn taller than about 230 px to fit (keeping its
// aspect), so the zoom stops where a chart would pass SVG_MAX_H.
const CHART_BASE_W = 440
const CHART_MIN_W = 400 // below this a chart is laid out at 400 and scaled down
const CHART_MAX_ZOOM = 1.1 // the tallest charts allow no more, and one scale keeps their type alike
const SVG_MAX_H = 216
let chartZoom = 1
let lastChartH = 0

// The drawn height of the chart fitChart() made last. The pane gives each Svg
// this height, so its box keeps its size while a new source loads instead of
// collapsing and moving what is below it.
const drawnH = () => Math.round(lastChartH * chartZoom)

function fitChart(width: number, make: (W: number) => string): string {
  chartZoom = width < CHART_MIN_W ? width / CHART_MIN_W : Math.max(1, Math.min(CHART_MAX_ZOOM, width / CHART_BASE_W))
  let svg = make(Math.round(width / chartZoom))
  if (chartZoom > 1 && lastChartH * chartZoom > SVG_MAX_H) {
    chartZoom = Math.max(1, SVG_MAX_H / lastChartH)
    svg = make(Math.round(width / chartZoom))
  }
  return svg
}

function chartSvg(W: number, H: number, body: string, tips: Tip[], extraCss = '', extraDefs = ''): string {
  const { css, layer } = tipLayer(tips, W, H)
  lastChartH = H
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${Math.round(W * chartZoom)}" height="${Math.round(H * chartZoom)}" font-family="${FONT}" font-size="12" fill="${T_FG}">` +
    `<defs><filter id="sh" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#000" flood-opacity="0.6"/></filter>${extraDefs}</defs>` +
    `<style>${css}${extraCss}</style>` +
    body + layer + '</svg>'
  )
}

const HEAT = ['#22211E', '#4A2C20', '#773E24', '#AA532E', '#DD764D', '#F8B088']

// ---------------------------------------------------------------- line charts
//
// Time series are drawn as lines with the area below filled. A curve through
// the points is monotone (Fritsch–Carlson), so it never swings past its
// neighbours: no bumps above a peak or below zero.

type Pt = [number, number]

function monoPath(pts: Pt[], start = 'M'): string {
  const n = pts.length
  if (n === 0) return ''
  let d = `${start}${f1(pts[0]![0])} ${f1(pts[0]![1])}`
  if (n === 1) return d
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) m.push((pts[i + 1]![1] - pts[i]![1]) / (pts[i + 1]![0] - pts[i]![0] || 1))
  const t: number[] = [m[0]!]
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2)
  t.push(m[n - 2]!)
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue }
    const a = t[i]! / m[i]!, b = t[i + 1]! / m[i]!, q = a * a + b * b
    if (q > 9) { const k = 3 / Math.sqrt(q); t[i] = k * a * m[i]!; t[i + 1] = k * b * m[i]! }
  }
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]!, [x1, y1] = pts[i + 1]!
    const h = (x1 - x0) / 3
    d += `C${f1(x0 + h)} ${f1(y0 + t[i]! * h)} ${f1(x1 - h)} ${f1(y1 - t[i + 1]! * h)} ${f1(x1)} ${f1(y1)}`
  }
  return d
}

// The closed area under a curve, down to `base`.
function areaPath(pts: Pt[], base: number): string {
  if (pts.length === 0) return ''
  return `${monoPath(pts)}L${f1(pts[pts.length - 1]![0])} ${f1(base)}L${f1(pts[0]![0])} ${f1(base)}Z`
}

// A vertical gradient of `color` for an area fill: strong at the line, faint at the base.
const areaGrad = (id: string, color: string, top = 0.42, bottom = 0.03) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="${top}"/><stop offset="100%" stop-color="${color}" stop-opacity="${bottom}"/></linearGradient>`

// A hover marker for point `id`: a guide line and dots, shown while its hover target is.
function hoverMark(id: number, x: number, top: number, bottom: number, dots: [number, string][]): string {
  let g = `<g id="p${id}" class="pt" pointer-events="none"><line x1="${f1(x)}" x2="${f1(x)}" y1="${top}" y2="${f1(bottom)}" stroke="${T_DIM}" stroke-opacity="0.5" stroke-dasharray="2 3"/>`
  for (const [y, c] of dots) g += `<circle cx="${f1(x)}" cy="${f1(y)}" r="4" fill="${UI.bg}" stroke="${c}" stroke-width="2"/>`
  return g + '</g>'
}

// CSS that shows marker `pN` while hover target `hN` is hovered.
const markCss = (n: number) =>
  `.pt{opacity:0;transition:opacity .1s}` + Array.from({ length: n }, (_, i) => `svg:has(#h${i}:hover) #p${i}`).join(',') + (n ? `{opacity:1}` : '')


// Tokens by hour for the last 7 days: rows are days (today last), columns hours.
function heatSvg(s: Stats, W: number, now: number, metric: 'tokens' | 'cost' = 'tokens'): string {
  const val = (c: { tokens: number; cost: number }) => (metric === 'cost' ? c.cost : c.tokens)
  const fmtV = (v: number) => (metric === 'cost' ? fmtUsd(v) : fmtTokens(v))
  const labelW = W < 480 ? 60 : 72, totalW = W < 480 ? 54 : 64, top = 19
  const gap = W < 480 ? 2 : 3
  const cellW = (W - labelW - totalW - gap * 23) / 24
  // Seven rows of 16 keep the chart under SVG_MAX_H however wide it is drawn.
  const cellH = 16
  const rows = s.heat.length
  const gridH = rows * cellH + (rows - 1) * gap
  const H = Math.round(top + gridH + 40)
  const max = Math.max(1e-9, ...s.heat.flat().map(val))
  const nowHour = new Date(now).getHours()
  let body = ''
  const tips: Tip[] = []
  for (let h = 0; h < 24; h += 3) {
    body += `<text class="ax" x="${f1(labelW + h * (cellW + gap) + cellW / 2)}" y="11" text-anchor="middle">${String(h).padStart(2, '0')}</text>`
  }
  s.heat.forEach((row, d) => {
    const y = top + d * (cellH + gap)
    const date = s.heatDays[d]!
    const isToday = d === rows - 1
    const dayTokens = row.reduce((n, c) => n + c.tokens, 0)
    const dayCost = row.reduce((n, c) => n + c.cost, 0)
    body += `<text x="0" y="${f1(y + cellH / 2 + 4)}" font-size="11.5" fill="${isToday ? ACCENT : T_DIM}"${isToday ? ' font-weight="700"' : ''}>${esc(dayLabel(date))}</text>`
    body += `<text x="${W}" y="${f1(y + cellH / 2 + 4)}" text-anchor="end" font-size="11.5" fill="${dayCost > 0 ? (isToday ? T_FG : '#CBC7BE') : MUTED}"${isToday && dayCost > 0 ? ' font-weight="600"' : ''} style="font-variant-numeric:tabular-nums">${dayCost > 0 ? fmtV(metric === 'cost' ? dayCost : dayTokens) : '—'}</text>`
    row.forEach((c, h) => {
      const x = labelW + h * (cellW + gap)
      const isFuture = isToday && h > nowHour
      const level = val(c) > 0 ? Math.max(1, Math.ceil(Math.sqrt(val(c) / max) * 5)) : 0
      const fill = HEAT[Math.min(5, level)]!
      const attrs = `x="${f1(x)}" y="${f1(y)}" width="${f1(cellW)}" height="${f1(cellH)}" rx="3.5"`
      if (isFuture) {
        body += `<rect class="cf" ${attrs}/>`
        return
      }
      const isNow = isToday && h === nowHour
      if (c.tokens > 0) {
        const id = tips.length
        body += `<rect id="h${id}" class="hv cell" ${attrs} fill="${fill}"${isNow ? ` stroke="${T_FG}" stroke-width="1.5"` : ''}/>`
        tips.push({
          x: x + cellW / 2, top: y, bottom: y + cellH, side: cellW / 2,
          title: `${dayLabel(date)}  ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`,
          rows: [
            { label: 'Tokens', value: fmtTokens(c.tokens) },
            { label: 'API 等值', value: `≈ ${fmtUsd(c.cost)}` },
            { label: '请求', value: `${c.requests} 次` },
            metric === 'cost'
              ? { label: '占当天费用', value: `${Math.round((c.cost / Math.max(1e-9, dayCost)) * 100)}%` }
              : { label: '占当天', value: `${Math.round((c.tokens / Math.max(1, dayTokens)) * 100)}%` },
          ],
        })
      } else {
        body += `<rect class="ce" ${attrs}${isNow ? ` stroke="${T_DIM}" stroke-width="1.2"` : ''}/>`
      }
    })
  })
  // legend + peak
  const ly = top + gridH + 25
  body += `<text class="ax" x="${labelW}" y="${ly}">少</text>`
  HEAT.forEach((col, i) => (body += `<rect x="${labelW + 16 + i * 15}" y="${ly - 9}" width="11" height="11" rx="3" fill="${col}" stroke="${UI.borderSubtle}" stroke-width="0.6"/>`))
  body += `<text class="ax" x="${labelW + 16 + HEAT.length * 15 + 3}" y="${ly}">多</text>`
  let peak = { d: -1, h: -1, t: 0 }
  s.heat.forEach((row, d) => row.forEach((c, h) => { if (val(c) > peak.t) peak = { d, h, t: val(c) } }))
  if (peak.d >= 0) {
    body += `<text class="ax" x="${W}" y="${ly}" text-anchor="end">峰值 ${esc(dayLabel(s.heatDays[peak.d]!))} ${String(peak.h).padStart(2, '0')}:00 · <tspan fill="${T_FG}" font-weight="600">${fmtV(peak.t)}</tspan></text>`
  }
  return chartSvg(W, H, body, tips, `.ce{fill:${HEAT[0]};stroke:${UI.borderSubtle};stroke-width:.6}.cf{fill:${UI.bg};fill-opacity:.4;stroke:#35332E;stroke-dasharray:2 2}.cell{transition:filter .12s}.cell:hover{filter:brightness(1.26);stroke:${T_FG};stroke-width:1.4}`)
}

// Daily API-equivalent cost, stacked by kind, for the days given (oldest first).
function trendSvg(daysIn: DayRow[], W: number, labelOf?: (date: string) => string): string {
  const days = daysIn
  const left = 48, top = 14, bottom = 24, H = tipHeight(6, true) + 8
  const plotW = W - left, plotH = H - top - bottom, base = top + plotH
  const n = days.length
  const slot = plotW / Math.max(1, n)
  const max = Math.max(1e-9, ...days.map(d => d.cost))
  const nice = (v: number) => { const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p }
  const yMax = nice(max)
  let body = ''
  let marks = ''
  const tips: Tip[] = []
  for (const f of [0, 0.5, 1]) {
    const y = base - f * plotH
    body += `<line x1="${left}" x2="${W}" y1="${f1(y)}" y2="${f1(y)}" stroke="${f === 0 ? UI.borderStrong : T_LINE}"${f > 0 ? ' stroke-dasharray="2 4"' : ''}/>`
    body += `<text class="ax" x="${left - 7}" y="${f1(y + 3.5)}" text-anchor="end">${f === 0 ? '0' : fmtUsd(yMax * f)}</text>`
  }
  const cxOf = (i: number) => left + i * slot + slot / 2
  // Stacked by kind: layer k is the sum of the kinds up to k. Each layer is
  // drawn from the top one down, over an opaque base, so a lower layer hides
  // the one above it where they overlap and no colours mix.
  const cum = (d: DayRow, upTo: number) => KINDS.slice(0, upTo + 1).reduce((a, k) => a + d.c[k], 0)
  const yOf = (v: number) => base - (v / yMax) * plotH
  let defs = ''
  for (let li = KINDS.length - 1; li >= 0; li--) {
    const k = KINDS[li]!
    const pts: Pt[] = days.map((d, i) => [cxOf(i), yOf(cum(d, li))])
    if (n === 1) {
      // One day: a short flat band, so it still reads as an area.
      const [x, y] = pts[0]!
      pts.splice(0, 1, [x - slot * 0.3, y], [x + slot * 0.3, y])
    }
    defs += `<linearGradient id="tg${li}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${COLORS[k]}" stop-opacity="0.78"/><stop offset="100%" stop-color="${COLORS[k]}" stop-opacity="0.5"/></linearGradient>`
    const area = areaPath(pts, base)
    body += `<path d="${area}" fill="${UI.bg}"/><path d="${area}" fill="url(#tg${li})"/>`
    body += `<path d="${monoPath(pts)}" fill="none" stroke="${COLORS[k]}" stroke-width="${li === KINDS.length - 1 ? 1.8 : 1}" stroke-linejoin="round"/>`
  }
  const avg = days.reduce((a, d) => a + d.cost, 0) / Math.max(1, days.filter(d => d.cost > 0).length)
  if (avg > 0 && avg <= yMax) {
    const ay = yOf(avg)
    body += `<line x1="${left}" x2="${W}" y1="${f1(ay)}" y2="${f1(ay)}" stroke="${ACCENT}" stroke-opacity="0.55" stroke-dasharray="4 3"/>`
  }
  days.forEach((d, i) => {
    const cx = cxOf(i)
    const isToday = i === n - 1
    if (isToday && d.cost > 0) body += `<circle cx="${f1(cx)}" cy="${f1(yOf(d.cost))}" r="3.6" fill="#FFB088" stroke="${UI.bg}" stroke-width="1.5"/>`
    const every = n <= 10 ? 1 : n <= 31 ? 5 : 15
    if (isToday || (i % every === (n - 1) % every && (every === 1 || n - 1 - i >= 2))) {
      const edge = cx > W - 18 ? `x="${W - 1}" text-anchor="end"` : `x="${f1(cx)}" text-anchor="middle"`
      body += `<text class="ax" ${edge} y="${H - 7}"${isToday ? ` style="fill:${ACCENT};font-weight:700"` : ''}>${labelOf ? labelOf(d.date) : d.date.slice(5).replace('-', '/')}</text>`
    }
    const id = tips.length
    marks += hoverMark(id, cx, top, base, d.cost > 0 ? [[yOf(d.cost), COLORS.output]] : [])
    body += `<rect id="h${id}" class="hv" x="${f1(left + i * slot)}" y="${top}" width="${f1(slot)}" height="${plotH}" fill="#FFFFFF" fill-opacity="0"/>`
    tips.push({
      x: cx, top, bottom: base, side: slot / 2,
      title: `${dayLabel(d.date)}${isToday ? '（今天）' : ''}  ≈ ${fmtUsd(d.cost)}`,
      rows: d.cost > 0
        ? [
            ...[...KINDS].reverse().map(k => ({ label: LABELS[k], value: `${fmtUsd(d.c[k])} · ${fmtTokens(d.t[k])}`, color: COLORS[k] })),
            { label: '合计 Tokens', value: fmtTokens(d.tokens) },
            { label: '请求', value: `${d.requests} 次` },
          ]
        : [{ label: '这天没有用量', value: '' }],
      note: d.cost > 0 && avg > 0 ? `日均 ≈ ${fmtUsd(avg)} 的 ${Math.round((d.cost / avg) * 100)}%` : undefined,
    })
  })
  body += marks
  return chartSvg(W, H, body, tips, markCss(tips.length), defs)
}

// One cell per day for the days given (oldest first, today last): columns are
// weeks starting Monday, rows weekdays, as a contribution calendar.
function calendarSvg(days: DayRow[], W: number, metric: 'tokens' | 'cost' = 'tokens'): string {
  const val = (d: DayRow) => (metric === 'cost' ? d.cost : d.tokens)
  const fmtV = (v: number) => (metric === 'cost' ? fmtUsd(v) : fmtTokens(v))
  const wdOf = (date: string) => (new Date(`${date}T12:00:00`).getDay() + 6) % 7
  const lead = days.length ? wdOf(days[0]!.date) : 0
  const cols = Math.ceil((lead + days.length) / 7)
  const labelW = 26, top = 19, gap = 3
  const cellW = (W - labelW - gap * (cols - 1)) / cols
  const cellH = Math.max(12, Math.min(18, cellW))
  const gridH = 7 * cellH + 6 * gap
  const H = Math.round(Math.max(top + gridH + 36, tipHeight(4, true) + 8))
  const max = Math.max(1e-9, ...days.map(val))
  const used = days.filter(d => d.requests > 0)
  const avg = used.reduce((a, d) => a + val(d), 0) / Math.max(1, used.length)
  let body = ''
  const tips: Tip[] = []
  ;['一', '三', '五', '日'].forEach(w => {
    const r = '一二三四五六日'.indexOf(w)
    body += `<text class="ax" x="0" y="${f1(top + r * (cellH + gap) + cellH / 2 + 3.5)}">${w}</text>`
  })
  let lastMonth = ''
  days.forEach((d, i) => {
    const pos = lead + i
    const col = Math.floor(pos / 7), row = pos % 7
    const x = labelW + col * (cellW + gap), y = top + row * (cellH + gap)
    const month = d.date.slice(5, 7)
    if (month !== lastMonth && row <= 3) {
      body += `<text class="ax" x="${f1(x)}" y="11" font-weight="600">${Number(month)}月</text>`
      lastMonth = month
    } else if (month !== lastMonth && lastMonth === '') lastMonth = month
    const isToday = i === days.length - 1
    const v = val(d)
    const level = v > 0 ? Math.max(1, Math.ceil(Math.sqrt(v / max) * 5)) : 0
    const attrs = `x="${f1(x)}" y="${f1(y)}" width="${f1(cellW)}" height="${f1(cellH)}" rx="3"`
    const ring = isToday ? ` stroke="${ACCENT}" stroke-width="1.5"` : ''
    if (d.requests > 0) {
      const id = tips.length
      body += `<rect id="h${id}" class="hv cell" ${attrs} fill="${HEAT[Math.min(5, level)]}"${ring}/>`
      tips.push({
        x: x + cellW / 2, top: y, bottom: y + cellH, side: cellW / 2,
        title: `${dayLabel(d.date)}${isToday ? '（今天）' : ''}`,
        rows: [
          { label: 'API 等值', value: `≈ ${fmtUsd(d.cost)}` },
          { label: 'Tokens', value: fmtTokens(d.tokens) },
          { label: '请求', value: `${d.requests} 次` },
          { label: '缓存读取', value: fmtTokens(d.t.cacheRead) },
        ],
        note: avg > 0 ? `是活跃日均的 ${Math.round((v / avg) * 100)}%` : undefined,
      })
    } else {
      body += `<rect class="ce" ${attrs}${ring}/>`
    }
  })
  const ly = top + gridH + 23
  body += `<text class="ax" x="${labelW}" y="${ly}">少</text>`
  HEAT.forEach((c, i) => (body += `<rect x="${labelW + 16 + i * 15}" y="${ly - 9}" width="11" height="11" rx="3" fill="${c}" stroke="${UI.borderSubtle}" stroke-width="0.6"/>`))
  body += `<text class="ax" x="${labelW + 16 + HEAT.length * 15 + 3}" y="${ly}">多</text>`
  const peak = days.reduce((a, d) => (val(d) > val(a) ? d : a), days[0]!)
  if (peak && val(peak) > 0) {
    body += `<text class="ax" x="${W}" y="${ly}" text-anchor="end">活跃 <tspan fill="${T_FG}" font-weight="600">${used.length}</tspan> / ${days.length} 天 · 峰值 ${esc(dayLabel(peak.date))} <tspan fill="${T_FG}" font-weight="600">${fmtV(val(peak))}</tspan></text>`
  }
  return chartSvg(W, H, body, tips, `.ce{fill:${HEAT[0]};stroke:${UI.borderSubtle};stroke-width:.6}.cell{transition:filter .12s}.cell:hover{filter:brightness(1.26);stroke:${T_FG};stroke-width:1.4}`)
}

// Token counts the Chinese way: 万 and 亿.
function fmtCn(n: number): string {
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return String(Math.round(n))
}

function fmtSpan(ms: number): string {
  const m = Math.round(ms / 60000)
  if (m < 60) return `${m} 分`
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`
}

const LIFE_MIN_CELL = 14
const LIFE_MAX_CELL = 20

// The five lifetime figures in one row of equal columns, type scaled to fit.
function lifeStatsSvg(items: [string, string, string?][], W: number, fx: Fx): string {
  const n = items.length
  const colW = W / n
  const vSize = Math.min(24, ...items.map(([v]) => (colW - 14) / Math.max(1, textW(v, 1))))
  const lSize = Math.min(13, ...items.map(([, l]) => (colW - 10) / Math.max(1, textW(l, 1))))
  const H = Math.round(vSize + lSize + 34)
  let body = `${fxCss(fx)}<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${UI.bgTop}" stroke="${UI.border}"/>`
  items.forEach(([v, l, color], i) => {
    const cx = colW * i + colW / 2
    if (i > 0) body += `<line x1="${f1(colW * i)}" x2="${f1(colW * i)}" y1="14" y2="${H - 14}" stroke="${UI.border}"/>`
    body += figText(`v${i}`, cx, 14 + vSize, v, vSize, color ?? T_FG, fxNow(`life:${l}`, v, fx), { anchor: 'middle' })
    body += `<text x="${f1(cx)}" y="${f1(H - 13)}" text-anchor="middle" font-size="${f1(lSize)}" fill="${T_DIM}">${esc(l)}</text>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}">${body}</svg>`
}

const LIFE_MODE_NAME = { day: '每日', week: '每周', total: '累计' } as const

// Each grid cell's value: the day, its week's total, or the running total.
function lifeValues(life: Life, mode: 'day' | 'week' | 'total'): number[] {
  const days = life.days
  if (mode === 'day') return days.map(d => d.tokens)
  if (mode === 'week') {
    const out: number[] = []
    for (let i = 0; i < days.length; i += 7) {
      const sum = days.slice(i, i + 7).reduce((a, d) => a + d.tokens, 0)
      for (let j = i; j < Math.min(days.length, i + 7); j++) out.push(sum)
    }
    return out
  }
  let run = life.tokens - days.reduce((a, d) => a + d.tokens, 0)
  return days.map(d => (run += d.tokens))
}

// The lifetime activity grid: weeks as columns (Monday first), the last
// LIFE_WEEKS weeks. Drawn at the pane's own width (no zoom) so 53 columns stay
// legible; each active day gets a one-line tooltip to keep the source small.
function lifeSvg(life: Life, W: number, mode: 'day' | 'week' | 'total', withTips = true): string {
  // As many weeks as fill the width with full-size cells; more, in smaller
  // cells down to LIFE_MIN_CELL, only when there is use that far back.
  const gap = 3
  const fitAt = (size: number) => Math.floor((W + gap) / (size + gap))
  const all = Math.ceil(life.days.length / 7)
  const firstUsed = life.days.findIndex(d => d.tokens > 0)
  const used = firstUsed < 0 ? 0 : all - Math.floor(firstUsed / 7)
  const weeks = Math.max(4, Math.min(all, fitAt(LIFE_MIN_CELL), Math.max(used, fitAt(LIFE_MAX_CELL))))
  const from = Math.max(0, (Math.ceil(life.days.length / 7) - weeks) * 7)
  const days = life.days.slice(from)
  const vals = lifeValues(life, mode).slice(from)
  const cols = Math.ceil(days.length / 7)
  const top = 20, labelW = 0
  const cell = Math.max(3, Math.min(LIFE_MAX_CELL, (W - labelW - gap * (cols - 1)) / cols))
  const gridW = cols * cell + (cols - 1) * gap
  const x0 = labelW + Math.max(0, (W - labelW - gridW) / 2)
  const gridH = 7 * cell + 6 * gap
  const H = Math.round(Math.max(top + gridH + 30, 96))
  const max = Math.max(1e-9, ...vals)
  const lo = mode === 'total' ? Math.min(...vals.filter(v => v > 0), max) : 0
  const levelOf = (v: number) => {
    if (v <= 0) return 0
    const f = mode === 'total' ? (max > lo ? (v - lo) / (max - lo) : 1) : Math.sqrt(v / max)
    return Math.max(1, Math.min(5, Math.ceil(f * 5)))
  }
  const today = days.length - 1
  const rx = cell >= 10 ? 3 : 2
  let body = ''
  let css = ''
  let layer = ''
  let tipN = 0
  let lastMonth = ''
  days.forEach((d, i) => {
    const col = Math.floor(i / 7), row = i % 7
    const x = x0 + col * (cell + gap), y = top + row * (cell + gap)
    const month = d.date.slice(5, 7)
    if (row === 0 && month !== lastMonth) {
      // The first column's month is labelled only when the next month starts well after it.
      const nextAt = days.findIndex((o, j) => j > i && o.date.slice(5, 7) !== month)
      const roomy = col > 0 || nextAt < 0 || nextAt >= 21
      const anchor = x + 24 > W ? ` x="${W}" text-anchor="end"` : ` x="${f1(x)}"`
      if (roomy) body += `<text class="ax"${anchor} y="12">${Number(month)}月</text>`
      lastMonth = month
    }
    const v = vals[i]!
    const lv = mode === 'day' && d.requests === 0 ? 0 : levelOf(v)
    const ring = i === today ? ` stroke="${ACCENT}" stroke-width="1.5"` : ''
    const geo = `x="${f1(x)}" y="${f1(y)}" width="${f1(cell)}" height="${f1(cell)}" rx="${rx}"`
    const hasTip = withTips && (d.requests > 0 || (mode !== 'day' && v > 0))
    if (!hasTip) {
      body += `<rect class="c${lv}" ${geo}${ring}/>`
      return
    }
    const id = tipN++
    body += `<rect id="h${id}" class="hv c${lv}" ${geo}${ring}/>`
    const md = `${Number(d.date.slice(5, 7))}月${Number(d.date.slice(8))}日`
    const title = mode === 'week' ? `${md} 那周` : mode === 'total' ? `截至 ${md}` : `${md} 周${WEEK[new Date(`${d.date}T12:00:00`).getDay()]}`
    const line = mode === 'day' ? `${fmtCn(d.tokens)} tokens · ${fmtUsd(d.cost)} · ${d.requests} 次` : `${fmtCn(v)} tokens`
    const w = Math.ceil(Math.max(textW(title, TIP.title), textW(line, TIP.label)) + 24)
    const h = 44
    let tx = x + cell / 2 - w / 2, ty = y - h - 6
    if (ty < 2) ty = y + cell + 6
    tx = Math.max(2, Math.min(W - w - 2, tx))
    ty = Math.max(2, Math.min(H - h - 2, ty))
    css += `svg:has(#h${id}:hover) #t${id}{opacity:1}`
    layer += `<g id="t${id}" class="tp" transform="translate(${f1(tx)} ${f1(ty)})"><rect class="tb" width="${w}" height="${h}" rx="8"/><text class="tt" x="12" y="19">${esc(title)}</text><text class="tl" x="12" y="36">${esc(line)}</text></g>`
  })
  const ly = top + gridH + 21
  body += `<text class="ax" x="${f1(x0)}" y="${ly}">少</text>`
  HEAT.forEach((_, i) => (body += `<rect class="c${i}" x="${f1(x0 + 16 + i * 14)}" y="${ly - 9}" width="10" height="10" rx="2"/>`))
  body += `<text class="ax" x="${f1(x0 + 16 + HEAT.length * 14 + 3)}" y="${ly}">多</text>`
  body += `<text class="ax" x="${f1(x0 + gridW)}" y="${ly}" text-anchor="end">近 ${cols} 周 · ${LIFE_MODE_NAME[mode]}</text>`
  const cellCss = HEAT.map((c, i) => `.c${i}{fill:${c}}`).join('') +
    `.c0{stroke:${UI.borderSubtle};stroke-width:.6}.hv:hover{filter:brightness(1.3);stroke:${T_FG};stroke-width:1.2}`
  lastChartH = H
  chartZoom = 1
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}" font-size="12" fill="${T_FG}">` +
    `<defs><filter id="sh" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#000" flood-opacity="0.6"/></filter></defs>` +
    `<style>${TIP_CSS}${cellCss}${css}</style>` + body + layer + '</svg>'
  )
}

// The grid at the pane's width; without tooltips if they would pass the cap on an Svg's source.
function lifeChart(life: Life, width: number, mode: 'day' | 'week' | 'total'): string {
  const src = lifeSvg(life, width, mode)
  return src.length <= 128000 ? src : lifeSvg(life, width, mode, false)
}

// Today's 24 hours as bars of the chosen measure; hours to come are dashed.
function hourSvg(row: HeatCell[], W: number, now: number, metric: 'tokens' | 'cost' = 'cost'): string {
  const val = (c: HeatCell) => (metric === 'cost' ? c.cost : c.tokens)
  const fmtV = (v: number) => (metric === 'cost' ? fmtUsd(v) : fmtTokens(v))
  const left = 48, top = 12, bottom = 23
  const H = Math.max(150, tipHeight(4, true) + 8)
  const plotW = W - left, plotH = H - top - bottom, base = top + plotH
  const slot = plotW / 24
  const max = Math.max(1e-9, ...row.map(val))
  const total = row.reduce((a, c) => a + val(c), 0)
  const nowHour = new Date(now).getHours()
  let body = ''
  let marks = ''
  const tips: Tip[] = []
  for (const f of [0, 0.5, 1]) {
    const y = base - f * plotH
    body += `<line x1="${left}" x2="${W}" y1="${f1(y)}" y2="${f1(y)}" stroke="${f === 0 ? UI.borderStrong : T_LINE}"${f > 0 ? ' stroke-dasharray="2 4"' : ''}/>`
    body += `<text class="ax" x="${left - 7}" y="${f1(y + 3.5)}" text-anchor="end">${f === 0 ? '0' : fmtV(max * f)}</text>`
  }
  const cxOf = (h: number) => left + h * slot + slot / 2
  const yOf = (c: HeatCell) => base - (val(c) / max) * plotH
  // The hours so far: the line stops at the current one.
  const pts: Pt[] = row.slice(0, nowHour + 1).map((c, h) => [cxOf(h), yOf(c)])
  body += `<path d="${areaPath(pts, base)}" fill="url(#ha)"/>`
  body += `<path d="${monoPath(pts)}" fill="none" stroke="${ACCENT}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
  if (pts.length > 0) {
    const [nx, ny] = pts[pts.length - 1]!
    body += `<circle cx="${f1(nx)}" cy="${f1(ny)}" r="3.6" fill="#FFB088" stroke="${UI.bg}" stroke-width="1.5"/>`
  }
  row.forEach((c, h) => {
    const cx = cxOf(h)
    const isNow = h === nowHour
    if (isNow || (h % 3 === 0 && Math.abs(h - nowHour) > 1)) {
      body += `<text class="ax" x="${f1(cx)}" y="${H - 6}" text-anchor="middle"${isNow ? ` style="fill:${ACCENT};font-weight:700"` : ''}>${String(h).padStart(2, '0')}</text>`
    }
    if (h > nowHour || c.requests === 0) return
    const id = tips.length
    marks += hoverMark(id, cx, top, base, [[yOf(c), ACCENT]])
    body += `<rect id="h${id}" class="hv" x="${f1(left + h * slot)}" y="${top}" width="${f1(slot)}" height="${plotH}" fill="#FFFFFF" fill-opacity="0"/>`
    tips.push({
      x: cx, top, bottom: base, side: slot / 2,
      title: `今天 ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00${isNow ? '（进行中）' : ''}`,
      rows: [
        { label: 'API 等值', value: `≈ ${fmtUsd(c.cost)}` },
        { label: 'Tokens', value: fmtTokens(c.tokens) },
        { label: '请求', value: `${c.requests} 次` },
        { label: '占今天', value: `${Math.round((val(c) / Math.max(1e-9, total)) * 100)}%` },
      ],
      note: `每次请求 ≈ ${fmtUsd(c.cost / c.requests)}`,
    })
  })
  return chartSvg(W, H, body + marks, tips, markCss(tips.length), areaGrad('ha', ACCENT, 0.5, 0.04))
}

// This session's calls by cache hit, 0 to 100%: what a call costs follows it.
// A call under LOW_HIT gets a dot and its cost; speed and first-token time are
// in the tooltips and the table.
function callsSvg(list: Call[], W: number): string {
  const left = 44, right = 12, top = 20, bottom = 22
  const H = Math.max(150, tipHeight(6, true) + 8)
  const plotW = W - left - right, plotH = H - top - bottom, base = top + plotH
  // The points spread over the whole width, however few calls there are.
  const n = Math.max(list.length, 1)
  const slot = plotW / n
  let body = ''
  let marks = ''
  const tips: Tip[] = []
  for (const f of [0, 0.5, 1]) {
    const y = base - f * plotH
    body += `<line x1="${left}" x2="${W - right}" y1="${f1(y)}" y2="${f1(y)}" stroke="${f === 0 ? UI.borderStrong : T_LINE}"${f > 0 ? ' stroke-dasharray="2 4"' : ''}/>`
    body += `<text class="ax" x="${left - 7}" y="${f1(y + 3.5)}" text-anchor="end">${f * 100}%</text>`
  }
  const cxOf = (i: number) => left + i * slot + slot / 2
  const yH = (v: number) => base - (Math.max(0, Math.min(100, v)) / 100) * plotH
  const hits: Pt[] = []
  list.forEach((c, i) => { if (c.stepHit !== null) hits.push([cxOf(i), yH(c.stepHit)]) })
  body += `<path d="${areaPath(hits, base)}" fill="url(#cg)"/>`
  body += `<path d="${monoPath(hits)}" fill="none" stroke="${UI.cache}" stroke-width="2" stroke-linejoin="round"/>`
  if (hits.length === 1) body += `<circle cx="${f1(hits[0]![0])}" cy="${f1(hits[0]![1])}" r="3.2" fill="${UI.cache}"/>`
  // The first and last calls' times.
  if (list.length > 0) body += `<text class="ax" x="${left}" y="${H - 6}">${fmtClock(list[0]!.at)}</text>`
  if (list.length > 1) body += `<text class="ax" x="${W - right}" y="${H - 6}" text-anchor="end">${fmtClock(list[list.length - 1]!.at)}</text>`
  let labelEnd = 0
  list.forEach((c, i) => {
    const cx = cxOf(i)
    const slow = c.ttftMs !== null && c.ttftMs >= SLOW_TTFT
    const miss = c.stepHit !== null && c.stepHit < LOW_HIT
    if (miss) {
      const y = yH(c.stepHit!)
      body += `<circle cx="${f1(cx)}" cy="${f1(y)}" r="3.6" fill="${UI.warn}" stroke="${UI.bg}" stroke-width="1.5"/>`
      const label = callUsd(c.cost ?? 0)
      const half = label.length * 3.6
      const x = Math.max(left + half, Math.min(W - right - half, cx))
      if (x - half > labelEnd) {
        body += `<text x="${f1(x)}" y="${f1(y - 9)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${UI.warn}" stroke="${UI.bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${label}</text>`
        labelEnd = x + half + 4
      }
    }
    marks += hoverMark(i, cx, top, base, c.stepHit !== null ? [[yH(c.stepHit), miss ? UI.warn : UI.cache]] : [])
    body += `<rect id="h${i}" class="hv" x="${f1(left + i * slot)}" y="${top}" width="${f1(slot)}" height="${plotH}" fill="#FFFFFF" fill-opacity="0"/>`
    tips.push({
      x: cx, top, bottom: base, side: slot / 2,
      title: `${fmtClock(c.at)} · ${c.model.replace(/^claude-/, '')}`,
      rows: [
        { label: '缓存命中', value: c.stepHit !== null ? `${c.stepHit.toFixed(1)}%` : '—', color: miss ? UI.warn : UI.cache },
        { label: '新输入 / 缓存', value: `${fmtTokens(c.newTokens)} / ${fmtTokens(c.cachedTokens)}` },
        { label: '首字', value: fmtMs(c.ttftMs), color: slow ? UI.danger : undefined },
        { label: '输出速度', value: c.tokensPerSecond !== null ? `${c.tokensPerSecond.toFixed(1)} tok/s` : '—' },
        { label: '输出 / 耗时', value: `${fmtTokens(c.outputTokens)} / ${fmtMs(c.durationMs)}` },
      ],
      note: `API 等值 ≈ ${fmtUsd(c.cost ?? 0)}`,
    })
  })
  return chartSvg(W, H, body + marks, tips, markCss(tips.length), areaGrad('cg', UI.cache, 0.38, 0.03))
}

// The context window by category: one stacked bar, then a legend row per part.
const CTX_COLORS = [ACCENT, UI.info, UI.violet, UI.cache, UI.warn, UI.model, '#E58FB5', '#9BC26B', '#C9A27A', T_DIM]

function ctxColor(p: CtxPart, i: number): string {
  if (p.kind === 'free') return UI.track
  if (p.kind === 'buffer' || /buffer/i.test(p.name)) return UI.borderStrong
  return CTX_COLORS[i % CTX_COLORS.length]!
}

function ctxSvg(parts: CtxPart[], max: number, W: number): string {
  const H = 18
  const total = Math.max(max, parts.reduce((a, p) => a + p.tokens, 0))
  let x = 0, body = ''
  parts.forEach((p, i) => {
    const w = (p.tokens / total) * W
    if (w < 0.5) return
    body += `<rect x="${f1(x)}" y="3" width="${f1(Math.max(1, w - 1))}" height="12" rx="3" fill="${ctxColor(p, i)}"/>`
    x += w
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${body}</svg>`
}

// A long ranking goes in several Svgs of RANK_CHUNK rows, each short enough to
// draw at full width (see SVG_MAX_H); shares are of the whole list.
const RANK_CHUNK = 6

function rankCharts(rows: RankRow[], width: number, color: string): { src: string; h: number }[] {
  const total = Math.max(1e-9, rows.reduce((a, r) => a + r.cost, 0))
  const max = Math.max(1e-9, ...rows.map(r => r.cost))
  const out: { src: string; h: number }[] = []
  for (let i = 0; i < rows.length; i += RANK_CHUNK) {
    const part = rows.slice(i, i + RANK_CHUNK)
    const src = fitChart(width, W => rankSvg(part, W, color, total, max))
    out.push({ src, h: drawnH() })
  }
  return out
}

// A ranked list: name, share bar, share and cost; every row has a tooltip.
type RankRow = { name: string; mark?: string; cost: number; tokens: number; tip: Tip['rows']; note?: string }

function rankSvg(rows: RankRow[], W: number, color: string, total0?: number, max0?: number): string {
  const rowH = 34, top = 4
  // Tall enough for the biggest tooltip, which may not leave the frame.
  const tipH = Math.max(0, ...rows.map(r => tipHeight(r.tip.length + 1, !!r.note)))
  const H = Math.max(rowH * rows.length + top + 4, tipH + 8)
  const total = total0 ?? Math.max(1e-9, rows.reduce((a, r) => a + r.cost, 0))
  const max = max0 ?? Math.max(1e-9, ...rows.map(r => r.cost))
  const nameW = Math.min(240, Math.max(150, W * 0.4))
  const costW = 74, tokW = 40
  const barX = nameW + 10, barW = Math.max(40, W - barX - costW - tokW - 18)
  const maxChars = Math.floor((barX - 19 - 4) / 7.4)
  let body = ''
  const tips: Tip[] = []
  rows.forEach((r, i) => {
    const y = top + i * rowH
    const mid = y + rowH / 2
    const name = r.name.length > maxChars ? r.name.slice(0, maxChars - 1) + '…' : r.name
    const bw = Math.max(4, (barW * r.cost) / max)
    // One group per row, so hovering its text or bar still hovers the row.
    body += `<g id="h${i}" class="hv row"><rect class="bg" x="0" y="${y + 1}" width="${W}" height="${rowH - 4}" rx="7" fill="#FFFFFF" fill-opacity="0"/>`
    body += `<circle cx="10" cy="${f1(mid)}" r="2.6" fill="${color}" fill-opacity="${i === 0 ? 1 : 0.65}"/>`
    body += `<text x="19" y="${f1(mid + 4)}" font-size="12.5" font-weight="500" font-family="${MONO}" fill="${T_FG}">${esc(name)}${r.mark ? `<tspan fill="${T_DIM}"> ${esc(r.mark)}</tspan>` : ''}</text>`
    body += `<rect x="${f1(barX)}" y="${f1(mid - 4)}" width="${f1(barW)}" height="8" rx="4" fill="${UI.track}"/>`
    body += `<rect x="${f1(barX)}" y="${f1(mid - 4)}" width="${f1(bw)}" height="8" rx="4" fill="url(#rb)"/>`
    body += `<text x="${W - costW - 10}" y="${f1(mid + 3.5)}" text-anchor="end" font-size="11.5" fill="${T_DIM}" style="font-variant-numeric:tabular-nums">${Math.round((r.cost / total) * 100)}%</text>`
    body += `<text x="${W - 8}" y="${f1(mid + 4)}" text-anchor="end" font-size="13" font-weight="700" fill="${UI.good}" style="font-variant-numeric:tabular-nums">${fmtUsd(r.cost)}</text></g>`
    tips.push({
      x: barX + Math.min(barW, bw) / 2, top: y, bottom: y + rowH,
      title: r.name,
      rows: r.tip,
      note: r.note,
    })
  })
  const defs = `<linearGradient id="rb" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${color}" stop-opacity="0.72"/><stop offset="100%" stop-color="${color}"/></linearGradient>`
  return chartSvg(W, H, body, tips, `.row .bg{transition:fill-opacity .12s}.row:hover .bg{fill-opacity:0.06}`, defs)
}


// ---------------------------------------------------------------- text reports
//
// What /tokens <query> answers and the report the pane copies: plain text,
// for the person alone (no model request reads it).

const fmtMs = (ms: number | null) => (ms === null ? '—' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`)
// A model id as a label: no vendor prefix, no date stamp.
const shortModel = (m: string) => m.replace(/^claude-/, '').replace(/-\d{8}$/, '')
// One call's cost: three decimals under a dollar, where cents would all read alike.
const callUsd = (n: number) => (n > 0 && n < 1 ? `$${n.toFixed(3)}` : fmtUsd(n))
// Columns a string takes in a monospace font, a CJK character counting two.
const colsOf = (str: string) => { let n = 0; for (const ch of str) n += ch.charCodeAt(0) >= 0x2e80 ? 2 : 1; return n }
// Pad to `w` columns: right-aligned, or left-aligned when `w` is negative.
const padCols = (str: string, w: number) => { const fill = ' '.repeat(Math.max(0, Math.abs(w) - colsOf(str))); return w < 0 ? str + fill : fill + str }

// The calls the filter keeps: slow first tokens, or low cache hits.
function filterCalls(list: Call[], f: Settings['callFilter']): Call[] {
  if (f === 'slow') return list.filter(c => c.ttftMs !== null && c.ttftMs >= SLOW_TTFT)
  if (f === 'lowcache') return list.filter(c => c.stepHit !== null && c.stepHit < LOW_HIT)
  return list
}

// Averages over this session's calls: output speed (over the calls' time), first token, hit.
function callAverages(list: Call[]): { tps: number | null; ttft: number | null; hit: number | null; cost: number } {
  const timed = list.filter(c => c.durationMs > 200)
  const out = timed.reduce((a, c) => a + c.outputTokens, 0)
  const ms = timed.reduce((a, c) => a + c.durationMs, 0)
  const ft = list.filter(c => c.ttftMs !== null)
  const fresh = list.reduce((a, c) => a + c.newTokens, 0)
  const cached = list.reduce((a, c) => a + c.cachedTokens, 0)
  return {
    tps: ms > 0 ? out / (ms / 1000) : null,
    ttft: ft.length ? ft.reduce((a, c) => a + c.ttftMs!, 0) / ft.length : null,
    hit: fresh + cached > 0 ? (cached / (fresh + cached)) * 100 : null,
    cost: list.reduce((a, c) => a + (c.cost ?? 0), 0),
  }
}

function quotaText(lv: Live | null): string {
  const now = Date.now()
  const rows = (lv?.limits ?? []).map(l => {
    const o = outlook(l, now)
    const name = LIMIT_NAME[l.kind] ?? l.kind
    const reset = o.resetAt !== null ? `，${fmtLeft(o.left ?? 0)}后重置（${fmtWhen(o.resetAt)}）` : ''
    const proj = o.fullAt !== null ? `；约 ${fmtWhen(o.fullAt)} 用满` : o.projected !== null ? `；重置时约 ${Math.round(o.projected)}%` : ''
    return `${padCols(name, -10)} ${miniBar(l.percentUsed, 12)} ${String(Math.round(l.percentUsed)).padStart(3)}%${reset}${proj}`
  })
  if (lv?.contextPercent != null) rows.push(`${padCols('上下文', -10)} ${miniBar(lv.contextPercent, 12)} ${String(Math.round(lv.contextPercent)).padStart(3)}%（${fmtTokens(lv.contextTokens ?? 0)} / ${fmtTokens(lv.contextWindow)}）`)
  return rows.length ? rows.join('\n') : '还没有额度读数（本会话收到第一次 API 回复后才有）。'
}

function todayText(s: Stats | null): string {
  if (!s) return '正在统计…'
  const lines = [
    `今日 ${s.date}：${fmtTokens(totalOf(s.tokens))} tokens · ≈ ${fmtUsd(totalOf(s.cost))}（API 标价等值）· ${s.requests} 次请求 · ${s.sessions} 个会话`,
    KINDS.map(k => `${LABELS[k]} ${fmtTokens(s.tokens[k])} (${fmtUsd(s.cost[k])})`).join(' · '),
    `本会话 ≈ ${fmtUsd(s.sessionCost)} · ${fmtTokens(s.sessionTokens)} · ${s.sessionCalls} 次 · 缓存命中 ${s.sessionHit !== null ? `${s.sessionHit.toFixed(1)}%` : '—'}`,
  ]
  for (const m of s.models) lines.push(`  ${m.model}${m.isPriced ? '' : ' *'}  ${m.requests} 次 · ${fmtTokens(m.tokens)} · ${fmtUsd(m.cost)}`)
  return lines.join('\n')
}

function rangeText(s: Stats | null, days: number, what: 'models' | 'projects' | 'clients'): string {
  const r = s?.ranges?.find(x => x.days === days)
  if (!r) return '正在统计…'
  const head = `近 ${days} 天：≈ ${fmtUsd(r.cost)} · ${fmtTokens(r.tokens)} · ${r.requests} 次 · 活跃 ${r.activeDays} 天`
  const rows: { name: string; cost: number; tokens: number; requests: number }[] =
    what === 'models' ? r.models.map(m => ({ name: m.model, cost: m.cost, tokens: m.tokens, requests: m.requests }))
      : what === 'projects' ? r.projects
        : (r.clients ?? [])
  const w = Math.min(36, Math.max(8, ...rows.map(x => x.name.length)))
  return [head, ...rows.slice(0, 15).map(x => `  ${x.name.padEnd(w)}  ${fmtUsd(x.cost).padStart(9)}  ${fmtTokens(x.tokens).padStart(7)}  ${x.requests} 次${r.cost > 0 ? `  ${Math.round((x.cost / r.cost) * 100)}%` : ''}`)].join('\n')
}

function callsText(list: Call[], n = 15): string {
  if (list.length === 0) return '本会话还没有模型调用。'
  const a = callAverages(list)
  const rows = list.slice(-n).reverse().map(c =>
    `  ${fmtClock(c.at)}  ${c.model.replace(/^claude-/, '').padEnd(12)} 首字 ${fmtMs(c.ttftMs).padStart(6)}  ${c.tokensPerSecond !== null ? `${Math.round(c.tokensPerSecond)} tok/s`.padStart(10) : '         —'}  出 ${fmtTokens(c.outputTokens).padStart(6)}  新 ${fmtTokens(c.newTokens).padStart(6)}  缓存 ${c.stepHit !== null ? `${Math.round(c.stepHit)}%` : '—'}  ${fmtUsd(c.cost ?? 0)}`)
  return [`本会话 ${list.length} 次调用 · 平均 ${a.tps !== null ? Math.round(a.tps) : '—'} tok/s · 首字 ${fmtMs(a.ttft)} · 缓存命中 ${a.hit !== null ? `${a.hit.toFixed(1)}%` : '—'} · ≈ ${fmtUsd(a.cost)}`, ...rows].join('\n')
}

// A Markdown summary: limits, today, the ranges, top models, projects and clients.
// This calendar week from Monday, and last week up to the same weekday.
function weekLines(s: Stats): string[] {
  const n = ((new Date(`${s.date}T12:00:00`).getDay() + 6) % 7) + 1 // the rows end at s.date
  const sum = (rows: DayRow[]) => rows.reduce((a, d) => ({ cost: a.cost + d.cost, tokens: a.tokens + d.tokens, requests: a.requests + d.requests, sub: a.sub + (d.sub?.cost ?? 0) }), { cost: 0, tokens: 0, requests: 0, sub: 0 })
  const now = sum(s.days.slice(-n))
  const last = s.days.length >= n + 7 ? sum(s.days.slice(-(n + 7), -7)) : null
  const out = [`- 周一至今：≈ ${fmtUsd(now.cost)} · ${fmtTokens(now.tokens)} tokens · ${now.requests} 次请求`]
  if (last && last.cost > 0) out.push(`- 上周同期：≈ ${fmtUsd(last.cost)}（${now.cost >= last.cost ? '+' : '−'}${Math.abs(Math.round(((now.cost - last.cost) / last.cost) * 100))}%）`)
  if (now.cost > 0) out.push(`- 主对话 ≈ ${fmtUsd(now.cost - now.sub)}，子代理 ≈ ${fmtUsd(now.sub)}（${Math.round((now.sub / now.cost) * 100)}%）`)
  return out
}

// What the plan is worth at API prices: the last 30 days, and each window used in full.
function valueLines(s: Stats, lv: Live | null, plan: number): string[] {
  const times = (v: number) => (plan > 0 ? `，订阅费的 ${(v / plan).toFixed(1)} 倍` : '')
  const full = (kind: string, spend: WindowSpend | null) => {
    const l = lv?.limits.find(x => x.kind === kind)
    return l && spend && l.percentUsed >= 1 ? spend.cost / (l.percentUsed / 100) : null
  }
  const out: string[] = []
  if (plan > 0) out.push(`- 订阅方案：${PLANS.find(([v]) => v === plan)?.[1] ?? ''} / 月`)
  const m30 = s.ranges?.find(r => r.days === 30)?.cost ?? null
  if (m30 !== null) out.push(`- 近 30 天实际用量：≈ ${fmtUsd(m30)}${times(m30)}`)
  const w = full('seven_day', s.spend7d)
  if (w !== null) out.push(`- 每周额度用满：≈ ${fmtUsd(w)}；折成一个月 ≈ ${fmtUsd((w * 30) / 7)}${times((w * 30) / 7)}`)
  const h = full('five_hour', s.spend5h)
  if (h !== null) out.push(`- 5 小时额度用满：≈ ${fmtUsd(h)}`)
  return out
}

function reportMd(s: Stats | null, lv: Live | null, list: Call[], plan = 0): string {
  const out: string[] = [`# Claude 用量报告`, '', `生成于 ${s?.date ?? localDate(new Date())} ${fmtClock(Date.now())}。费用按 Anthropic API 标价估算，不是订阅实际扣费。`, '']
  out.push('## 额度', '', '```', quotaText(lv), '```', '')
  if (s) {
    out.push('## 今日', '', '```', todayText(s), '```', '')
    out.push('## 本周', '', ...weekLines(s), '')
    const value = valueLines(s, lv, plan)
    if (value.length) out.push('## 订阅价值', '', ...value, '')
    out.push('## 各时段', '', '| 时段 | 费用 | Tokens | 请求 | 活跃天数 |', '|---|---:|---:|---:|---:|')
    out.push(`| 今日 | ${fmtUsd(totalOf(s.cost))} | ${fmtTokens(totalOf(s.tokens))} | ${s.requests} | 1 |`)
    for (const r of s.ranges ?? []) out.push(`| 近 ${r.days} 天 | ${fmtUsd(r.cost)} | ${fmtTokens(r.tokens)} | ${r.requests} | ${r.activeDays} |`)
    const r30 = s.ranges?.find(r => r.days === 30)
    const table = (title: string, rows: { name: string; cost: number; tokens: number; requests: number }[]) => {
      if (!rows.length) return
      out.push('', `## ${title}（近 30 天）`, '', '| 名称 | 费用 | Tokens | 请求 |', '|---|---:|---:|---:|')
      for (const x of rows.slice(0, 10)) out.push(`| ${x.name.replace(/\|/g, '/')} | ${fmtUsd(x.cost)} | ${fmtTokens(x.tokens)} | ${x.requests} |`)
    }
    if (r30) {
      table('模型', r30.models.map(m => ({ name: m.model, cost: m.cost, tokens: m.tokens, requests: m.requests })))
      table('项目', r30.projects)
      table('客户端', r30.clients ?? [])
    }
    out.push('', '## 生涯', '', `累计 ${fmtTokens(s.life.tokens)} tokens · ≈ ${fmtUsd(s.life.cost)} · ${s.life.requests} 次请求 · 活跃 ${s.life.activeDays} 天 · 最长连续 ${s.life.longestStreak} 天 · 当前连续 ${s.life.currentStreak} 天`)
    if (s.life.best) out.push('', `单日最高 ${fmtTokens(s.life.best.tokens)} tokens（${s.life.best.date}）${s.life.longestTaskMs > 0 ? ` · 最长任务 ${fmtSpan(s.life.longestTaskMs)}${s.life.longestTaskProject ? `（${s.life.longestTaskProject}）` : ''}` : ''}`)
  }
  if (list.length) out.push('', '## 本会话调用', '', '```', callsText(list, 20), '```')
  return out.join('\n') + '\n'
}

// The last 90 days, one row a day, for a spreadsheet.
function daysCsv(s: Stats): string {
  const head = 'date,requests,tokens,input,cache_write,cache_read,output,cost_usd,subagent_tokens,subagent_cost_usd'
  const rows = s.days.map(d => [d.date, d.requests, d.tokens, d.t.input, d.t.cacheWrite, d.t.cacheRead, d.t.output, d.cost.toFixed(4), d.sub?.tokens ?? 0, (d.sub?.cost ?? 0).toFixed(4)].join(','))
  return [head, ...rows].join('\n') + '\n'
}

// Writes a file to ~/Downloads (the folder above ~/.claude); says where, or why not.
async function saveDownload($: EngineInterface, name: string, text: string): Promise<string> {
  try {
    const { transcriptPath } = await $.session.info()
    const root = transcriptPath ? claudeDir(transcriptPath) : null
    if (!root) return '找不到用户目录'
    const path = `${root.replace(/\/\.claude$/, '')}/Downloads/${name}`
    await $.fs.write(path, text)
    return path
  } catch (err) {
    return `没能写入：${String(err).slice(0, 120)}`
  }
}

async function copyReport($: EngineInterface, surface?: string): Promise<string> {
  const { plan } = cleanSettings(await read($, settings))
  const md = reportMd(await read($, stats), forPlan(await read($, live), plan), await read($, calls), plan)
  const r = await $.ui.copy(surface ? { text: md, surface: surface as any } : { text: md }).catch(() => ({ isCopied: false }))
  const path = await saveDownload($, `claude-usage-${localDate(new Date())}.md`, md)
  return `${r.isCopied ? '用量报告已复制到剪贴板。' : '没能复制到剪贴板。'}文件：${path}`
}

async function exportCsv($: EngineInterface): Promise<string> {
  const s = await read($, stats)
  if (!s) return '还在统计，稍后再试。'
  return `近 90 天每日用量已导出：${await saveDownload($, `claude-usage-${localDate(new Date())}.csv`, daysCsv(s))}`
}

const TOKENS_HELP = [
  '/tokens              打开用量面板',
  '/tokens card         在对话中放一张实时用量卡',
  '/tokens quota        额度与上下文（文字）',
  '/tokens today        今日用量与模型',
  '/tokens week|month   近 7 / 30 天的模型排行',
  '/tokens projects     近 30 天项目排行',
  '/tokens clients      近 30 天按客户端（桌面 / CLI / IDE / SDK）',
  '/tokens calls        本会话调用明细（首字延迟、速度、缓存）',
  '/tokens report       复制 Markdown 报告并存到 ~/Downloads',
  '/tokens scroll       面板最近的滚动记录（排查滚轮被拉回）',
  '/tokens csv          导出近 90 天每日用量 CSV 到 ~/Downloads',
  '文字查询都只在本地计算，不发模型请求、不占额度。',
].join('\n')

// Answers a /tokens query as text, or null when the args name no query.
async function tokensQuery($: EngineInterface, args: string, surface?: string): Promise<string | null> {
  const a = args.trim().toLowerCase()
  const prefs = cleanSettings(await read($, settings))
  const s = await read($, stats)
  const lv = forPlan(await read($, live), prefs.plan)
  if (/^(quota|limits?|额度)$/.test(a)) return quotaText(lv)
  if (/^(today|今日|今天)$/.test(a)) return todayText(s)
  if (/^(week|models?|周|模型)$/.test(a)) return rangeText(s, 7, 'models')
  if (/^(month|月)$/.test(a)) return rangeText(s, 30, 'models')
  if (/^(projects?|项目)$/.test(a)) return rangeText(s, 30, 'projects')
  if (/^(clients?|sources?|客户端|来源)$/.test(a)) return rangeText(s, 30, 'clients')
  if (/^(calls?|steps?|调用|明细)$/.test(a)) return callsText(await read($, calls))
  if (/^(report|md|报告)$/.test(a)) return copyReport($, surface)
  if (/^(csv|export|导出)$/.test(a)) return exportCsv($)
  if (/^(scroll|滚动)$/.test(a)) return scrollText()
  if (/^(help|\?|帮助)$/.test(a)) return TOKENS_HELP
  return null
}

// ---------------------------------------------------------------- terminal status line
//
// The CLI's status line takes SGR escapes: 24-bit colours, as the band's.

const ESC = '\u001b['
const sgr = (hex: string, text: string, bold = false) => {
  const n = parseInt(hex.slice(1), 16)
  return `${ESC}${bold ? '1;' : ''}38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m${text}${ESC}0m`
}
const dim = (text: string) => `${ESC}2m${text}${ESC}0m`

function ansiLine(s: Stats | null, lv: Live | null, c: Call | null, period: number): string {
  const now = Date.now()
  const bits: string[] = []
  for (const l of lv?.limits ?? []) {
    if (l.kind !== 'five_hour' && l.kind !== 'seven_day') continue
    const o = outlook(l, now)
    bits.push(`${dim(l.kind === 'five_hour' ? '5h' : '7d')} ${sgr(levelColor(l.percentUsed), `${miniBar(l.percentUsed, 6)} ${Math.round(l.percentUsed)}%`, true)} ${o.fullAt !== null ? sgr(UI.danger, fmtReset(o.left, l.kind)) : dim(fmtReset(o.left, l.kind))}`)
  }
  if (lv?.contextPercent != null) bits.push(`${dim('Ctx')} ${sgr(lv.contextPercent >= 80 ? levelColor(lv.contextPercent) : UI.info, `${Math.round(lv.contextPercent)}%`, true)}`)
  if (c?.tokensPerSecond != null) bits.push(`${sgr(UI.good, String(Math.round(c.tokensPerSecond)), true)} ${dim('tok/s')}`)
  // A slow first token is worth a place; a normal one is not.
  if (c?.ttftMs != null && c.ttftMs >= SLOW_TTFT) bits.push(`${dim('首字')} ${sgr(UI.warn, fmtMs(c.ttftMs))}`)
  if (s) {
    const cost = period === 1 ? totalOf(s.cost) : (s.ranges?.find(r => r.days === period)?.cost ?? 0)
    bits.push(`${dim(STRIP_LABEL[period] ?? '今日')} ${sgr(UI.warn, `≈${fmtUsd(cost)}`, true)}`)
  }
  return `${sgr(ACCENT, '◆', true)} ${bits.join(dim(' │ '))}`
}

// ---------------------------------------------------------------- strip fitting
//
// The strip is one line that truncates at its end, so on a narrow band the
// last items (the cost, the limits) would be cut off. Instead, drop the least
// important items first until the line fits.

type StripPart = { key: string; label?: string; value: string; color?: string; note?: string; hot?: boolean }

// Measured on desktop from a screenshot: a strip character is ~12.2 px (CJK
// ~24 px), and the padding and buttons take ~240 px of a band about 13 px per
// column wide. The figures here err wide: dropping one more item is better
// than cutting off the cost.
// In the terminal a column is a character (CJK two) and the buttons ~16.
function stripWidth(parts: StripPart[], isTerminal: boolean): number {
  const ascii = isTerminal ? 1 : 12.6, cjk = isTerminal ? 2 : 25
  const w = (str: string) => [...str].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? cjk : ascii), 0)
  let n = w('● ')
  parts.forEach((p, i) => {
    if (i > 0) n += w(' · ')
    if (p.label) n += w(`${p.label} `)
    n += w(p.value)
    if (p.note) n += w(` ${p.note}`)
  })
  return n
}

// Cut in this order: first-token time, cache hit, speed, countdowns, context, the 7d window, the session's cost.
const STRIP_CUTS: ((ps: StripPart[]) => StripPart[])[] = [
  ps => ps.filter(p => p.key !== 'ttft'),
  ps => ps.filter(p => p.key !== 'hit'),
  ps => ps.filter(p => p.key !== 'tps'),
  ps => ps.map(p => (p.key === 'five_hour' || p.key === 'seven_day') && !p.hot ? { ...p, note: undefined } : p),
  ps => ps.filter(p => p.key !== 'ctx'),
  ps => ps.map(p => (p.key === 'five_hour' || p.key === 'seven_day') ? { ...p, note: undefined } : p),
  ps => ps.filter(p => p.key !== 'seven_day' || p.hot),
  ps => ps.filter(p => p.key !== 'session'),
  ps => ps.filter(p => p.key !== 'seven_day'),
]

function fitStrip<P extends StripPart>(parts: P[], cols: number, isTerminal: boolean): P[] {
  const room = isTerminal ? cols - 16 : cols * COL_PX - 260
  let out = parts as StripPart[]
  for (const cut of STRIP_CUTS) {
    if (stripWidth(out, isTerminal) <= room) break
    out = cut(out)
  }
  return out as P[]
}

// ---------------------------------------------------------------- hooks

// Passes a stream on unchanged, calling `onFirst` at its first piece of the
// response (text, thinking or a tool call; not the engine's envelope).
async function* timeFirst<C extends { kind: string }, R>(src: AsyncIterator<C, R>, onFirst: () => void): AsyncGenerator<C, R> {
  let seen = false
  let isDone = false
  try {
    for (;;) {
      const it = await src.next()
      if (it.done) {
        isDone = true
        return it.value
      }
      if (!seen && it.value.kind !== 'engine') {
        seen = true
        onFirst()
      }
      yield it.value
    }
  } finally {
    // Left early (the turn was interrupted): close the stream beneath too.
    if (!isDone) await src.return?.(undefined as any)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'tokens', description: '打开 Claude 用量面板；/tokens card 放用量卡，/tokens quota|today|week|calls|clients 文字查询（不占额度），/tokens report|csv 导出，/tokens help 全部用法' })
    await $.command.register({ name: 'tokens-card', description: '在对话中放一张实时用量卡（额度、今日、热力图、趋势）' })
    const prefs = await loadSettings($)
    void restorePanes($, prefs.openOnStart).catch(() => {})
    void refresh($).catch(() => {})
    $.clock.every(30_000, () => void tick($).catch(() => {}))
    return result
  })

  on('command.run', { command: 'tokens-card' }, async $ => ({ text: await placeCard($) }))

  on('command.run', { command: 'tokens' }, async ($, e) => {
    if (/^\s*(card|卡|here|对话)\s*$/i.test(e.args ?? '')) return { text: await placeCard($) }
    const answer = await tokensQuery($, e.args ?? '', (e as any).surface)
    if (answer !== null) return { text: answer, isTextDisplayOnly: true as const }
    await openPane($, PANE)
    return { text: '已打开 Claude 用量面板。' }
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    void refreshLive($).catch(() => {})
    return result
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.origin?.kind !== 'unload') void notePanes($).catch(() => {})
    return result
  })

  // Someone looks at it again: the figures should not be minutes old.
  on('session.attach', async ($, e, next) => {
    activeAt = Date.now()
    void refresh($).catch(() => {})
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    activeAt = Date.now()
    if (e.agentId === undefined) turnStartedAt = Date.now()
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const t0 = Date.now()
    let firstAt = 0
    const r = yield* timeFirst(next(e), () => { firstAt = Date.now() })
    if (e.agentId === undefined && r.usage) {
      const u = r.usage
      const durationMs = Date.now() - t0
      const newTokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0)
      const cachedTokens = u.cache_read_input_tokens || 0
      const c: Call = {
        at: Date.now(),
        model: String(u.model || e.model).replace(/\[.*\]$/, ''),
        durationMs,
        outputTokens: u.output_tokens || 0,
        tokensPerSecond: durationMs > 200 ? (u.output_tokens || 0) / (durationMs / 1000) : null,
        newTokens,
        cachedTokens,
        stepHit: newTokens + cachedTokens > 0 ? (cachedTokens / (newTokens + cachedTokens)) * 100 : null,
        turnMs: null,
        turns,
        ttftMs: firstAt ? firstAt - t0 : null,
        cost: totalOf(costOf(String(u.model || e.model), u).c),
      }
      // The step's own stream never waits for a scroll to rest.
      const noted = noteCall($, c)
      if (Date.now() - scrolledAt >= SCROLL_REST) await noted
      else void noted.catch(() => {})
      void refreshLive($).catch(() => {})
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    activeAt = Date.now()
    if (e.agentId === undefined) {
      turns += 1
      const ms = e.durationMs || (turnStartedAt ? Date.now() - turnStartedAt : 0)
      await update($, call, prev => (prev ? { ...prev, turnMs: ms, turns } : prev))
    }
    void refresh($).catch(() => {})
    return result
  })


  // ---- above the prompt: the card, then a one-line strip with the buttons
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, stats)
    const prefs = cleanSettings(await read($, settings))
    const lv = forPlan(await read($, live), prefs.plan)
    const c = await read($, call)
    if (!prefs.showBand) return next(e)
    const isCollapsed = await read($, collapsed)
    if (e.props.hasSurvey || (s === null && lv === null && c === null)) return next(e)
    const el = $.ui.resolve(e)
    const { Box, Text, Button } = el
    const Svg = e.surface === 'desktop' || e.surface === 'mobile' ? (el as any).Svg : null
    const now = Date.now()
    const limits = (lv?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
    const hit = s?.sessionHit ?? null
    // Each item: a dim label, a value in its metric's own colour, a dim note.
    type Part = { key: string; label?: string; value: string; color?: string; note?: string; hot?: boolean }
    const parts: Part[] = []
    if (c?.tokensPerSecond != null) parts.push({ key: 'tps', value: `${Math.round(c.tokensPerSecond)}`, note: 'tok/s' })
    if (c?.ttftMs != null) parts.push({ key: 'ttft', label: '首字', value: fmtMs(c.ttftMs), color: c.ttftMs >= SLOW_TTFT ? UI.warn : UI.infoLight })
    if (lv?.contextPercent != null) parts.push({ key: 'ctx', label: 'Ctx', value: `${Math.round(lv.contextPercent)}%`, color: lv.contextPercent >= 80 ? levelColor(lv.contextPercent) : UI.info })
    if (hit !== null) parts.push({ key: 'hit', label: '缓存', value: `${Math.round(hit)}%`, color: UI.cache })
    for (const l of limits) {
      const o = outlook(l, now)
      parts.push({
        key: l.kind,
        label: l.kind === 'five_hour' ? '5h' : '7d',
        value: `${Math.round(l.percentUsed)}%`,
        color: levelColor(l.percentUsed),
        note: fmtReset(o.left, l.kind),
        // Projected to run out before the reset: tint the figures instead of
        // adding text, so the strip stays short (the card shows the time).
        hot: o.fullAt !== null,
      })
    }
    const period = prefs.stripPeriod
    const periodCost = !s ? 0 : period === 1 ? totalOf(s.cost) : (s.ranges?.find(r => r.days === period)?.cost ?? 0)
    if (s) parts.push({ key: 'today', label: STRIP_LABEL[period] ?? '今日', value: `≈${fmtUsd(periodCost)}`, color: UI.warn })
    if (s?.error) parts.push({ key: 'err', value: s.error, color: UI.danger })

    const cols = typeof e.props.bodyColumns === 'number' ? e.props.bodyColumns : 80
    const cardW = Math.max(240, Math.round(cols * CARD_COL_PX) - 8)
    // Wider than the base design: lay out at width/zoom and draw it zoom times
    // larger, so a wide window gets bigger type as well as longer bars.
    const zoom = cardW > CARD_BASE_W ? Math.min(CARD_MAX_ZOOM, cardW / CARD_BASE_W) : 1
    const full = isCollapsed
      ? parts.filter(p => !STRIP_ITEMS.some(([k]) => k === p.key) || prefs.stripItems.includes(p.key))
      : [
          ...(s ? [{ key: 'session', label: '会话', value: `≈${fmtUsd(s.sessionCost)}`, color: UI.violet } as Part] : []),
          ...parts.filter(p => p.key === 'today' || p.key === 'err'),
        ]
    const shown = fitStrip(full, cols, e.surface === 'terminal')
    const strip = (
      <Box key="strip" flexDirection="row" alignItems="center" gap={1}>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text mono tabular wrap="truncate-end">
            <Text color={c?.tokensPerSecond != null ? UI.good : MUTED}>● </Text>
            {shown.map((p, i) => (
              <Text key={p.key}>
                {i > 0 ? <Text dimColor> · </Text> : null}
                {p.label ? <Text dimColor>{p.label} </Text> : null}
                <Text color={p.hot ? UI.danger : p.color} bold>{p.value}</Text>
                {p.note ? (p.hot ? <Text color={UI.danger} italic> {p.note}</Text> : <Text dimColor italic> {p.note}</Text>) : null}
              </Text>
            ))}
          </Text>
        </Box>
        <Box flexDirection="row" gap={1} flexShrink={0}>
          <Button key="toggle" label={isCollapsed ? '展开 ⌃' : '收起 ⌄'} onPress={() => update($, collapsed, v => !v)} />
          <Button key="open" label="详情" onPress={() => openPane($, PANE)} />
        </Box>
      </Box>
    )

    if (isCollapsed) return strip

    return (
      <Box flexDirection="column" gap={1}>
        {strip}
        {Svg ? (
          <Svg key="card" width={cardW} source={(prefs.cardStyle === 'slim' ? slimCardSvg : cardSvg)({ s, lv, c, now, width: cardW / zoom, zoom, fx: prefs.fx })} alt="最新调用：速度、上下文、缓存命中与额度" />
        ) : (
          <Box key="card" flexDirection="column">
            {prefs.cardStyle === 'full' && <Text bold>最新调用 {s ? <Text dimColor>· 第 {s.sessionCalls} 次</Text> : null}</Text>}
            <Text tabular>
              {c?.tokensPerSecond != null ? `${Math.round(c.tokensPerSecond)} tok/s` : '— tok/s'}
              {c?.ttftMs != null ? ` · 首字 ${fmtMs(c.ttftMs)}` : ''}
              {' · '}Ctx {lv?.contextPercent != null ? `${Math.round(lv.contextPercent)}%` : '—'}
              {' · '}缓存 {hit !== null ? `${Math.round(hit)}%` : '—'}
              {c?.cost != null ? ` · 本次 ${callUsd(c.cost)}` : ''}
            </Text>
            {limits.map(l => {
              const o = outlook(l, now)
              return (
                <Text key={`t-${l.kind}`} color={o.fullAt !== null ? UI.danger : levelColor(l.percentUsed)} tabular>
                  {l.kind === 'five_hour' ? '5h' : '7d'} {miniBar(l.percentUsed, 12)} {Math.round(l.percentUsed)}% {fmtReset(o.left, l.kind)}{o.fullAt !== null ? ` ⚠ 约 ${fmtWhen(o.fullAt)} 用满` : ''}
                </Text>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })

  // ---- the dashboard: a pane, or a card placed in the conversation
  on('ui.render', { component: 'Pane' }, dashboard)
  on('ui.render', { component: 'Placed' }, dashboard)

  // ---- the CLI: one coloured line under the person's own status line
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const prefs = cleanSettings(await read($, settings))
    if (!prefs.extras.includes('statusline')) return next(e)
    const s = await read($, stats)
    const lv = forPlan(await read($, live), prefs.plan)
    const c = await read($, call)
    if (s === null && lv === null) return next(e)
    const line = ansiLine(s, lv, c, prefs.stripPeriod)
    const own = e.props.isManaged ? null : e.props.text
    return next({ ...e, props: { ...e.props, text: own ? `${own}\n${line}` : line } })
  })

  // ---- beside the prompt: a small capsule with the limits (terminal
  // fullscreen and the desktop's Code tab)
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const prefs = cleanSettings(await read($, settings))
    if (!prefs.extras.includes('beside')) return next(e)
    const lv = forPlan(await read($, live), prefs.plan)
    const limits = (lv?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
    const { Box, Text } = $.ui.resolve(e)
    // Widest first: both windows with the context, then the windows, then the tightest.
    const ctx = lv?.contextPercent != null ? Math.round(lv.contextPercent) : null
    const pct = (n: number) => `${String(Math.round(n)).padStart(2)}%`
    const forms: { width: number; draw: () => any }[] = []
    if (limits.length > 0) {
      const full = limits.map(l => `${l.kind === 'five_hour' ? '5h' : '7d'} ${pct(l.percentUsed)}`).join(' ') + (ctx !== null ? ` C ${pct(ctx)}` : '')
      forms.push({
        width: full.length,
        draw: () => (
          <Text mono tabular>
            {limits.map((l, i) => (
              <Text key={`b-${l.kind}`}>
                {i > 0 ? ' ' : ''}<Text dimColor>{l.kind === 'five_hour' ? '5h' : '7d'} </Text>
                <Text color={levelColor(l.percentUsed)} bold>{pct(l.percentUsed)}</Text>
              </Text>
            ))}
            {ctx !== null ? <Text><Text dimColor> C </Text><Text color={ctx >= 80 ? levelColor(ctx) : UI.info} bold>{pct(ctx)}</Text></Text> : null}
          </Text>
        ),
      })
      const worst = limits.reduce((a, l) => (l.percentUsed > a.percentUsed ? l : a))
      forms.push({
        width: 6,
        draw: () => (
          <Text mono tabular>
            <Text dimColor>{worst.kind === 'five_hour' ? '5h' : '7d'}</Text>
            <Text color={levelColor(worst.percentUsed)} bold>{pct(worst.percentUsed).trim().padStart(4)}</Text>
          </Text>
        ),
      })
    } else if (ctx !== null) {
      forms.push({ width: 7, draw: () => <Text mono tabular><Text dimColor>Ctx </Text><Text color={ctx >= 80 ? levelColor(ctx) : UI.info} bold>{pct(ctx)}</Text></Text> })
    }
    const form = forms.find(f => f.width <= e.props.maxColumns)
    if (!form) return next(e)
    return <Box width={form.width}>{form.draw()}</Box>
  })

  // ---- the desktop's right-click menu
  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    const prefs = cleanSettings(await read($, settings))
    if (!prefs.extras.includes('menu')) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const line = summaryLine(await read($, stats), forPlan(await read($, live), prefs.plan), await read($, call))
    return (
      <Box flexDirection="column">
        <Button key="m-card" onPress={() => void placeCard($).catch(() => {})}>放一张用量卡{line ? <Text dimColor>{line}</Text> : null}</Button>
        <Button key="m-report" onPress={() => void copyReport($, e.surface).then(t => $.ui.toast(t)).catch(() => {})}>复制用量报告（Markdown）</Button>
        <Button key="m-open" onPress={() => void openPane($, PANE)}>打开 Claude 用量面板</Button>
      </Box>
    )
  })
}

// The id of the newest usage card placed in the conversation this module run.
let latestCard: string | null = null

async function placeCard($: EngineInterface): Promise<string> {
  const id = `card-${Date.now().toString(36)}`
  latestCard = id
  const r = await $.ui.place({ id })
  void refresh($).catch(() => {})
  return r.isPlaced ? '已在对话中放入实时用量卡。' : `没能放入用量卡：${r.reason}`
}

async function noteCall($: EngineInterface, c: Call): Promise<void> {
  await scrollRest($)
  await update($, call, prev => ({ ...c, turnMs: prev?.turnMs ?? null }))
  await update($, calls, prev => [...(prev ?? []), c].slice(-CALL_LOG))
}

// The tree each site drew last, and what it was drawn from.
const drawn = new Map<string, { key: string; tree: any }>()

// Draws the pane, or hands back the last tree when only the scroll moved. The
// state is read either way: that is what has the engine ask again on a write.
async function dashboard($: EngineInterface, e: any, next: (e: any) => any): Promise<any> {
  if (e.component !== 'Pane' || !PANE_IDS.includes(e.requestId)) return drawDashboard($, e, next)
  const s = await read($, stats)
  const lv = await read($, live)
  const c = await read($, call)
  const list = await read($, calls)
  const { scroll, isFocused, isPromptCovered, view, ...props } = e.props ?? {}
  const site = `${e.surface}:${e.requestId}`
  const key = JSON.stringify([props, await read($, settings), s, lv, c?.at, c?.turnMs, list?.length, list?.[list.length - 1]?.at, Math.floor(Date.now() / 60000)])
  const last = drawn.get(site)
  const isKept = last?.key === key
  if (isNum(scroll?.offset)) noteScroll(site, scroll.offset, isKept)
  if (isKept) return last!.tree
  const tree = await drawDashboard($, e, next)
  drawn.set(site, { key, tree })
  return tree
}

async function drawDashboard($: EngineInterface, e: any, next: (e: any) => any): Promise<any> {
  // A usage card placed in the conversation draws the same dashboard, without
  // the settings; an older card gives way to the newest one.
  const isRow = e.component === 'Placed'
  if (isRow ? e.props?.plugin !== 'daily-tokens' : !PANE_IDS.includes(e.requestId)) return next(e)
  if (isRow && latestCard !== null && e.props?.id !== latestCard) {
    const { Text } = $.ui.resolve(e)
    return <Text size="caption" dimColor>（较早的用量卡，最新的一张在下方）</Text>
  }
  const s = await read($, stats)
  const prefs: Settings = cleanSettings(await read($, settings))
  const lv = forPlan(await read($, live), prefs.plan)
  const callList = (await read($, calls)) ?? []
  const el = $.ui.resolve(e)
  const { Box, Text, Button } = el
  const isRich = e.surface === 'desktop' || e.surface === 'mobile'
  const Svg = isRich ? (el as any).Svg : null
  const now = Date.now()

  // ---- limits
  const limits = (lv?.limits ?? []).slice().sort((a, b) => (a.kind === 'five_hour' ? -1 : b.kind === 'five_hour' ? 1 : 0))
  const limitCard = (l: LimitRow) => {
    const o = outlook(l, now)
    const name = LIMIT_NAME[l.kind] ?? l.kind
    const spend = l.kind === 'five_hour' ? s?.spend5h : l.kind === 'seven_day' ? s?.spend7d : null
    const perPct = spend && l.percentUsed >= 1 ? spend.cost / l.percentUsed : null
    const col = levelColor(l.percentUsed)
    const bCol = levelBorder(l.percentUsed)
    if (prefs.limitStyle === 'line') {
      return (
        <Box key={`card-${l.kind}`} flexDirection="row" alignItems="center" columnGap={2} flexWrap="wrap">
          <Text weight="semibold" color={T_FG}>{name}</Text>
          {Svg ? (
            <Svg source={cellsSvg(l.percentUsed, o.projected)} alt={`${name} 已用 ${l.percentUsed}%`} width={220} height={14} />
          ) : (
            <Text color={col}>{miniBar(l.percentUsed, 12)}</Text>
          )}
          <Text weight="bold" color={col} tabular>剩余 {Math.max(0, Math.round(100 - l.percentUsed))}%</Text>
          {o.fullAt !== null ? (
            <Text size="footnote" color={UI.danger} weight="semibold">⚠ 约 {fmtWhen(o.fullAt)} 用满</Text>
          ) : null}
          {o.resetAt !== null && <Text size="footnote" dimColor tabular>↻ {fmtLeft(o.left ?? 0)}后重置</Text>}
        </Box>
      )
    }
    const isCells = prefs.limitStyle === 'cells'
    return (
      <Box
        key={`card-${l.kind}`}
        flexDirection="row"
        gap={2}
        flexGrow={1}
        minWidth={34}
        paddingX={isRich ? 2 : 1}
        paddingY={1}
        borderStyle="round"
        borderColor={bCol}
        alignItems="center"
      >
        {Svg && isCells ? null : Svg ? (
          <Svg source={ringSvg(l.percentUsed, o.projected, l.kind, prefs.fx)} alt={`${name} 已用 ${l.percentUsed}%`} width={80} height={80} />
        ) : (
          <Text color={col} bold>{miniBar(l.percentUsed, 12)} {Math.round(l.percentUsed)}%</Text>
        )}
        <Box flexDirection="column" flexGrow={1}>
          <Box flexDirection="row" columnGap={2} alignItems="center" flexWrap="wrap">
            <Text weight="semibold" color={T_FG}>{name}</Text>
            <Text size="heading" weight="bold" color={col} tabular>剩余 {Math.max(0, Math.round(100 - l.percentUsed))}%</Text>
          </Box>
          {Svg && isCells && <Svg source={cellsSvg(l.percentUsed, o.projected)} alt={`${name} 已用 ${l.percentUsed}%`} width={220} height={14} />}
          {o.resetAt !== null && (
            <Text size="footnote" tabular>
              ↻ {fmtLeft(o.left ?? 0)}后重置 <Text dimColor>（{fmtWhen(o.resetAt)}）</Text>
            </Text>
          )}
          {(o.fullAt !== null || o.projected !== null || spend) && (
            <Box flexDirection="row" columnGap={1} flexWrap="wrap">
              {o.fullAt !== null ? <Text size="footnote" color={UI.danger} weight="semibold" tabular>⚠ 约 {fmtWhen(o.fullAt)} 用满</Text> : o.projected !== null ? <Text size="footnote" dimColor tabular>重置时约 {Math.round(o.projected)}%</Text> : null}
              {spend ? <Text size="footnote" dimColor tabular>本窗口 {fmtTokens(spend.tokens)} ≈ {fmtUsd(spend.cost)}</Text> : null}
              {spend && perPct !== null ? <Text size="footnote" dimColor tabular>满额 ≈ {fmtUsd(perPct * 100)}</Text> : null}
            </Box>
          )}
        </Box>
      </Box>
    )
  }

  // A big figure: an Svg with the text effect where there is one, else a Text.
  const figure = (key: string, value: string, color: string, size: 'heading' | 'title') => {
    if (!Svg || prefs.fx === 'off' || value === '—') return <Text size={size} weight="bold" color={color} tabular>{value}</Text>
    const f = figSvg(value, size === 'title' ? 22 : 18, color, fxNow(`fig:${key}`, value, prefs.fx))
    return <Svg source={f.source} width={f.width} height={f.height} alt={value} />
  }

  const section = (title: string, extra?: string) => (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={isRich ? 2 : 1} gap={1} flexWrap="wrap">
      <Text weight="bold" color={T_FG}>{title}</Text>
      {extra ? <Text size="caption" dimColor>{extra}</Text> : null}
    </Box>
  )

  // The four token kinds on one wrapping line: tokens, then their cost.
  const kindLine = (key: string, tk: TokenCounts, c: CostParts) => (
    <Box key={key} flexDirection="row" flexWrap="wrap" columnGap={3}>
      {KINDS.map(k => (
        <Text key={`${key}-${k}`} size="footnote" tabular>
          <Text color={COLORS[k]}>●</Text> {LABELS[k]} <Text color={T_FG} weight="semibold">{fmtTokens(tk[k])}</Text> <Text dimColor>{fmtUsd(c[k])}</Text>
        </Text>
      ))}
    </Box>
  )

  // Charts are laid out at the pane's real width so their text stays 1:1.
  const cols = typeof (e.props as any)?.bodyColumns === 'number' ? (e.props as any).bodyColumns : 60
  const chartW = Math.max(280, Math.min(1600, cols * PANE_COL_PX - 6))
  const rangeDays = prefs.range
  const rg = s?.ranges?.find(r => r.days === rangeDays) ?? s?.ranges?.[0] ?? null
  const rangeName = (n: number) => (n === 7 ? '近 1 周' : n === 30 ? '近 1 月' : n === 90 ? '近 3 月' : `近 ${n} 天`)
  const shownDays = s ? s.days.slice(-rangeDays) : []
  const week = s ? s.days.slice(-7) : []
  const todayModel = new Map((s?.models ?? []).map(m => [m.model, m]))
  const projects = rg?.projects ?? []
  const models = rg?.models ?? []
  const hidden = new Set(prefs.hidden)
  const shows = (k: string) => !hidden.has(k)
  const isFull = e.requestId === PANE_FULL
  const isWidget = (e.props as any)?.placement === 'widget'
  const toggleIn = (list: string[], k: string) => (list.includes(k) ? list.filter(x => x !== k) : [...list, k])

  // ---- today, against yesterday and the 7 days before
  const todayCost = s ? totalOf(s.cost) : 0
  const todayTokens = s ? totalOf(s.tokens) : 0
  const yest = s && s.days.length >= 2 ? s.days[s.days.length - 2]! : null
  const before = s ? s.days.slice(-8, -1).filter(d => d.requests > 0) : []
  const avg7 = before.length ? before.reduce((a, d) => a + d.cost, 0) / before.length : null
  const todayHours = s?.heat?.[s.heat.length - 1] ?? []
  const peakHour = todayHours.reduce((best, c, h) => (c.cost > (todayHours[best]?.cost ?? 0) ? h : best), 0)
  const compare = (label: string, base: number | null, value = todayCost) => {
    if (base === null || base <= 0) return <Text size="footnote" dimColor>{label} —</Text>
    const d = ((value - base) / base) * 100
    return (
      <Text size="footnote" tabular>
        <Text dimColor>{label} </Text>
        <Text color={d > 0 ? UI.warn : UI.good} weight="semibold">{d > 0 ? '▲' : '▼'} {Math.abs(Math.round(d))}%</Text>
        <Text dimColor> （{fmtUsd(base)}）</Text>
      </Text>
    )
  }

  // This calendar week, Monday to today, from the daily rows.
  const weekDay = ((s ? new Date(`${s.date}T12:00:00`) : new Date(now)).getDay() + 6) % 7
  const thisWeek = s ? s.days.slice(-(weekDay + 1)) : []
  const sumOf = (rows: DayRow[]) => {
    const t = zeroT(), c = zeroT()
    let requests = 0
    const sub = zeroShare()
    for (const d of rows) {
      for (const k of KINDS) { t[k] += d.t[k]; c[k] += d.c[k] }
      requests += d.requests
      if (d.sub) addShare(sub, d.sub)
    }
    return { tokens: t, cost: c, requests, sub, total: totalOf(c), totalT: totalOf(t) }
  }
  const wk = sumOf(thisWeek)
  // Last week up to the same weekday, and the four whole weeks before this one.
  const lastSame = s && s.days.length >= weekDay + 8 ? sumOf(s.days.slice(-(weekDay + 8), -7)).total : null
  const prev4 = s && s.days.length >= weekDay + 29 ? sumOf(s.days.slice(-(weekDay + 29), -(weekDay + 1))).total / 4 : null
  const weekActive = thisWeek.filter(d => d.requests > 0).length
  const weekPeak = thisWeek.reduce<DayRow | null>((a, d) => (!a || d.cost > a.cost ? d : a), null)
  const md = (date: string) => date.slice(5).replace('-', '/')
  // Main conversations against subagents, for today, this week or a range.
  const sourceBlock = (id: string, total: { tokens: number; cost: number; requests: number }, sub: Share, agents?: number) => {
    if (total.requests === 0) return null
    const main = total.cost - sub.cost
    const pct = (c: number) => (total.cost > 0 ? ` · ${Math.round((c / total.cost) * 100)}%` : '')
    return (
      <Box key={id} flexDirection="row" columnGap={2} flexWrap="wrap">
        <Text size="footnote" tabular><Text color={T_FG} weight="semibold">主对话</Text>{` ≈ ${fmtUsd(main)}${pct(main)}`}<Text dimColor>{` · ${(total.requests - sub.requests).toLocaleString()} 次`}</Text></Text>
        <Text size="footnote" tabular><Text color={UI.violet} weight="semibold">子代理</Text>{` ≈ ${fmtUsd(sub.cost)}${pct(sub.cost)}`}<Text dimColor>{` · ${sub.requests.toLocaleString()} 次${agents ? `（${agents} 个）` : ''}`}</Text></Text>
      </Box>
    )
  }
  const weekEnd = localDate(new Date(midnight(now) + (6 - weekDay) * DAY + DAY / 2))

  // A row of choice buttons; the chosen one is marked.
  const choices = <V,>(key: string, options: [V, string][], current: V, pick: (v: V) => void) => (
    <Box key={key} flexDirection="row" gap={1} flexWrap="wrap">
      {options.map(([v, label]) => (
        <Button key={`${key}-${String(v)}`} label={v === current ? `● ${label}` : label} onPress={() => pick(v)} />
      ))}
    </Box>
  )
  // Tabs: on desktop each is its name over a line, coloured under the open one;
  // elsewhere the same buttons as a choice.
  const tabBar = <V extends string,>(key: string, options: [V, string][], current: V, pick: (v: V) => void) =>
    e.surface !== 'desktop' ? choices(key, options, current, pick) : (
      <Box key={key} flexDirection="row" flexWrap="wrap">
        {options.map(([v, label]) => (
          <Button key={`${key}-${v}`} label={v === current ? `${label}（当前）` : label} plain onPress={() => pick(v)}>
            <Box flexDirection="column">
              <Box paddingX={1}>
                <Text weight={v === current ? 'bold' : undefined} color={v === current ? ACCENT : undefined} dimColor={v !== current}>{label}</Text>
              </Box>
              <Box height={0.3} flexShrink={0} backgroundColor={v === current ? ACCENT : undefined} />
            </Box>
          </Button>
        ))}
      </Box>
    )
  // Buttons that each switch one item of a list on or off.
  const toggles = (key: string, options: [string, string][], isOn: (k: string) => boolean, flip: (k: string) => void) => (
    <Box key={key} flexDirection="row" gap={1} flexWrap="wrap">
      {options.map(([k, label]) => (
        <Button key={`${key}-${k}`} label={isOn(k) ? `● ${label}` : `○ ${label}`} onPress={() => flip(k)} />
      ))}
    </Box>
  )
  const setRow = (key: string, label: string, hint: string, control: unknown) => (
    <Box key={key} flexDirection="row" justifyContent="space-between" alignItems="center" gap={2} flexWrap="wrap">
      <Box flexDirection="column" flexShrink={1}>
        <Text weight="semibold" color={T_FG}>{label}</Text>
        <Text size="caption" dimColor>{hint}</Text>
      </Box>
      {control as any}
    </Box>
  )
  // Subscription value: what the usage would cost at API prices, against the
  // plan's price. "用满" figures scale a window's spend by its percent used.
  const planPrice = prefs.plan
  const planName = PLANS.find(([v]) => v === planPrice)?.[1] ?? ''
  const l5 = limits.find(l => l.kind === 'five_hour')
  const l7 = limits.find(l => l.kind === 'seven_day')
  const fullOf = (spend: WindowSpend | null | undefined, l: LimitRow | undefined) =>
    spend && l && l.percentUsed >= 1 ? spend.cost / (l.percentUsed / 100) : null
  const full5 = fullOf(s?.spend5h, l5)
  const full7 = fullOf(s?.spend7d, l7)
  const fullMonth = full7 !== null ? (full7 * 30) / 7 : null
  const month30 = s?.ranges?.find(r => r.days === 30)?.cost ?? null
  const times = (v: number | null) => (v !== null && planPrice > 0 ? `${(v / planPrice).toFixed(1)} 倍订阅费` : null)
  const valueTile = (key: string, label: string, value: number | null, sub: string | null, sub2: string | null, accent?: boolean) => (
    <Box
      key={key}
      flexDirection="column"
      flexGrow={1}
      minWidth={14}
      paddingX={isRich ? 2 : 1}
      paddingY={isRich ? 1 : 0}
      borderStyle="round"
      borderColor={accent ? UI.violetBorder : UI.border}
    >
      <Text size="caption" color={accent ? UI.violet : undefined} dimColor={!accent} weight={accent ? 'semibold' : undefined}>{label}</Text>
      {figure(key, value !== null ? `≈ ${fmtUsd(value)}` : '—', accent ? UI.violet : UI.good, 'heading')}
      <Text size="caption" color={sub && planPrice > 0 ? UI.violet : undefined} dimColor={!(sub && planPrice > 0)} weight={sub && planPrice > 0 ? 'semibold' : undefined} tabular>{sub ?? ' '}</Text>
      <Text size="caption" dimColor tabular>{sub2 ?? ' '}</Text>
    </Box>
  )

  const rangeTile = (n: number, label: string, cost: number, tokens: number, requests: number, active: number) => (
    <Box
      key={`rt-${n}`}
      flexDirection="column"
      flexGrow={1}
      minWidth={16}
      paddingX={isRich ? 2 : 1}
      paddingY={isRich ? 1 : 0}
      borderStyle="round"
      borderColor={n === rangeDays ? ACCENT : UI.border}
    >
      <Text size="caption" color={n === rangeDays ? ACCENT : undefined} dimColor={n !== rangeDays} weight={n === rangeDays ? 'semibold' : undefined}>{label}</Text>
      {figure(`rt-${n}`, `≈ ${fmtUsd(cost)}`, UI.good, 'heading')}
      <Text size="caption" dimColor tabular>{fmtTokens(tokens)} · {requests.toLocaleString()} 次</Text>
      {n > 1 ? <Text size="caption" dimColor tabular>日均 ≈ {fmtUsd(cost / Math.max(1, active))} · 活跃 {active} 天</Text> : <Text size="caption" dimColor> </Text>}
    </Box>
  )

  // ---- the widget: a glance, with a way back to the whole dashboard
  if (isWidget) {
    return (
      <Box flexDirection="column" gap={1} padding={1}>
        {limits.map(l => {
          const o = outlook(l, now)
          return (
            <Text key={`w-${l.kind}`} tabular>
              <Text dimColor>{l.kind === 'five_hour' ? '5h ' : l.kind === 'seven_day' ? '7d ' : `${l.kind} `}</Text>
              <Text color={levelColor(l.percentUsed)} bold>{miniBar(l.percentUsed, 8)} {Math.round(l.percentUsed)}%</Text>
              {o.resetAt !== null ? <Text color={o.fullAt !== null ? UI.danger : undefined} dimColor={o.fullAt === null}> ↻ {fmtLeft(o.left ?? 0, true)}</Text> : null}
            </Text>
          )
        })}
        {lv && lv.contextPercent !== null && (
          <Text key="w-ctx" tabular>
            <Text dimColor>Ctx </Text>
            <Text color={levelColor(lv.contextPercent)} bold>{miniBar(lv.contextPercent, 8)} {Math.round(lv.contextPercent)}%</Text>
          </Text>
        )}
        {s && (
          <Text tabular>
            <Text dimColor>今日 </Text>
            <Text color={UI.good} bold>≈ {fmtUsd(todayCost)}</Text>
            <Text dimColor> · {fmtTokens(todayTokens)}</Text>
          </Text>
        )}
        {s && <Text size="caption" dimColor tabular>本会话 ≈ {fmtUsd(s.sessionCost)} · {s.sessionCalls} 次调用</Text>}
        <Button key="w-open" label="打开详情" onPress={() => openPane($, PANE)} />
      </Box>
    )
  }

  // ---- the sections, drawn in the order the person set (prefs.order). Those
  // that need the scan take its result; limits and context draw without it.
  const blocks: Record<string, (s: Stats) => any> = {
    limits: () => limits.length > 0 && (
      <Box flexDirection="column" gap={1}>
        {section('订阅额度', lv ? `${fmtClock(lv.updatedAt)} 读取` : undefined)}
        <Box flexDirection={prefs.limitStyle === 'line' ? 'column' : 'row'} gap={1} flexWrap={prefs.limitStyle === 'line' ? undefined : 'wrap'}>
          {limits.map(limitCard)}
        </Box>
      </Box>
    ),
    context: () => lv && (lv.contextPercent !== null || lv.ctxParts) && (() => {
      const parts = lv.ctxParts ?? []
      const max = lv.ctxMax ?? lv.contextWindow
      const used = parts.filter(p => p.kind !== 'free' && p.kind !== 'buffer').reduce((a, p) => a + p.tokens, 0)
      const cacheLeft = lv.cacheExpiresAt !== null ? lv.cacheExpiresAt - now : null
      return (
        <Box flexDirection="column" gap={1}>
          {section('上下文组成', lv.contextPercent !== null ? `已用 ${Math.round(lv.contextPercent)}% · ${fmtTokens(lv.contextTokens ?? 0)} / ${fmtTokens(lv.contextWindow)}` : undefined)}
          {parts.length > 0 && Svg && (
            <Svg source={ctxSvg(parts, max, chartW)} width={chartW} height={18} alt={`上下文按类别：已用约 ${fmtTokens(used)}`} />
          )}
          {parts.length > 0 ? (
            <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
              {parts.map((p, i) => (
                <Text key={`cx-${i}`} size="footnote" tabular>
                  <Text color={ctxColor(p, i)}>■</Text> {p.name} <Text dimColor>{fmtTokens(p.tokens)}</Text>
                </Text>
              ))}
              {lv.cacheWarm !== null && (
                <Text key="cx-cache" size="footnote" color={lv.cacheWarm && cacheLeft !== null && cacheLeft > 0 ? UI.cache : undefined} dimColor={!(lv.cacheWarm && cacheLeft !== null && cacheLeft > 0)} tabular>
                  {lv.cacheWarm && cacheLeft !== null && cacheLeft > 0 ? `提示缓存 ${fmtLeft(cacheLeft, true)}后过期` : '提示缓存已冷'}
                </Text>
              )}
            </Box>
          ) : (
            <Text size="footnote" dimColor>分类明细在下一次刷新时读取（本地估算，不发请求）。</Text>
          )}
        </Box>
      )
    })(),
    today: s => (
      <Box flexDirection="column" gap={1}>
        {section('今日', s.date)}
        <Box
          flexDirection="column"
          gap={1}
          paddingX={isRich ? 2 : 1}
          paddingY={isRich ? 1 : 0}
          borderStyle="round"
          borderColor={UI.border}
        >
          <Box flexDirection="row" columnGap={3} rowGap={1} flexWrap="wrap" alignItems="flex-end">
            <Box flexDirection="column">
              <Text size="caption" dimColor>总用量</Text>
              {figure('td-t', fmtTokens(todayTokens), T_FG, 'title')}
            </Box>
            <Box flexDirection="column">
              <Text size="caption" dimColor>API 等值</Text>
              {figure('td-c', `≈ ${fmtUsd(todayCost)}`, UI.good, 'title')}
            </Box>
            <Box flexDirection="column">
              <Text size="caption" dimColor>本会话</Text>
              {figure('td-s', `≈ ${fmtUsd(s.sessionCost)}`, UI.violet, 'title')}
            </Box>
            <Box flexDirection="column">
              {compare('比昨天', yest ? yest.cost : null)}
              {compare('比 7 日均', avg7)}
            </Box>
          </Box>
          <Text size="footnote" dimColor tabular>
            {s.requests.toLocaleString()} 次请求 · {s.sessions} 个会话 · 缓存命中{' '}
            {Math.round((s.tokens.cacheRead / Math.max(1, s.tokens.input + s.tokens.cacheWrite + s.tokens.cacheRead)) * 100)}%
            {s.requests > 0 ? ` · 每次 ≈ ${fmtUsd(todayCost / s.requests)}` : ''}
            {todayHours[peakHour] && todayHours[peakHour]!.cost > 0 ? ` · 最忙 ${String(peakHour).padStart(2, '0')} 时` : ''}
          </Text>
          {kindLine('kt', s.tokens, s.cost)}
          {s.sub && sourceBlock('src-today', { tokens: todayTokens, cost: todayCost, requests: s.requests }, s.sub, s.sub.agents)}
        </Box>
        <Text size="caption" dimColor>每小时{prefs.heatMetric === 'tokens' ? ' Tokens' : '费用'}</Text>
        {Svg ? (
          (() => {
            const src = fitChart(chartW, W => hourSvg(todayHours, W, now, prefs.heatMetric === 'tokens' ? 'tokens' : 'cost'))
            return <Svg source={src} width={chartW} height={drawnH()} alt="今天每小时的用量" isInteractive />
          })()
        ) : (
          <Text mono tabular>
            {todayHours.map(c => (c.tokens > 0 ? '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor(Math.sqrt(c.tokens / Math.max(1, ...todayHours.map(x => x.tokens))) * 7.99))] : '·')).join('')}
          </Text>
        )}

        <Text size="footnote" weight="semibold" color={T_FG}>今日模型 · {s.models.length} 个</Text>
        {s.models.length === 0 ? (
          <Text dimColor>今天还没有用量。</Text>
        ) : Svg ? (
          <Box flexDirection="column">
            {rankCharts(
              s.models.map(m => ({
                name: shortModel(m.model),
                mark: m.isPriced ? undefined : '*',
                cost: m.cost,
                tokens: m.tokens,
                tip: [
                  { label: 'Tokens', value: fmtTokens(m.tokens) },
                  { label: '请求', value: m.requests ? `${m.requests} 次` : '—' },
                  { label: '输出', value: fmtTokens(m.output ?? 0) },
                  { label: '缓存读取', value: fmtTokens(m.cacheRead ?? 0) },
                  { label: '每次请求', value: m.requests ? `≈ ${fmtUsd(m.cost / m.requests)}` : '—' },
                ],
                note: m.isPriced ? undefined : '未知模型，按 Opus 5.5 标价估算',
              })),
              chartW,
              UI.model,
            ).map((c, i) => (
              <Svg key={`tm-${i}`} source={c.src} width={chartW} height={c.h} alt="今天各模型的用量" isInteractive />
            ))}
          </Box>
        ) : (
          <Box flexDirection="column">
            {s.models.map(m => (
              <Box key={`tm-${m.model}`} flexDirection="row" justifyContent="space-between">
                <Text mono>{m.model}{m.isPriced ? '' : ' *'}</Text>
                <Text tabular>{m.requests ?? 0} 次 · {fmtTokens(m.tokens)} · <Text color={UI.good} bold>{fmtUsd(m.cost)}</Text></Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    ),
    calls: () => (() => {
      const shown = filterCalls(callList, prefs.callFilter)
      const a = callAverages(callList)
      const slow = filterCalls(callList, 'slow').length
      const miss = filterCalls(callList, 'lowcache').length
      // The dock is too narrow for every column: there the table keeps the
      // seven that matter, and the rest stay in the chart's tooltips.
      const isNarrow = chartW < 520
      const modelIds = [...new Set(callList.map(c => shortModel(c.model)))]
      const hasModels = chartW >= 620 && modelIds.length > 1
      const cols: [string, number, (c: Call) => string][] = [
        ['时间', -5, c => fmtClock(c.at)],
        ...(hasModels ? [['模型', -12, (c: Call) => shortModel(c.model).slice(0, 12)] as [string, number, (c: Call) => string]] : []),
        ['首字', 6, c => fmtMs(c.ttftMs)],
        ['tok/s', 5, c => (c.tokensPerSecond !== null ? c.tokensPerSecond.toFixed(0) : '—')],
        ...(isNarrow ? [] : [['耗时', 6, (c: Call) => fmtMs(c.durationMs)] as [string, number, (c: Call) => string]]),
        ['输出', 6, c => fmtTokens(c.outputTokens)],
        ['新输入', 6, c => fmtTokens(c.newTokens)],
        ...(isNarrow ? [] : [['缓存', 6, (c: Call) => fmtTokens(c.cachedTokens)] as [string, number, (c: Call) => string]]),
        ['命中', 4, c => (c.stepHit !== null ? `${Math.round(c.stepHit)}%` : '—')],
        ['费用', 7, c => callUsd(c.cost ?? 0)],
      ]
      const tone = (c: Call) => ((c.ttftMs !== null && c.ttftMs >= SLOW_TTFT) ? UI.danger : (c.stepHit !== null && c.stepHit < LOW_HIT) ? UI.warn : undefined)
      const listed = shown.slice(-15).reverse()
      const slowest = callList.reduce((m, c) => (c.ttftMs !== null && c.ttftMs > m ? c.ttftMs : m), 0)
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={isRich ? 2 : 1} gap={1} flexWrap="wrap">
            <Text weight="bold" color={T_FG}>调用明细 · 本会话</Text>
            {choices('callf', [['all', `全部 ${callList.length}`], ['slow', `首字 ≥${SLOW_TTFT / 1000}s · ${slow}`], ['lowcache', `命中 <${LOW_HIT}% · ${miss}`]] as [Settings['callFilter'], string][], prefs.callFilter, v => void changeSettings($, { callFilter: v }))}
          </Box>
          {callList.length === 0 ? (
            <Text dimColor>本会话还没有模型调用；下一次回复后开始记录（首字延迟、速度、缓存、费用）。</Text>
          ) : (
            <Box flexDirection="column" gap={1}>
              <Text size="footnote" tabular>
                <Text dimColor>平均命中 </Text><Text color={UI.cache} bold>{a.hit !== null ? `${a.hit.toFixed(1)}%` : '—'}</Text>
                <Text dimColor> · </Text><Text color={UI.good} bold>{a.tps !== null ? Math.round(a.tps) : '—'} tok/s</Text>
                <Text dimColor> · 首字 </Text><Text color={UI.infoLight} bold>{fmtMs(a.ttft)}</Text>
                {slowest > 0 ? <Text dimColor>（最慢 <Text color={slowest >= SLOW_TTFT ? UI.danger : undefined}>{fmtMs(slowest)}</Text>）</Text> : null}
                <Text dimColor> · 合计 ≈ </Text><Text color={UI.warn} bold>{fmtUsd(a.cost)}</Text>
                <Text dimColor> · 每次 ≈ {callUsd(a.cost / callList.length)}{!hasModels && modelIds.length === 1 ? ` · ${modelIds[0]}` : ''}</Text>
              </Text>
              {Svg && <Svg source={fitChart(chartW, W => callsSvg(callList, W))} width={chartW} height={drawnH()} alt="本会话每次调用的缓存命中率，命中低的标出费用" isInteractive />}
              {/* One Box a column, so the columns line up whatever the font makes of CJK. */}
              {listed.length === 0 ? <Text mono dimColor>（没有符合条件的调用）</Text> : (
                <Box flexDirection="row" columnGap={2} overflowX="scroll">
                  {cols.map(([name, w, get]) => (
                    <Box key={`col-${name}`} flexDirection="column" alignItems={w < 0 ? 'flex-start' : 'flex-end'} flexShrink={0}>
                      <Text mono dimColor>{name}</Text>
                      {listed.map((c, i) => (
                        <Text key={`${name}-${i}`} mono tabular color={tone(c)}>{get(c)}</Text>
                      ))}
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          )}
        </Box>
      )
    })(),
    week: s => (
      <Box flexDirection="column" gap={1}>
        {section('本周', thisWeek.length ? `${md(thisWeek[0]!.date)} – ${md(weekEnd)}（周一起）` : '')}
        <Box
          flexDirection="column"
          gap={1}
          paddingX={isRich ? 2 : 1}
          paddingY={isRich ? 1 : 0}
          borderStyle="round"
          borderColor={UI.border}
        >
          <Box flexDirection="row" columnGap={3} rowGap={1} flexWrap="wrap" alignItems="flex-end">
            <Box flexDirection="column">
              <Text size="caption" dimColor>本周总用量</Text>
              {figure('wk-t', fmtTokens(wk.totalT), T_FG, 'title')}
            </Box>
            <Box flexDirection="column">
              <Text size="caption" dimColor>API 等值</Text>
              {figure('wk-c', `≈ ${fmtUsd(wk.total)}`, UI.good, 'title')}
            </Box>
            <Box flexDirection="column">
              {compare('比上周同期', lastSame, wk.total)}
              {compare('比 4 周均', prev4, wk.total)}
            </Box>
          </Box>
          <Text size="footnote" dimColor tabular>
            {wk.requests.toLocaleString()} 次请求 · 活跃 {weekActive}/{weekDay + 1} 天 · 日均 ≈ {fmtUsd(wk.total / Math.max(1, weekActive))}
            {weekPeak && weekPeak.cost > 0 && weekActive > 1 ? ` · 最多周${WEEK[new Date(`${weekPeak.date}T12:00:00`).getDay()]} ${fmtUsd(weekPeak.cost)}` : ''}
            {weekDay < 6 && wk.total > 0 ? ` · 整周预计 ≈ ${fmtUsd((wk.total / (weekDay + 1)) * 7)}` : ''}
          </Text>
          {kindLine('kw', wk.tokens, wk.cost)}
          {sourceBlock('src-week', { tokens: wk.totalT, cost: wk.total, requests: wk.requests }, wk.sub)}
        </Box>
        {Svg ? (
          (() => {
            const src = fitChart(chartW, W => trendSvg(thisWeek, W, date => `周${WEEK[new Date(`${date}T12:00:00`).getDay()]} ${md(date)}`))
            return <Svg source={src} width={chartW} height={drawnH()} alt="本周每天的用量" isInteractive />
          })()
        ) : (
          <Box flexDirection="column">
            {thisWeek.map(d => (
              <Text key={`wd-${d.date}`} tabular>
                周{WEEK[new Date(`${d.date}T12:00:00`).getDay()]} {md(d.date)}  {fmtTokens(d.tokens)} · <Text color={UI.good}>{fmtUsd(d.cost)}</Text>
              </Text>
            ))}
          </Box>
        )}
      </Box>
    ),
    estimate: s => (
      <Box flexDirection="column" gap={1}>
        {section('费用估算', 'API 标价 · 日均按活跃天')}
        {<Box flexDirection="row" gap={1} flexWrap="wrap">
          {rangeTile(1, '今日', totalOf(s.cost), totalOf(s.tokens), s.requests, 1)}
          {(s.ranges ?? []).map(r => rangeTile(r.days, rangeName(r.days), r.cost, r.tokens, r.requests, r.activeDays))}
        </Box>}
        {rg && rg.activeDays > 0 && (
          <Text size="footnote" dimColor tabular>
            按{rangeName(rg.days)}推算，每月 ≈ {fmtUsd((rg.cost / rg.activeDays) * 30)}（每天都用）{rg.days === 30 ? '' : ` / ≈ ${fmtUsd((rg.cost / rg.days) * 30)}（按实际频率）`}
          </Text>
        )}
      </Box>
    ),
    value: s => (
      <Box flexDirection="column" gap={1}>
    {section('订阅价值', planPrice > 0 ? `${planName} / 月${month30 !== null ? ` · 近 1 月 ≈ ${fmtUsd(month30)} = ${(month30 / planPrice).toFixed(1)} 倍` : ''}` : '选择订阅方案，可算出是订阅费的几倍')}
    {!isRow && (planPrice > 0
      ? choices('plan', PLANS, planPrice, v => void changeSettings($, { plan: v }))
      : setRow('s-plan', '订阅方案', '官方月费；Max 原 Max 5x，Ultra 原 Max 20x（没有 5 小时额度）', choices('plan', PLANS, planPrice, v => void changeSettings($, { plan: v }))))}
    <Box flexDirection="row" gap={1} flexWrap="wrap">
      {valueTile('v-full-month', '每月额度用满', fullMonth, times(fullMonth), full7 !== null ? `由周额度推算（×30/7）` : '等待周额度读数')}
      {valueTile('v-full-week', '每周额度用满', full7, null, l7 && s?.spend7d ? `本周已用 ${Math.round(l7.percentUsed)}% ≈ ${fmtUsd(s.spend7d.cost)}` : '等待周额度读数')}
      {planPrice !== ULTRA && valueTile('v-full-5h', '5 小时额度用满', full5, null, l5 && s?.spend5h ? `本窗口已用 ${Math.round(l5.percentUsed)}% ≈ ${fmtUsd(s.spend5h.cost)}` : '等待 5 小时额度读数')}
    </Box>
    <Text size="footnote" dimColor>
      "用满" = 本窗口已花的 API 等值 ÷ 已用百分比，窗口刚开始时误差大；只统计本机，同一账户在别的设备上也用时会偏高。
    </Text>
      </Box>
    ),
    life: s => s.life && (() => {
      const life = s.life
      const stat = (key: string, value: string, label: string, color?: string) => (
        <Box key={key} flexDirection="column" alignItems="center" flexGrow={1} minWidth={14} paddingY={isRich ? 1 : 0}>
          <Text size="heading" weight="bold" color={color ?? T_FG} tabular>{value}</Text>
          <Text size="caption" dimColor>{label}</Text>
        </Box>
      )
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={isRich ? 2 : 1} gap={1} flexWrap="wrap">
            <Text weight="bold" color={T_FG}>生涯用量</Text>
            {choices('lifem', [['day', '每日'], ['week', '每周'], ['total', '累计']] as ['day' | 'week' | 'total', string][], prefs.lifeMode, v => void changeSettings($, { lifeMode: v }))}
          </Box>
          {Svg ? (() => {
            const src = lifeStatsSvg([
              [fmtCn(life.tokens), '累计 Token', ACCENT],
              [life.best ? fmtCn(life.best.tokens) : '—', '单日最高'],
              [life.longestTaskMs > 0 ? fmtSpan(life.longestTaskMs) : '—', '最长任务'],
              [`${life.longestStreak} 天`, '最长连续'],
              [`${life.currentStreak} 天`, '当前连续', life.currentStreak > 0 && life.currentStreak === life.longestStreak ? UI.good : undefined],
            ], chartW, prefs.fx)
            const statH = Number(src.match(/height="(\d+)"/)![1])
            return <Svg source={src} width={chartW} height={statH} alt={`累计 ${fmtCn(life.tokens)} tokens，最长连续 ${life.longestStreak} 天，目前连续 ${life.currentStreak} 天`} />
          })() : <Box flexDirection="row" flexWrap="wrap" paddingX={1} borderStyle="round" borderColor={UI.border}>
            {stat('l-total', fmtCn(life.tokens), '累计 Token', ACCENT)}
            {stat('l-best', life.best ? fmtCn(life.best.tokens) : '—', '单日最高')}
            {stat('l-task', life.longestTaskMs > 0 ? fmtSpan(life.longestTaskMs) : '—', '最长任务')}
            {stat('l-long', `${life.longestStreak} 天`, '最长连续')}
            {stat('l-now', `${life.currentStreak} 天`, '当前连续', life.currentStreak > 0 && life.currentStreak === life.longestStreak ? UI.good : undefined)}
          </Box>}
          {Svg ? (
            <Svg source={lifeChart(life, chartW, prefs.lifeMode)} width={chartW} height={drawnH()} alt="近几周的 Token 活动" isInteractive />
          ) : (
            <Box flexDirection="column">
              {'一二三四五六日'.split('').map((w, r) => {
                const vals = lifeValues(life, prefs.lifeMode)
                const max = Math.max(1, ...vals)
                const cells: string[] = []
                for (let i = r; i < life.days.length; i += 7) {
                  const v = vals[i]!
                  cells.push(v > 0 ? '░▒▓█'[Math.min(3, Math.floor(Math.sqrt(v / max) * 4))]! : '·')
                }
                return <Text key={`life-${w}`} mono>{w} {cells.join('')}</Text>
              })}
            </Box>
          )}
          <Text size="footnote" dimColor tabular>
            累计 ≈ {fmtUsd(life.cost)}（API 等值）· {life.requests.toLocaleString()} 次请求 · 活跃 {life.activeDays} 天
            {life.firstDate ? ` · 自 ${life.firstDate} 起` : ''}
            {life.best ? ` · 单日最高在 ${life.best.date}` : ''}
            {life.longestTaskAt !== null ? ` · 最长任务 ${localDate(new Date(life.longestTaskAt))}${life.longestTaskProject ? `（${life.longestTaskProject}）` : ''}` : ''}
            。只统计本机还保留的会话记录。
          </Text>
        </Box>
      )
    })(),
    heat: s => (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={isRich ? 2 : 1} gap={1} flexWrap="wrap">
          <Text weight="bold" color={T_FG}>{prefs.heatGrain === 'day' ? '用量热力图 · 近 3 月' : '用量热力图 · 近 7 天'}</Text>
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {choices('grain2', [['hour', '按小时'], ['day', '按天']] as ['hour' | 'day', string][], prefs.heatGrain, v => void changeSettings($, { heatGrain: v }))}
            {choices('heatm', [['tokens', 'Tokens'], ['cost', '费用']] as ['tokens' | 'cost', string][], prefs.heatMetric, v => void changeSettings($, { heatMetric: v }))}
          </Box>
        </Box>
        {Svg ? (
          (() => {
            const src = prefs.heatGrain === 'day'
              ? fitChart(chartW, W => calendarSvg(s.days, W, prefs.heatMetric))
              : fitChart(chartW, W => heatSvg(s, W, now, prefs.heatMetric))
            return <Svg source={src} width={chartW} height={drawnH()} alt={prefs.heatGrain === 'day' ? '近 3 个月每天的用量热力图' : '近 7 天每小时的用量热力图'} isInteractive />
          })()
        ) : prefs.heatGrain === 'day' ? (
          <Box flexDirection="column">
            {'一二三四五六日'.split('').map((w, r) => {
              const lead = (new Date(`${s.days[0]!.date}T12:00:00`).getDay() + 6) % 7
              const max = Math.max(1, ...s.days.map(d => d.tokens))
              const cells: string[] = []
              for (let pos = r; pos < lead + s.days.length; pos += 7) {
                const d = s.days[pos - lead]
                cells.push(!d ? ' ' : d.tokens > 0 ? '░▒▓█'[Math.min(3, Math.floor(Math.sqrt(d.tokens / max) * 4))]! : '·')
              }
              return <Text key={`cal-${w}`} mono>{w} {cells.join('')}</Text>
            })}
          </Box>
        ) : (
          <Box flexDirection="column">
            {s.heat.map((row, d) => {
              const max = Math.max(1, ...s.heat.flat().map(c => c.tokens))
              return (
                <Text key={`hr-${d}`} mono tabular>
                  {dayLabel(s.heatDays[d]!)} {row.map(c => (c.tokens > 0 ? '░▒▓█'[Math.min(3, Math.floor(Math.sqrt(c.tokens / max) * 4))] : '·')).join('')}
                </Text>
              )
            })}
          </Box>
        )}
      </Box>
    ),
    trend: () => (
      <Box flexDirection="column" gap={1}>
        {section(`每日趋势 · ${rangeName(rangeDays)}`, rg ? `虚线为日均 ≈ ${fmtUsd(rg.cost / Math.max(1, rg.activeDays))} · 活跃 ${rg.activeDays} 天` : undefined)}
        {Svg ? (
          <Box flexDirection="column" gap={1}>
            {(() => {
              const src = fitChart(chartW, W => trendSvg(shownDays, W))
              return <Svg source={src} width={chartW} height={drawnH()} alt={`${rangeName(rangeDays)}每日 API 等值费用，按类型堆叠`} isInteractive />
            })()}
            <Text size="caption" dimColor>
              {KINDS.map(k => (
                <Text key={`lg-${k}`}>
                  <Text color={COLORS[k]}>■</Text> {LABELS[k]}{'   '}
                </Text>
              ))}
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column">
            {week.map(d => (
              <Text key={`d-${d.date}`} tabular>{dayLabel(d.date)}  {fmtUsd(d.cost).padStart(8)}  {fmtTokens(d.tokens)}</Text>
            ))}
          </Box>
        )}
      </Box>
    ),
    rank: () => {
      // Wide enough: projects on the left, models and clients on the right.
      const isTwo = !!Svg && chartW >= 760
      const rankW = isTwo ? Math.floor(chartW * 0.48) : chartW
      return (
      <Box flexDirection="column" gap={1}>
        {rg?.sub && sourceBlock('src-range', rg, rg.sub, rg.sub.agents)}
        <Box flexDirection={isTwo ? 'row' : 'column'} gap={1} justifyContent={isTwo ? 'space-between' : undefined} alignItems={isTwo ? 'flex-start' : undefined}>
        <Box flexDirection="column" gap={1} width={isTwo ? '48%' : undefined}>
        {section(`项目排行 · ${rangeName(rangeDays)}`, `${projects.length} 个项目`)}
        {projects.length === 0 ? (
          <Text dimColor>这段时间还没有用量。</Text>
        ) : Svg ? (
          <Box flexDirection="column">
            {rankCharts(
              projects.slice(0, 10).map(p => ({
                name: p.name,
                cost: p.cost,
                tokens: p.tokens,
                tip: [
                  { label: '今天', value: p.todayCost > 0 ? `≈ ${fmtUsd(p.todayCost)}` : '—' },
                  { label: 'Tokens', value: fmtTokens(p.tokens) },
                  { label: '请求', value: `${p.requests} 次` },
                  { label: '会话', value: `${p.sessions} 个` },
                ],
              })),
              rankW,
              ACCENT,
            ).map((c, i) => (
              <Svg key={`rank-${i}`} source={c.src} width={rankW} height={c.h} alt={`${rangeName(rangeDays)}各项目的 API 等值费用排行`} isInteractive />
            ))}
          </Box>
        ) : (
          <Box flexDirection="column">
            {projects.slice(0, 10).map(p => (
              <Box key={`p-${p.name}`} flexDirection="row" justifyContent="space-between">
                <Text mono>{p.name}</Text>
                <Text tabular>{fmtTokens(p.tokens)} · <Text color={UI.good} bold>{fmtUsd(p.cost)}</Text></Text>
              </Box>
            ))}
          </Box>
        )}
        </Box>
        <Box flexDirection="column" gap={1} width={isTwo ? '48%' : undefined}>
        {section(`模型 · ${rangeName(rangeDays)}`)}
        {models.length === 0 ? (
          <Text dimColor>这段时间还没有用量。</Text>
        ) : Svg ? (
          <Box flexDirection="column">
            {rankCharts(
              models.map(m => ({
                name: shortModel(m.model),
                mark: m.isPriced ? undefined : '*',
                cost: m.cost,
                tokens: m.tokens,
                tip: [
                  { label: '今天', value: todayModel.get(m.model) ? `≈ ${fmtUsd(todayModel.get(m.model)!.cost)}` : '—' },
                  { label: 'Tokens', value: fmtTokens(m.tokens) },
                  { label: '请求', value: m.requests ? `${m.requests} 次` : '—' },
                  { label: '每次请求', value: m.requests ? `≈ ${fmtUsd(m.cost / m.requests)}` : '—' },
                ],
                note: m.isPriced ? undefined : '未知模型，按 Opus 5.5 标价估算',
              })),
              rankW,
              UI.model,
            ).map((c, i) => (
              <Svg key={`rank-${i}`} source={c.src} width={rankW} height={c.h} alt={`${rangeName(rangeDays)}各模型的 API 等值费用`} isInteractive />
            ))}
          </Box>
        ) : (
          <Box flexDirection="column">
            {models.map(m => (
              <Box key={`m-${m.model}`} flexDirection="row" justifyContent="space-between">
                <Text mono>{m.model}{m.isPriced ? '' : ' *'}</Text>
                <Text tabular>{fmtTokens(m.tokens)} · <Text color={UI.good} bold>{fmtUsd(m.cost)}</Text></Text>
              </Box>
            ))}
          </Box>
        )}
        {rg?.clients && rg.clients.length > 0 && section(`客户端 · ${rangeName(rangeDays)}`)}
        {!rg?.clients?.length ? null : Svg ? (
          <Box flexDirection="column">
            {rankCharts(
              rg.clients.map(c => ({
                name: c.name,
                cost: c.cost,
                tokens: c.tokens,
                tip: [
                  { label: 'Tokens', value: fmtTokens(c.tokens) },
                  { label: '请求', value: `${c.requests} 次` },
                  { label: '每次请求', value: c.requests ? `≈ ${fmtUsd(c.cost / c.requests)}` : '—' },
                ],
              })),
              rankW,
              UI.cache,
            ).map((c, i) => (
              <Svg key={`cli-${i}`} source={c.src} width={rankW} height={c.h} alt={`${rangeName(rangeDays)}各客户端的 API 等值费用`} isInteractive />
            ))}
          </Box>
        ) : (
          <Box flexDirection="column">
            {rg.clients.map(c => (
              <Box key={`c-${c.name}`} flexDirection="row" justifyContent="space-between">
                <Text>{c.name}</Text>
                <Text tabular>{c.requests} 次 · {fmtTokens(c.tokens)} · <Text color={UI.good} bold>{fmtUsd(c.cost)}</Text></Text>
              </Box>
            ))}
          </Box>
        )}
        </Box>
        </Box>
      </Box>
      )
    },
  }
  // The range switch stands above whichever of the trend and rankings comes first.
  const rangeBar = (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={isRich ? 2 : 1} gap={1} flexWrap="wrap">
      <Text weight="bold" color={T_FG}>范围</Text>
      {choices('range', RANGES.map(n => [n, rangeName(n)] as [number, string]), rangeDays, v => void changeSettings($, { range: v }))}
    </Box>
  )
  // A card in the conversation has no page buttons, so it draws every section.
  const page = isRow ? 'all' : prefs.page
  const pageKeys = PAGES.find(([k]) => k === page)?.[2] ?? SECTION_KEYS
  const visible = prefs.order.filter(k => shows(k) && pageKeys.includes(k))
  // What this page would show but for the settings, so a hidden section can be
  // brought back where it is missed.
  const away = page === 'settings' || isRow ? [] : prefs.order.filter(k => !shows(k) && pageKeys.includes(k))
  const firstRanged = visible.find(k => k === 'trend' || k === 'rank')
  const body = visible.map(k => {
    if (s === null && k !== 'limits' && k !== 'context') return null
    const drawn = blocks[k]?.(s as Stats)
    if (!drawn) return null
    return (
      <Box key={`sec-${k}`} flexDirection="column" gap={1}>
        {k === firstRanged ? rangeBar : null}
        {drawn}
      </Box>
    )
  })

  return (
    <Box flexDirection="column" gap={1} padding={isRich ? 2 : 1}>
      {isRow ? (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Text weight="bold" color={T_FG}>Claude 用量 <Text size="caption" dimColor>{s ? `· ${fmtClock(s.updatedAt)} 更新，实时` : '· 统计中…'}</Text></Text>
        <Button key="r-open" label="详情" onPress={() => openPane($, PANE)} />
      </Box>
      ) : (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Text size="caption" dimColor>{s ? `${fmtClock(s.updatedAt)} 更新` : '统计中…'}</Text>
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          <Button key="h-card" label="放进对话" onPress={() => void placeCard($).catch(() => {})} />
          {isFull ? (
            <Button key="h-unfull" label="退出全屏" onPress={() => void $.ui.close({ id: PANE_FULL }).then(() => notePanes($)).catch(() => {})} />
          ) : (
            <Button key="h-full" label="全屏" onPress={() => openPane($, PANE_FULL)} />
          )}
          <Button key="h-mini" label="小窗" onPress={() => openPane($, PANE_MINI)} />
          <Button key="h-refresh" label="刷新" onPress={() => void refresh($, true).catch(() => {})} />
        </Box>
      </Box>
      )}
      {!isRow && (
        tabBar('page', PAGES.map(([k, name]) => [k, name] as [Settings['page'], string]), prefs.page, v => void changeSettings($, { page: v }))
      )}
      {page === 'settings' && (
      <Box flexDirection="column" gap={1} paddingX={isRich ? 2 : 1} paddingY={isRich ? 1 : 0} borderStyle="round" borderColor={UI.border}>
        {tabBar('stab', SETTINGS_TABS, prefs.settingsTab, v => void changeSettings($, { settingsTab: v }))}
        {prefs.settingsTab === 'general' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-open', '启动时打开详情', '新会话开始时自动打开这个面板', choices('open', [[true, '开'], [false, '关']] as [boolean, string][], prefs.openOnStart, v => void changeSettings($, { openOnStart: v })))}
            {setRow('s-export', '导出', '复制 Markdown 报告 · 每日用量存成 CSV（也可用 /tokens report、/tokens csv）', (
              <Box key="export" flexDirection="row" gap={1} flexWrap="wrap">
                <Button key="h-report" label="复制报告" onPress={() => void copyReport($, e.surface).then(t => $.ui.toast(t)).catch(() => {})} />
                <Button key="h-csv" label="导出 CSV" onPress={() => void exportCsv($).then(t => $.ui.toast(t)).catch(() => {})} />
              </Box>
            ))}
            {setRow('s-extras', '其他显示位置', EXTRAS.map(([, name, hint]) => `${name}：${hint}`).join(' · '), toggles('extras', EXTRAS.map(([k, name]) => [k, name] as [string, string]), k => prefs.extras.includes(k), k => void changeSettings($, { extras: toggleIn(prefs.extras, k) }).then(() => pinStatus($, s, lv))))}
          </Box>
        )}
        {prefs.settingsTab === 'alerts' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-alerts', '额度提醒', '额度用到所选百分比时各提醒一次', toggles('alerts', ALERT_STEPS.map(n => [String(n), `${n}%`] as [string, string]), k => prefs.alerts.includes(Number(k)), k => void changeSettings($, { alerts: prefs.alerts.includes(Number(k)) ? prefs.alerts.filter(n => n !== Number(k)) : [...prefs.alerts, Number(k)] })))}
            {setRow('s-notify', '系统通知', '提醒时同时发系统通知', choices('notify', [[true, '开'], [false, '关']] as [boolean, string][], prefs.notify, v => void changeSettings($, { notify: v })))}
          </Box>
        )}
        {prefs.settingsTab === 'card' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-band', '卡片与状态条', '关闭后用 /tokens 打开面板', choices('band', [[true, '开'], [false, '关']] as [boolean, string][], prefs.showBand, v => void changeSettings($, { showBand: v })))}
            {setRow('s-card', '卡片样式', '完整，或只有一行指标', choices('cardst', CARD_STYLES, prefs.cardStyle, v => void changeSettings($, { cardStyle: v })))}
          </Box>
        )}
        {prefs.settingsTab === 'strip' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-strip', '状态条费用', '状态条显示哪段时间的费用', choices('strip', STRIP_PERIODS.map(n => [n, STRIP_LABEL[n]!] as [number, string]), prefs.stripPeriod, v => void changeSettings($, { stripPeriod: v })))}
            {setRow('s-items', '状态条项目', '收起时显示的指标（太窄会自动省略）', toggles('items', STRIP_ITEMS, k => prefs.stripItems.includes(k), k => void changeSettings($, { stripItems: toggleIn(prefs.stripItems, k) })))}
          </Box>
        )}
        {prefs.settingsTab === 'pane' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-fx', '文字特效', '大数字的渐变与光晕；动态：数字更新时扫过一道光', choices('fx', FX_STYLES, prefs.fx, v => void changeSettings($, { fx: v })))}
            {setRow('s-limit', '额度样式', '详情面板里额度的画法', choices('limitst', LIMIT_STYLES, prefs.limitStyle, v => void changeSettings($, { limitStyle: v })))}
            {setRow('s-heat', '热力图', '一格的跨度 · 颜色代表什么', (
              <Box key="heat-both" flexDirection="row" gap={2} flexWrap="wrap">
                {choices('grain', [['hour', '按小时'], ['day', '按天']] as ['hour' | 'day', string][], prefs.heatGrain, v => void changeSettings($, { heatGrain: v }))}
                {choices('heat', [['tokens', 'Tokens'], ['cost', '费用']] as ['tokens' | 'cost', string][], prefs.heatMetric, v => void changeSettings($, { heatMetric: v }))}
              </Box>
            ))}
          </Box>
        )}
        {prefs.settingsTab === 'order' && (
          <Box flexDirection="column" gap={1}>
            {setRow('s-layout', '面板布局', layoutOf(prefs) ? '套用一组区块与顺序，其余区块会在各页隐藏；之后仍可逐个调整' : '当前：自定义（点一个可重置）', choices('layout', LAYOUTS.map(([k, name]) => [k, name] as [string, string]), layoutOf(prefs), v => void changeSettings($, layoutPatch(v))))}
            <Text size="caption" dimColor>● 显示 · ○ 隐藏 · ↑↓ 调整顺序</Text>
            <Box flexDirection="column">
              {prefs.order.map(k => (
                <Box key={`ord-${k}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                  <Button key={`sections-${k}`} label={`${shows(k) ? '●' : '○'} ${SECTIONS.find(([key]) => key === k)?.[1] ?? k}`} onPress={() => void changeSettings($, { hidden: toggleIn(prefs.hidden, k) })} />
                  <Box flexDirection="row" gap={1}>
                    <Button key={`up-${k}`} label="↑" dimColor={k === prefs.order[0]} onPress={() => void changeSettings($, { order: moveKey(prefs.order, k, -1) })} />
                    <Button key={`down-${k}`} label="↓" dimColor={k === prefs.order[prefs.order.length - 1]} onPress={() => void changeSettings($, { order: moveKey(prefs.order, k, 1) })} />
                  </Box>
                </Box>
              ))}
            </Box>
          </Box>
        )}
      </Box>
      )}

      {body}
      {away.length > 0 && (
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          <Text size="caption" dimColor>已隐藏，点一下恢复</Text>
          {away.map(k => (
            <Button key={`back-${k}`} label={`＋ ${SECTIONS.find(([key]) => key === k)?.[1] ?? k}`} dimColor onPress={() => void changeSettings($, { hidden: prefs.hidden.filter(h => h !== k) })} />
          ))}
        </Box>
      )}
      {s === null ? (
        <Text dimColor>正在统计近 3 个月用量…（首次需要读取全部会话记录）</Text>
      ) : (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={1}>
            <Text size="caption" dimColor>
              费用按 Anthropic API 标价估算，不是订阅实际扣费
              {models.some(m => !m.isPriced) ? ' · * 未知模型按 Opus 5.5 计' : ''}
            </Text>
          </Box>
          {s.error && <Text color={UI.danger}>{s.error}</Text>}
          {s.skipped && <Text size="caption" dimColor>{s.skipped}</Text>}
        </Box>
      )}
    </Box>
  )
}
