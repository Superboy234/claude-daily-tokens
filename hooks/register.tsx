import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Call, CostParts, DayRow, LastCall, LimitRow, Live, ModelRow, Stats, TokenCounts, WindowSpend } from '../types'

// Claude usage at a glance: the account's 5-hour and weekly limits (as Claude
// Code reports them), the context window, and token usage across every local
// session (subagents included) priced at Anthropic's API list prices.

const PANE = 'daily-tokens'
const TITLE = 'Claude 用量'
const CHUNK = 4 * 1024 * 1024 - 1
const BUCKET = 10 * 60 * 1000 // 10-minute buckets
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const SPAN: Record<string, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY }
const LIMIT_NAME: Record<string, string> = { five_hour: '5 小时额度', seven_day: '每周额度', spend_limit: '消费额度' }

const stats = atom({ plugin: 'daily-tokens', key: 'stats' } as const, null, { shape: 'stats-2' })
const live = atom({ plugin: 'daily-tokens', key: 'live' } as const, null, { shape: 'live-1' })
const call = atom({ plugin: 'daily-tokens', key: 'call' } as const, null, { shape: 'call-1' })
const collapsed = atom({ plugin: 'daily-tokens', key: 'collapsed' } as const, false)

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

// ---------------------------------------------------------------- scanning

type Bucket = {
  t: TokenCounts
  c: CostParts
  requests: number
  models: Map<string, ModelRow>
  files: Set<string>
}

const zeroT = (): TokenCounts => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })

let state = {
  offsets: new Map<string, number>(),
  seen: new Set<string>(),
  buckets: new Map<number, Bucket>(),
  sessionTokens: 0,
  sessionCost: 0,
  sessionT: zeroT(),
  sessionCalls: 0,
  lastCall: null as LastCall | null,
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

function addEntry(e: any, file: string, isThisSession: boolean, horizon: number) {
  const msg = e?.message
  const u = msg?.usage
  if (e?.type !== 'assistant' || !u || typeof e.timestamp !== 'string') return
  const model = String(msg.model ?? 'unknown').replace(/\[.*\]$/, '')
  if (model === '<synthetic>') return
  const at = Date.parse(e.timestamp)
  if (!Number.isFinite(at) || at < horizon) return
  const key = msg.id ? `${msg.id}:${e.requestId ?? ''}` : null
  if (key) {
    if (state.seen.has(key)) return
    state.seen.add(key)
  }

  const input = u.input_tokens || 0
  const write = u.cache_creation_input_tokens || 0
  const write1h = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens || 0)
  const write5m = write - write1h
  const readT = u.cache_read_input_tokens || 0
  const output = u.output_tokens || 0
  const { p, isPriced } = priceOf(model)
  const fast = u.speed === 'fast' ? 2 : 1
  const pi = (p[0] * fast) / 1e6, po = (p[1] * fast) / 1e6, pr = (p[2] * fast) / 1e6
  const c = {
    input: input * pi,
    cacheWrite: write5m * pi * 1.25 + write1h * pi * 2,
    cacheRead: readT * pr,
    output: output * po,
  }
  const tokens = input + write + readT + output
  const cost = c.input + c.cacheWrite + c.cacheRead + c.output

  const k = Math.floor(at / BUCKET) * BUCKET
  let b = state.buckets.get(k)
  if (!b) {
    b = { t: zeroT(), c: zeroT(), requests: 0, models: new Map(), files: new Set() }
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
  const m = b.models.get(model) ?? { model, tokens: 0, cost: 0, isPriced }
  m.tokens += tokens
  m.cost += cost
  b.models.set(model, m)
  if (isThisSession) {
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
}

async function scanFile($: EngineInterface, file: string, size: number, isThisSession: boolean, horizon: number) {
  let offset = state.offsets.get(file) ?? 0
  if (size < offset) offset = 0
  const decoder = new TextDecoder()
  while (offset < size) {
    const length = Math.min(CHUNK, size - offset)
    const { base64 } = await $.fs.read(file, { as: 'bytes', offset, length })
    const bytes = (Uint8Array as any).fromBase64(base64) as Uint8Array
    const lastNl = bytes.lastIndexOf(0x0a)
    if (lastNl < 0) break
    offset += lastNl + 1
    for (const raw of decoder.decode(bytes.subarray(0, lastNl + 1)).split('\n')) {
      if (!raw.includes('"usage"')) continue
      let e: any
      try { e = JSON.parse(raw) } catch { continue }
      addEntry(e, file, isThisSession, horizon)
    }
  }
  state.offsets.set(file, offset)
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

function snapshot(lv: Live | null, error: string | null): Stats {
  const now = Date.now()
  const today0 = midnight(now)
  const tokens = zeroT()
  const cost = zeroT()
  const hours = Array.from({ length: 24 }, () => ({ tokens: 0, cost: 0 }))
  const models = new Map<string, ModelRow>()
  const files = new Set<string>()
  let requests = 0
  const days: DayRow[] = []
  const day0 = midnight(now - 6 * DAY)
  for (let i = 0; i < 7; i++) {
    const start = midnight(day0 + i * DAY + 2 * HOUR)
    days.push({ date: localDate(new Date(start)), tokens: 0, cost: 0 })
  }

  for (const [k, b] of state.buckets) {
    const bt = b.t.input + b.t.cacheWrite + b.t.cacheRead + b.t.output
    const bc = b.c.input + b.c.cacheWrite + b.c.cacheRead + b.c.output
    const day = days.find(d => d.date === localDate(new Date(k)))
    if (day) {
      day.tokens += bt
      day.cost += bc
    }
    if (k < today0) continue
    for (const kind of KINDS) {
      tokens[kind] += b.t[kind]
      cost[kind] += b.c[kind]
    }
    requests += b.requests
    const h = hours[new Date(k).getHours()]!
    h.tokens += bt
    h.cost += bc
    for (const f of b.files) files.add(f)
    for (const m of b.models.values()) {
      const r = models.get(m.model) ?? { model: m.model, tokens: 0, cost: 0, isPriced: m.isPriced }
      r.tokens += m.tokens
      r.cost += m.cost
      models.set(m.model, r)
    }
  }

  const l5 = lv?.limits.find(l => l.kind === 'five_hour')
  const l7 = lv?.limits.find(l => l.kind === 'seven_day')
  return {
    date: localDate(new Date(now)),
    updatedAt: now,
    tokens,
    cost,
    hours,
    days,
    models: [...models.values()].sort((x, y) => y.cost - x.cost),
    sessionTokens: state.sessionTokens,
    sessionCost: state.sessionCost,
    sessionCalls: state.sessionCalls,
    sessionHit: hitOf(state.sessionT),
    lastCall: state.lastCall,
    sessions: files.size,
    requests,
    spend5h: spendSince(windowStart(l5, 'five_hour', now)),
    spend7d: spendSince(windowStart(l7, 'seven_day', now)),
    error,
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

async function refreshLive($: EngineInterface): Promise<Live | null> {
  try {
    const u = await $.session.usage()
    const lv: Live = {
      updatedAt: Date.now(),
      limits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt ?? null })),
      contextTokens: u.context.tokens ?? null,
      contextWindow: u.context.window,
      contextPercent: u.context.percent ?? null,
    }
    const prev = await read($, live)
    // The engine has limits only after an API response in this session, so a
    // new session starts with none: fall back to the last reading any session
    // saved in the shared store (mergeLimits zeroes windows that reset since).
    let prevLimits = prev?.limits ?? []
    if (prevLimits.length === 0) prevLimits = await loadLimits($)
    lv.limits = mergeLimits(lv.limits, prevLimits, lv.updatedAt)
    if (u.rateLimits.length > 0) await saveLimits($, lv.limits)
    await update($, live, () => lv)
    return lv
  } catch {
    return await read($, live)
  }
}

async function refresh($: EngineInterface): Promise<void> {
  if (busy) return
  busy = true
  const lv = await refreshLive($)
  try {
    const now = Date.now()
    const horizon = midnight(now - 7 * DAY)
    for (const k of [...state.buckets.keys()]) if (k < horizon) state.buckets.delete(k)

    const { transcriptPath } = await $.session.info()
    const root = transcriptPath ? claudeDir(transcriptPath) : null
    if (!root) {
      await update($, stats, () => snapshot(lv, '找不到本地会话记录目录'))
      return
    }
    const mine = transcriptPath.replace(/\\/g, '/').replace(/\.jsonl$/, '')

    const projects = await $.fs.list(`${root}/projects`)
    for (const project of projects) {
      if (project.kind !== 'dir') continue
      const dir = `${root}/projects/${project.name}`
      for (const f of await listJsonl($, dir, horizon)) {
        const base = f.path.replace(/\.jsonl$/, '')
        const isMine = base === mine
        await scanFile($, f.path, f.size, isMine, horizon)
        for (const s of await listJsonl($, `${base}/subagents`, horizon)) {
          await scanFile($, s.path, s.size, isMine, horizon)
        }
      }
    }
    await update($, stats, () => snapshot(lv, null))
  } catch (err) {
    await update($, stats, () => snapshot(lv, String(err)))
  } finally {
    busy = false
  }
}

// ---------------------------------------------------------------- formatting

const COLORS = { input: '#3B82F6', cacheWrite: '#F59E0B', cacheRead: '#10B981', output: '#A855F7' }
const LABELS = { input: '输入', cacheWrite: '缓存写入', cacheRead: '缓存读取', output: '输出' }
const KINDS = ['input', 'cacheWrite', 'cacheRead', 'output'] as const
const ACCENT = '#D97757'
const CARD_H = 196
const COL_PX = 13 // desktop px per reported column, measured
const CARD_MIN_W = 480 // below this the card is laid out at 480 and scaled down
const CARD_BASE_W = 640 // above this the card also grows: laid out narrower, drawn larger
const CARD_MAX_ZOOM = 1.5
const MUTED = '#8b8b8b'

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

const levelColor = (pct: number) => (pct >= 90 ? '#EF4444' : pct >= 70 ? '#F59E0B' : '#10B981')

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
function ringSvg(pct: number, projected: number | null, label: string): string {
  const R = 46, C = 2 * Math.PI * R
  const col = levelColor(pct)
  const used = Math.min(100, Math.max(0, pct)) / 100
  const proj = projected === null ? 0 : Math.min(100, Math.max(pct, projected)) / 100
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120" font-family="system-ui,sans-serif">`
  s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${MUTED}" stroke-opacity="0.18" stroke-width="11"/>`
  if (proj > used) {
    s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${levelColor(projected ?? 0)}" stroke-opacity="0.28" stroke-width="11" stroke-dasharray="${(proj * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"><title>按平均速度，重置时约 ${Math.round(projected ?? 0)}%</title></circle>`
  }
  s += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${col}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${Math.max(0.01, used * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"><title>${label} 已用 ${pct}%</title></circle>`
  s += `<text x="60" y="64" text-anchor="middle" font-size="24" font-weight="700" fill="${col}">${Math.round(pct)}%</text>`
  s += `<text x="60" y="82" text-anchor="middle" font-size="10" fill="${MUTED}">已用</text>`
  return s + '</svg>'
}

// Two stacked bars: share of tokens and share of cost by kind.
function mixSvg(s: Stats): string {
  const W = 560, barH = 18, x0 = 64
  const rows: [string, TokenCounts | CostParts, (v: number) => string][] = [
    ['Tokens', s.tokens, fmtTokens],
    ['费用', s.cost, fmtUsd],
  ]
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} 72" width="100%" font-family="system-ui,sans-serif" font-size="11">`
  rows.forEach(([label, v, f], i) => {
    const y = 8 + i * 34
    const total = totalOf(v) || 1
    out += `<text x="0" y="${y + 13}" fill="${MUTED}">${label}</text>`
    let x = x0
    const w = W - x0
    for (const k of KINDS) {
      const bw = (v[k] / total) * w
      if (bw <= 0) continue
      const pct = Math.round((v[k] / total) * 100)
      out += `<rect x="${x.toFixed(1)}" y="${y}" width="${Math.max(bw - 1.5, 0.5).toFixed(1)}" height="${barH}" rx="3" fill="${COLORS[k]}"><title>${LABELS[k]} ${f(v[k])} (${pct}%)</title></rect>`
      if (bw > 54) out += `<text x="${(x + 6).toFixed(1)}" y="${y + 13}" fill="#fff" font-weight="600">${pct}%</text>`
      x += bw
    }
  })
  return out + '</svg>'
}

// Bars with labels under them; the highlighted index drawn in the accent.
function barsSvg(values: { v: number; label: string; tip: string }[], hi: number, peakLabel: string): string {
  const W = 560, H = 150, top = 16, bottom = 22
  const max = Math.max(...values.map(x => x.v), 1e-9)
  const slot = W / values.length
  const plotH = H - top - bottom
  const pad = Math.min(8, slot * 0.18)
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" font-family="system-ui,sans-serif" font-size="10">`
  out += `<line x1="0" y1="${H - bottom}" x2="${W}" y2="${H - bottom}" stroke="${MUTED}" stroke-opacity="0.35"/>`
  out += `<text x="${W}" y="10" text-anchor="end" fill="${MUTED}">${peakLabel}</text>`
  const every = values.length > 12 ? 3 : 1
  values.forEach((x, i) => {
    const bh = (x.v / max) * plotH
    const bx = i * slot + pad / 2
    const bw = slot - pad
    const isHi = i === hi
    if (x.v > 0) {
      out += `<rect x="${bx.toFixed(1)}" y="${(H - bottom - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(bh, 1.5).toFixed(1)}" rx="2" fill="${isHi ? ACCENT : '#6B8AFD'}" fill-opacity="${isHi ? 1 : 0.85}"><title>${x.tip}</title></rect>`
    } else {
      out += `<rect x="${bx.toFixed(1)}" y="${H - bottom - 1.5}" width="${bw.toFixed(1)}" height="1.5" rx="1" fill="${MUTED}" fill-opacity="0.25"/>`
    }
    if (i % every === 0 || isHi) {
      out += `<text x="${(bx + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="${isHi ? ACCENT : MUTED}"${isHi ? ' font-weight="700"' : ''}>${x.label}</text>`
    }
  })
  return out + '</svg>'
}


// The dense "latest call" card, drawn as one picture so it lays out exactly.
type CardData = { s: Stats | null; lv: Live | null; c: Call | null; now: number; width: number; zoom?: number }

// Laid out for the width it is given (not scaled from a fixed design), so the
// tiles, bars and limit row use the whole slot at any window size.
function cardSvg({ s, lv, c, now, width, zoom = 1 }: CardData): string {
  const W = Math.max(CARD_MIN_W, Math.round(width)), H = CARD_H
  const compact = W < 640
  const F = "system-ui,-apple-system,'Segoe UI','Microsoft YaHei','PingFang SC',sans-serif"
  const fg = '#ECECEC', dim = '#9A9A9A', faint = '#6E6E6E', line = '#343434', tileBg = '#262626', cardBg = '#1C1C1C'
  const blue = '#4F8EF7', light = '#A9C8FF', green = '#34D399'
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

  let g = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${Math.round(W * zoom)}" height="${Math.round(H * zoom)}" font-family="${F}" font-size="12" fill="${fg}">`
  g += `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${cardBg}" stroke="${line}"/>`

  // header
  g += t(16, 23, '本轮最新调用', `font-size="14" font-weight="700"`)
  let cx = W - 16
  const chip = (label: string, fill: string, color: string) => {
    const w = [...label].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 11.5 : 6.8), 0) + 18
    if (cx - w < 112) return '' // no room beside the title
    cx -= w
    const out = `<rect x="${cx}" y="8" width="${w}" height="20" rx="6" fill="${fill}"/>` + t(cx + w / 2, 22, label, `text-anchor="middle" font-size="11.5" fill="${color}" font-weight="600"`)
    cx -= 6
    return out
  }
  if (s) g += chip(`第 ${s.sessionCalls} 次`, '#2E2E2E', dim)
  if (c && now - c.at < 15000) g += chip('新步执行中…', '#1E3A5F', light)
  for (const l of lv?.limits ?? []) {
    const o = outlook(l, now)
    if (o.fullAt !== null) g += chip(`⚠ ${l.kind === 'five_hour' ? '5h' : '7d'} 约 ${fmtClock(o.fullAt)} 用满`, '#4A1D1D', '#FCA5A5')
  }

  // tiles
  const tiles: [string, string, string, string, string][] = [
    ['生成速度', c?.tokensPerSecond != null ? c.tokensPerSecond.toFixed(1) : '—', 't/s', fg,
      c ? `端到端 ${(c.durationMs / 1000).toFixed(1)}s · 输出 ${fmtTokens(c.outputTokens)}` : last ? `上次输出 ${fmtTokens(last.outputTokens)} · 待计时` : '等待下一次调用'],
    ['上下文窗口', ctxPct !== null ? `${Math.round(ctxPct)}%` : '—', '', blue,
      left !== null ? `余 ${fmtTokens(left)} / ${fmtTokens(win)}` : win ? `窗口 ${fmtTokens(win)}` : ''],
    ['累计缓存命中', s?.sessionHit != null ? `${s.sessionHit.toFixed(1)}%` : '—', '', green,
      stepHit !== null ? `本步 ${stepHit.toFixed(1)}%` : ''],
  ]
  const tw = (W - 32 - 16) / 3
  tiles.forEach(([label, value, unit, color, sub], i) => {
    const x = 16 + i * (tw + 8)
    g += `<rect x="${x}" y="34" width="${tw}" height="62" rx="9" fill="${tileBg}" stroke="${line}"/>`
    g += t(x + 12, 50, label, `font-size="11" fill="${dim}"`)
    g += `<text x="${x + 12}" y="75" font-size="${compact ? 20 : 22}" font-weight="700" fill="${color}">${esc(value)}${unit ? `<tspan font-size="13" font-weight="500" fill="${dim}" dx="4">${unit}</tspan>` : ''}</text>`
    g += t(x + 12, 90, sub, `font-size="${compact ? 10.5 : 11.5}" fill="${dim}"`)
  })

  // context bar
  g += t(16, 117, '当前上下文', `font-size="13" font-weight="700"`)
  g += `<text x="${W - 16}" y="117" text-anchor="end" font-size="13"><tspan font-weight="700">${ctxT !== null ? ctxT.toLocaleString() : '—'}</tspan><tspan fill="${dim}"> / ${win ? fmtTokens(win) : '—'}</tspan></text>`
  const bx = 16, bw = W - 32, by = 124
  g += `<rect x="${bx}" y="${by}" width="${bw}" height="7" rx="3.5" fill="#333"/>`
  if (ctxT !== null && win > 0) {
    const total = Math.min(1, ctxT / win)
    const cachedShare = cacheT !== null && newT !== null && cacheT + newT > 0 ? cacheT / (cacheT + newT) : 1
    const wCached = bw * total * cachedShare
    const wNew = bw * total - wCached
    g += `<rect x="${bx}" y="${by}" width="${Math.max(wCached, 0).toFixed(1)}" height="7" rx="3.5" fill="${blue}"/>`
    if (wNew > 0.5) g += `<rect x="${(bx + wCached).toFixed(1)}" y="${by}" width="${wNew.toFixed(1)}" height="7" fill="${light}"/>`
  }
  g += `<circle cx="21" cy="141" r="4" fill="${light}"/>` + t(30, 145, `新增 ${newT !== null ? newT.toLocaleString() : '—'}`, `font-size="11.5" fill="${dim}"`)
  g += `<circle cx="141" cy="141" r="4" fill="${blue}"/>` + t(150, 145, `缓存 ${cacheT !== null ? cacheT.toLocaleString() : '—'}${stepHit !== null ? ` (${stepHit.toFixed(1)}%)` : ''}`, `font-size="11.5" fill="${dim}"`)
  g += `<circle cx="${W - 82}" cy="141" r="3.5" fill="none" stroke="${dim}"/>` + t(W - 16, 145, `余 ${left !== null ? fmtTokens(left) : '—'}`, `text-anchor="end" font-size="11.5" fill="${dim}"`)

  // stats line
  g += `<line x1="16" y1="156" x2="${W - 16}" y2="156" stroke="${line}"/>`

  // model + limits row
  const ry = 166
  g += `<rect x="16" y="${ry - 2}" width="40" height="22" rx="6" fill="#E8E8E8"/>` + t(36, ry + 13, '当前', `text-anchor="middle" font-size="11.5" font-weight="700" fill="#111"`)
  const shortModel = model.replace(/^claude-/, '')
  g += t(64, ry + 14, shortModel || '—', `font-size="13" font-weight="700"`)
  const limits = (lv?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
  // Limits share the space right of the model name equally.
  const lStart = compact ? 148 : Math.max(200, Math.min(320, W * 0.28))
  const slot = limits.length > 0 ? (W - 16 - lStart) / limits.length : 0
  let lx = lStart
  for (const l of limits) {
    const o = outlook(l, now)
    const col = levelColor(l.percentUsed)
    g += `<rect x="${lx}" y="${ry - 2}" width="28" height="22" rx="6" fill="#2E2E2E"/>` + t(lx + 14, ry + 13, l.kind === 'five_hour' ? '5h' : '7d', `text-anchor="middle" font-size="11.5" font-weight="700"`)
    const barX = lx + 36, barW = Math.max(28, Math.min(260, slot - 36 - 108))
    g += `<rect x="${barX}" y="${ry + 7}" width="${barW}" height="3" rx="1.5" fill="#3A3A3A"/>`
    g += `<rect x="${barX}" y="${ry + 7}" width="${(barW * Math.min(100, l.percentUsed) / 100).toFixed(1)}" height="3" rx="1.5" fill="${col}"/>`
    g += t(barX + barW + 10, ry + 14, `${Math.round(l.percentUsed)}%`, `font-size="14" font-weight="700" fill="${col}"`)
    g += t(barX + barW + (compact ? 46 : 52), ry + 14, fmtReset(o.left, l.kind), `font-size="12.5" font-style="italic" fill="${dim}"`)
    lx += slot
  }
  if (limits.length === 0) g += t(lx, ry + 14, '额度：等待下一次回复（仅订阅账户）', `font-size="11.5" fill="${dim}"`)
  return g + '</svg>'
}

const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')


// One row per model: name, share bar, tokens, cost.
function modelsSvg(s: Stats): string {
  const W = 560, rowH = 26
  const H = s.models.length * rowH + 4
  const total = Math.max(1e-9, totalOf(s.cost))
  let g = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" font-family="system-ui,sans-serif" font-size="12">`
  s.models.forEach((m, i) => {
    const y = i * rowH + 17
    const share = m.cost / total
    g += `<text x="0" y="${y}" fill="${MUTED}" font-family="ui-monospace,Consolas,monospace">${esc(m.model.replace(/^claude-/, ''))}${m.isPriced ? '' : ' *'}</text>`
    g += `<rect x="190" y="${y - 7}" width="200" height="6" rx="3" fill="${MUTED}" fill-opacity="0.2"/>`
    g += `<rect x="190" y="${y - 7}" width="${Math.max(2, 200 * share).toFixed(1)}" height="6" rx="3" fill="${ACCENT}"><title>${Math.round(share * 100)}%</title></rect>`
    g += `<text x="470" y="${y}" text-anchor="end" fill="${MUTED}">${fmtTokens(m.tokens)}</text>`
    g += `<text x="${W}" y="${y}" text-anchor="end" fill="#10B981" font-weight="700">${fmtUsd(m.cost)}</text>`
  })
  return g + '</svg>'
}


// ---------------------------------------------------------------- hooks

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'tokens', description: '打开 Claude 用量面板（额度、上下文、今日与近 7 天）' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    $.clock.every(30_000, () => void refresh($))
    return result
  })

  on('command.run', { command: 'tokens' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    return { text: '已打开 Claude 用量面板。' }
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    void refreshLive($)
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) turnStartedAt = Date.now()
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const t0 = Date.now()
    const r = yield* next(e)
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
      }
      await update($, call, prev => ({ ...c, turnMs: prev?.turnMs ?? null }))
      void refreshLive($)
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      turns += 1
      const ms = e.durationMs || (turnStartedAt ? Date.now() - turnStartedAt : 0)
      await update($, call, prev => (prev ? { ...prev, turnMs: ms, turns } : prev))
    }
    void refresh($)
    return result
  })


  // ---- above the prompt: the card, then a one-line strip with the buttons
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, stats)
    const lv = await read($, live)
    const c = await read($, call)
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
    if (lv?.contextPercent != null) parts.push({ key: 'ctx', label: 'Ctx', value: `${Math.round(lv.contextPercent)}%`, color: lv.contextPercent >= 80 ? levelColor(lv.contextPercent) : '#4F8EF7' })
    if (hit !== null) parts.push({ key: 'hit', label: 'Cache', value: `${hit.toFixed(1)}%`, color: '#22D3EE' })
    for (const l of limits) {
      const o = outlook(l, now)
      parts.push({
        key: l.kind,
        label: l.kind === 'five_hour' ? '5h' : '7d',
        value: `${Math.round(l.percentUsed)}%`,
        color: levelColor(l.percentUsed),
        note: fmtReset(o.left, l.kind),
        // Projected to run out before the reset: tint the countdown instead of
        // adding text, so the strip stays short (the card shows the time).
        hot: o.fullAt !== null,
      })
    }
    if (s) parts.push({ key: 'today', label: '今日', value: `≈${fmtUsd(totalOf(s.cost))}`, color: '#F5B759' })
    if (s?.error) parts.push({ key: 'err', value: s.error, color: '#EF4444' })

    // The band reports its width in columns; on desktop a column is ~13px.
    const cols = typeof e.props.bodyColumns === 'number' ? e.props.bodyColumns : 80
    const cardW = Math.max(240, cols * COL_PX - 8)
    // Wider than the base design: lay out at width/zoom and draw it zoom times
    // larger, so a wide window gets bigger type as well as longer bars.
    const zoom = cardW > CARD_BASE_W ? Math.min(CARD_MAX_ZOOM, cardW / CARD_BASE_W) : 1
    const shown = isCollapsed
      ? parts
      : [
          ...(s ? [{ key: 'session', label: '本会话', value: `≈${fmtUsd(s.sessionCost)}`, color: '#C4A5FF' } as Part] : []),
          ...parts.filter(p => p.key === 'today' || p.key === 'err'),
        ]
    const strip = (
      <Box key="strip" flexDirection="row" alignItems="center" gap={1}>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text mono tabular wrap="truncate-end">
            <Text color={c?.tokensPerSecond != null ? '#34D399' : MUTED}>● </Text>
            {shown.map((p, i) => (
              <Text key={p.key}>
                {i > 0 ? <Text dimColor> · </Text> : null}
                {p.label ? <Text dimColor>{p.label} </Text> : null}
                <Text color={p.color} bold>{p.value}</Text>
                {p.note ? (p.hot ? <Text color="#EF4444" italic> {p.note}</Text> : <Text dimColor italic> {p.note}</Text>) : null}
              </Text>
            ))}
          </Text>
        </Box>
        <Box flexDirection="row" gap={1} flexShrink={0}>
          <Button key="toggle" label={isCollapsed ? '展开 ⌃' : '收起 ⌄'} onPress={() => update($, collapsed, v => !v)} />
          <Button key="open" label="详情" onPress={() => $.ui.open({ id: PANE, title: TITLE })} />
        </Box>
      </Box>
    )

    if (isCollapsed) return strip

    return (
      <Box flexDirection="column" gap={1}>
        {strip}
        {Svg ? (
          <Svg key="card" width={cardW} source={cardSvg({ s, lv, c, now, width: cardW / zoom, zoom })} alt="本轮最新调用：速度、上下文、缓存命中与额度" />
        ) : (
          <Box key="card" flexDirection="column">
            <Text bold>本轮最新调用 {s ? <Text dimColor>· 第 {s.sessionCalls} 次</Text> : null}</Text>
            <Text tabular>
              {c?.tokensPerSecond != null ? `${c.tokensPerSecond.toFixed(1)} t/s` : '— t/s'}
              {'  '}上下文 {lv?.contextPercent != null ? `${Math.round(lv.contextPercent)}%` : '—'}
              {'  '}缓存命中 {hit !== null ? `${hit.toFixed(1)}%` : '—'}
            </Text>
            {limits.map(l => (
              <Text key={`t-${l.kind}`} color={levelColor(l.percentUsed)} tabular>
                {l.kind === 'five_hour' ? '5h' : '7d'} {miniBar(l.percentUsed, 12)} {Math.round(l.percentUsed)}% {fmtReset(outlook(l, now).left, l.kind)}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )
  })

  // ---- the dashboard pane
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = await read($, stats)
    const lv = await read($, live)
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
      return (
        <Box
          key={`card-${l.kind}`}
          flexDirection="row"
          gap={2}
          flexGrow={1}
          minWidth={34}
          padding={1}
          borderStyle="round"
          borderColor={col}
          alignItems="center"
        >
          {Svg ? (
            <Svg source={ringSvg(l.percentUsed, o.projected, name)} alt={`${name} 已用 ${l.percentUsed}%`} width={96} height={96} isInteractive />
          ) : (
            <Text color={col} bold>{miniBar(l.percentUsed, 12)} {Math.round(l.percentUsed)}%</Text>
          )}
          <Box flexDirection="column" flexGrow={1}>
            <Text weight="semibold">{name}</Text>
            <Text size="heading" weight="bold" color={col} tabular>剩余 {Math.max(0, Math.round(100 - l.percentUsed))}%</Text>
            {o.resetAt !== null && (
              <Text size="footnote" tabular>
                ↻ {fmtLeft(o.left ?? 0)}后重置 <Text dimColor>（{fmtWhen(o.resetAt)}）</Text>
              </Text>
            )}
            {o.fullAt !== null ? (
              <Text size="footnote" color="#EF4444" weight="semibold">⚠ 按平均速度，约 {fmtWhen(o.fullAt)} 用满</Text>
            ) : o.projected !== null ? (
              <Text size="footnote" dimColor>按平均速度，重置时约 {Math.round(o.projected)}%</Text>
            ) : null}
            {spend && (
              <Text size="footnote" dimColor tabular>
                本窗口 {fmtTokens(spend.tokens)} · ≈ {fmtUsd(spend.cost)}
                {perPct !== null ? ` · 1% ≈ ${fmtUsd(perPct)} · 满额 ≈ ${fmtUsd(perPct * 100)}` : ''}
              </Text>
            )}
          </Box>
        </Box>
      )
    }

    const section = (title: string, extra?: string) => (
      <Box flexDirection="row" justifyContent="space-between" marginTop={1}>
        <Text weight="semibold">{title}</Text>
        {extra ? <Text size="caption" dimColor>{extra}</Text> : null}
      </Box>
    )

    const tile = (k: (typeof KINDS)[number], st: Stats) => (
      <Box
        key={`tile-${k}`}
        flexDirection="column"
        flexGrow={1}
        minWidth={16}
        paddingX={1}
        paddingY={isRich ? 1 : 0}
        borderStyle="round"
        borderColor={COLORS[k]}
      >
        <Text size="caption" color={COLORS[k]} weight="semibold">● {LABELS[k]}</Text>
        <Text size="heading" weight="bold" tabular>{fmtTokens(st.tokens[k])}</Text>
        <Text size="caption" dimColor tabular>{fmtUsd(st.cost[k])}</Text>
      </Box>
    )

    const ctxPct = lv?.contextPercent ?? null

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        {limits.length > 0 && section('订阅额度', lv ? `${fmtClock(lv.updatedAt)} 读取` : undefined)}
        {limits.length > 0 && (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {limits.map(limitCard)}
          </Box>
        )}

        {s === null ? (
          <Text dimColor>正在统计近 7 天用量…（首次需要读取全部会话记录）</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {/* ---- today headline */}
            {section('今日', s.date)}
            <Box flexDirection="row" gap={3} flexWrap="wrap" alignItems="flex-end">
              <Box flexDirection="column">
                <Text size="caption" dimColor>总用量</Text>
                <Text size="title" weight="bold" tabular>{fmtTokens(totalOf(s.tokens))}</Text>
              </Box>
              <Box flexDirection="column">
                <Text size="caption" dimColor>API 等值估算</Text>
                <Text size="title" weight="bold" color="#10B981" tabular>≈ {fmtUsd(totalOf(s.cost))}</Text>
              </Box>
              <Box flexDirection="column">
                <Text size="caption" dimColor>本会话</Text>
                <Text size="heading" weight="semibold" tabular>{fmtUsd(s.sessionCost)} · {fmtTokens(s.sessionTokens)}</Text>
              </Box>
            </Box>
            <Text size="footnote" dimColor>
              {s.requests} 次请求 · {s.sessions} 个会话记录（含子代理） · 缓存命中率{' '}
              {Math.round((s.tokens.cacheRead / Math.max(1, s.tokens.input + s.tokens.cacheWrite + s.tokens.cacheRead)) * 100)}%
            </Text>
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              {KINDS.map(k => tile(k, s))}
            </Box>

            {section('构成')}
            {Svg ? (
              <Svg source={mixSvg(s)} alt="今日 tokens 与费用按类型的构成" isInteractive />
            ) : (
              <Box flexDirection="column">
                {KINDS.map(k => (
                  <Text key={`mix-${k}`} tabular>
                    <Text color={COLORS[k]}>■</Text> {LABELS[k]} {Math.round((s.tokens[k] / Math.max(1, totalOf(s.tokens))) * 100)}% tokens ·{' '}
                    {Math.round((s.cost[k] / Math.max(1e-9, totalOf(s.cost))) * 100)}% 费用
                  </Text>
                ))}
              </Box>
            )}

            {section('今日每小时费用')}
            {Svg ? (
              <Svg
                source={barsSvg(
                  s.hours.map((h, i) => ({ v: h.cost, label: String(i), tip: `${String(i).padStart(2, '0')}:00  ${fmtUsd(h.cost)} · ${fmtTokens(h.tokens)} tokens` })),
                  new Date(now).getHours(),
                  `峰值 ${fmtUsd(Math.max(...s.hours.map(h => h.cost)))}/小时`,
                )}
                alt="今日每小时 API 等值费用柱状图"
                isInteractive
              />
            ) : (
              <Text mono>{s.hours.map(h => ' ▁▂▃▄▅▆▇█'[Math.min(8, Math.ceil((h.cost / Math.max(1e-9, ...s.hours.map(x => x.cost))) * 8))]).join('')}</Text>
            )}

            {section('近 7 天', `合计 ≈ ${fmtUsd(s.days.reduce((a, d) => a + d.cost, 0))} · ${fmtTokens(s.days.reduce((a, d) => a + d.tokens, 0))}`)}
            {Svg ? (
              <Svg
                source={barsSvg(
                  s.days.map(d => ({
                    v: d.cost,
                    label: `${d.date.slice(5)} 周${'日一二三四五六'[new Date(`${d.date}T12:00:00`).getDay()]}`,
                    tip: `${d.date}  ${fmtUsd(d.cost)} · ${fmtTokens(d.tokens)} tokens`,
                  })),
                  6,
                  `日均 ≈ ${fmtUsd(s.days.reduce((a, d) => a + d.cost, 0) / 7)}`,
                )}
                alt="近 7 天每日 API 等值费用柱状图"
                isInteractive
              />
            ) : (
              <Box flexDirection="column">
                {s.days.map(d => (
                  <Text key={`d-${d.date}`} tabular>{d.date.slice(5)}  {fmtUsd(d.cost).padStart(8)}  {fmtTokens(d.tokens)}</Text>
                ))}
              </Box>
            )}

            {section('今日按模型')}
            {s.models.length === 0 ? (
              <Text dimColor>今天还没有用量。</Text>
            ) : Svg ? (
              <Svg source={modelsSvg(s)} alt="今日各模型的 tokens 与 API 等值费用" isInteractive />
            ) : (
              <Box flexDirection="column">
                {s.models.map(m => (
                  <Box key={`m-${m.model}`} flexDirection="row" justifyContent="space-between">
                    <Text mono>{m.model}{m.isPriced ? '' : ' *'}</Text>
                    <Text tabular>
                      {fmtTokens(m.tokens)} · <Text color="#10B981" bold>{fmtUsd(m.cost)}</Text>
                    </Text>
                  </Box>
                ))}
              </Box>
            )}

            <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={1}>
              <Text size="caption" dimColor>
                {fmtClock(s.updatedAt)} 更新 · 费用按 Anthropic API 标价估算，不是订阅实际扣费
                {s.models.some(m => !m.isPriced) ? ' · * 未知模型按 Opus 5.5 计' : ''}
              </Text>
              <Button key="refresh" label="刷新" onPress={() => refresh($)} />
            </Box>
            {s.error && <Text color="red">出错：{s.error}</Text>}
          </Box>
        )}
      </Box>
    )
  })
}
