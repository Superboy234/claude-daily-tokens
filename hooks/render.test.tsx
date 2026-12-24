import { expect, test as run, type TestBody } from 'claude-code/testing'

// A busy machine draws slowly: more than the kit's 5 seconds.
const test = (name: string, body: TestBody) => run(name, { timeoutMs: 40_000 }, body)

const T = { input: 100, cacheWrite: 2000, cacheRead: 30000, output: 400 }
const Cst = { input: 0.01, cacheWrite: 0.02, cacheRead: 0.03, output: 0.04 }
const day = (i: number) => new Date(Date.UTC(2026, 8, 10 + i)).toISOString().slice(0, 10)
const days = Array.from({ length: 90 }, (_, i) => ({ date: day(i), tokens: i * 1e6, cost: i, requests: i * 3, t: T, c: Cst, sub: { tokens: i * 4e5, cost: i * 0.4, requests: i, agents: 0 } }))
const heat = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => ({ tokens: (d + 1) * h * 1000, cost: h * 0.01, requests: h })))
const S = {
  date: '2026-12-06',
  updatedAt: 0,
  tokens: { input: 1200, cacheWrite: 45000, cacheRead: 720000, output: 5600 },
  cost: { input: 0.01, cacheWrite: 0.36, cacheRead: 0.14, output: 0.11 },
  models: [
    { model: 'claude-opus-5-5', tokens: 700000, cost: 0.55, isPriced: true, requests: 38, output: 5000, cacheRead: 650000 },
    { model: 'mystery-model', tokens: 71800, cost: 0.07, isPriced: false, requests: 4, output: 600, cacheRead: 70000 },
  ],
  ranges: [7, 30, 90].map(n => ({
    days: n,
    tokens: n * 1e6,
    cost: n * 0.9,
    requests: n * 10,
    activeDays: Math.min(n, 12),
    models: [
      { model: 'claude-opus-5-5', tokens: 7000000, cost: 5.5, isPriced: true, requests: 300, output: 50000, cacheRead: 6500000 },
      { model: 'mystery-model', tokens: 718000, cost: 0.7, isPriced: false, requests: 30, output: 6000, cacheRead: 700000 },
    ],
    projects: [
      { name: 'claude-daily-tokens', tokens: 5e6, cost: 4, todayCost: 0.5, requests: 80, sessions: 3 },
      { name: 'other', tokens: 1e6, cost: 1, todayCost: 0, requests: 9, sessions: 1 },
    ],
    sub: { tokens: n * 4e5, cost: n * 0.4, requests: n * 4, agents: n },
    clients: [
      { name: '桌面 App', tokens: n * 8e5, cost: n * 0.7, requests: n * 8 },
      { name: 'CLI', tokens: n * 2e5, cost: n * 0.2, requests: n * 2 },
    ],
  })),
  days,
  heatDays: days.slice(-7).map(d => d.date),
  heat,
  sessionTokens: 500000,
  sessionCost: 0.4,
  sessionCalls: 1749,
  sessionHit: 96.2,
  lastCall: { at: 0, model: 'claude-opus-5-5', newTokens: 2665, cachedTokens: 294846, outputTokens: 1849 },
  spend5h: { start: 0, tokens: 1e7, cost: 9.9, requests: 10 },
  spend7d: { start: 0, tokens: 5e7, cost: 27, requests: 100 },
  sessions: 3,
  requests: 42,
  sub: { tokens: 300000, cost: 0.3, requests: 20, agents: 5 },
  error: null,
  life: {
    tokens: 16440000000, cost: 9876.5, requests: 54321, activeDays: 80, firstDate: '2026-09-27',
    best: { date: '2026-11-20', tokens: 1790000000, cost: 1200 },
    longestTaskMs: (9 * 60 + 49) * 60000, longestTaskAt: Date.parse('2026-11-02T10:00:00Z'), longestTaskProject: 'web-app',
    longestStreak: 80, currentStreak: 80,
    days: Array.from({ length: 371 }, (_, i) => ({ date: new Date(Date.UTC(2025, 11, 1) + i * 86400000).toISOString().slice(0, 10), tokens: i > 290 ? 2e8 + i * 1e6 : 0, cost: i > 290 ? 100 : 0, requests: i > 290 ? 300 : 0 })),
  },
}

const reset5 = new Date(Date.now() + 4.25 * 3600e3).toISOString()
const reset7 = new Date(Date.now() + 2 * 86400e3).toISOString()
const L = {
  updatedAt: 0,
  limits: [
    { kind: 'five_hour', percentUsed: 99, resetsAt: reset5 },
    { kind: 'seven_day', percentUsed: 27, resetsAt: reset7 },
  ],
  contextTokens: 297511,
  contextWindow: 512000,
  contextPercent: 58,
  ctxParts: [
    { name: 'System prompt', tokens: 9000, kind: 'system' },
    { name: 'Messages', tokens: 280000, kind: 'messages' },
    { name: 'Free space', tokens: 200000, kind: 'free' },
  ],
  ctxMax: 512000,
  cacheWarm: true,
  cacheExpiresAt: Date.now() + 200_000,
}
const C = {
  at: 0, model: 'claude-opus-5-5', durationMs: 8160, outputTokens: 1849, tokensPerSecond: 226.6,
  newTokens: 2665, cachedTokens: 294846, stepHit: 99.1, turnMs: 8160, turns: 118, ttftMs: 1450, cost: 0.21,
}
const CALLS = [
  C,
  { ...C, at: 1000, ttftMs: 12000, tokensPerSecond: 80, stepHit: 99 },
  { ...C, at: 2000, ttftMs: 900, stepHit: 12, cost: 1.4 },
]
const ORDER = ['limits', 'context', 'today', 'calls', 'week', 'estimate', 'value', 'life', 'heat', 'trend', 'rank']
const SET = (o: Record<string, unknown> = {}) => ({
  shape: 'settings-10',
  value: {
    openOnStart: false, showBand: true, range: 30, heatMetric: 'tokens', stripPeriod: 1, plan: 0,
    heatGrain: 'hour', stripItems: ['tps', 'ttft', 'ctx', 'hit', 'five_hour', 'seven_day'], hidden: [], page: 'all', settingsTab: 'general', lifeMode: 'day',
    alerts: [80, 95], notify: false, extras: ['statusline', 'beside', 'menu'], callFilter: 'all',
    order: ORDER, limitStyle: 'ring', cardStyle: 'full', fx: 'off', ...o,
  },
})
const VALUES: Record<string, unknown> = {
  stats: { shape: 'stats-9', value: S },
  live: { shape: 'live-2', value: L },
  call: { shape: 'call-2', value: C },
  calls: { shape: 'calls-1', value: CALLS },
  collapsed: false,
  settings: SET(),
}
const seed = (on: any) =>
  on('state.get', (_: unknown, e: any) => ({ value: { value: VALUES[e.key ?? e.ref?.key], version: 1 } }))

const PANE = {
  plugin: 'daily-tokens',
  component: 'Pane',
  requestId: 'daily-tokens',
  props: {
    title: '今日 Token 用量',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('the pane draws the details on every surface', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /订阅额度/ }))?.text).toBe('订阅额度')
    expect((await ui.find({ type: 'Text', text: /42 次请求/ }))?.text).toContain('42 次请求')
    expect(await ui.find({ type: 'Button', key: 'page-settings' })).toBeTruthy()
    for (const title of ['费用估算', '用量热力图 · 近 7 天', '每日趋势 · 近 1 月', '项目排行 · 近 1 月', '模型 · 近 1 月']) {
      expect((await ui.find({ type: 'Text', text: title }))?.text).toBe(title)
    }
    if (surface === 'terminal') expect((await ui.find({ type: 'Text', text: /claude-daily-tokens/ }))?.text).toBe('claude-daily-tokens')
    await ui.unmount()
  }
})

test('the band draws the card and a one-line strip', async ($, on) => {
  seed(on)
  let opened = ''
  on('ui.open', (_: unknown, e: any) => ((opened = e.id), { value: { isPlaced: true } }))
  for (const surface of ['terminal', 'desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'daily-tokens',
      component: 'AbovePrompt',
      props: { hasSurvey: false, bodyColumns: 100 },
      surface,
    } as any)
    expect((await ui.find({ type: 'Text', text: /^≈\$0\.62$/ }))?.text).toBe('≈$0.62')
    expect((await ui.find({ type: 'Text', text: /^≈\$0\.40$/ }))?.text).toBe('≈$0.40')
    if (surface === 'terminal') expect((await ui.find({ type: 'Text', text: /227 tok\/s/ }))?.text).toContain('227 tok/s')
    await ui.press({ key: 'open' })
    expect(opened).toBe('daily-tokens')
    await ui.unmount()
  }
})

const startStubs = (on: any, stored: unknown) => {
  on('store.get', () => ({ value: stored }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { stop: () => {} } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('session.info', () => ({ value: { transcriptPath: '' } }))
}

for (const [stored, want] of [[undefined, 0], [{ openOnStart: true }, 1]] as const) {
  test(`a session start opens the pane ${want} time(s) when openOnStart is ${String((stored as any)?.openOnStart ?? false)}`, async ($, on) => {
    seed(on)
    let opened = 0
    on('ui.open', () => ((opened += 1), { value: { isPlaced: true } }))
    on('state.set', () => ({ value: { isSet: true, version: 2 } }))
    startStubs(on, stored)
    await ($ as any).session.start({ source: 'startup', cwd: 'C://work' })
    // It opens once the store has said which panes were open; then no second time.
    const wait = (ms: number) => new Promise(res => (globalThis as any).setTimeout(res, ms))
    for (let i = 0; i < 100 && opened < want; i++) await wait(50)
    await wait(500)
    expect(opened).toBe(want)
  })
}

test('the band draws nothing when the setting hides it', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ showBand: false })
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100 }, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Text', text: /本会话/ })).toBeFalsy()
  await ui.unmount()
  VALUES.settings = prev
})

test('the strip shows the cost for the period the setting picks', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ stripPeriod: 30 })
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100 }, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^近 1 月 $/ }))?.text).toBe('近 1 月 ')
  expect((await ui.find({ type: 'Text', text: /^≈\$27\.00$/ }))?.text).toBe('≈$27.00')
  await ui.unmount()
  VALUES.settings = prev
})

test('the pane values the subscription against the chosen plan', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ plan: 100 })
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^订阅价值$/ }))?.text).toBe('订阅价值')
  // 7d: $27 spent at 27% used -> $100 a week -> $428.57 a month -> 4.3x a $100 plan
  expect((await ui.find({ type: 'Text', text: /^≈ \$428\.57$/ }))?.text).toBe('≈ $428.57')
  expect((await ui.find({ type: 'Text', text: /^4\.3 倍订阅费$/ }))?.text).toBe('4.3 倍订阅费')
  await ui.unmount()
  VALUES.settings = prev
})

test('a narrow collapsed strip drops minor items but keeps the cost', async ($, on) => {
  VALUES.collapsed = true
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 50 }, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^≈\$0\.62$/ }))?.text).toBe('≈$0.62')
  expect(await ui.find({ type: 'Text', text: /^缓存 $/ })).toBeFalsy()
  await ui.unmount()
  const wide = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 }, surface: 'desktop' } as any)
  expect((await wide.find({ type: 'Text', text: /^缓存 $/ }))?.text).toBe('缓存 ')
  await wide.unmount()
  VALUES.collapsed = false
})

test('the pane analyses today: by hour and by model', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '今日模型 · 2 个' }))?.text).toBe('今日模型 · 2 个')
    expect((await ui.find({ type: 'Text', text: /每次 ≈/ }))?.text).toContain('每次 ≈')
    await ui.unmount()
  }
})

test('the heat map can draw one cell a day, and sections can be hidden', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ heatGrain: 'day', hidden: ['value'] })
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '用量热力图 · 近 3 月' }))?.text).toBe('用量热力图 · 近 3 月')
    expect(await ui.find({ type: 'Text', text: /^订阅价值$/ })).toBeFalsy()
    await ui.unmount()
  }
  VALUES.settings = prev
})

// What pressing `key` in the pane writes to the settings.
const pressed = async ($: any, on: any, key: string, o: Record<string, unknown>) => {
  const prev = VALUES.settings
  VALUES.settings = SET(o)
  seed(on)
  let saved: any = null
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('store.set', (_: unknown, e: any) => ((saved = e.value), { value: undefined }))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key })
  for (let i = 0; i < 20 && !saved; i++) await new Promise(res => (globalThis as any).setTimeout(res, 10))
  await ui.unmount()
  VALUES.settings = prev
  return saved
}

test('a section moves up in the order, and only by one', async ($, on) => {
  const saved = await pressed($, on, 'up-today', { page: 'settings', settingsTab: 'order' })
  expect(saved.order.slice(0, 4)).toEqual(['limits', 'today', 'context', 'calls'])
  expect(saved.order.length).toBe(ORDER.length)
})

test('a ready-made layout sets the order and hides the rest', async ($, on) => {
  const saved = await pressed($, on, 'layout-speed', { page: 'settings', settingsTab: 'order' })
  expect(saved.order.slice(0, 5)).toEqual(['calls', 'context', 'limits', 'today', 'heat'])
  expect(saved.hidden).toEqual(['week', 'estimate', 'value', 'life', 'trend', 'rank'])
})

test('settings saved by an older version get the default layout', async ($, on) => {
  const saved = await pressed($, on, 'page-detail', { page: 'nope', settingsTab: undefined, order: undefined, limitStyle: 'nope', cardStyle: undefined })
  expect(saved.order).toEqual(ORDER)
  expect(saved.page).toBe('detail')
  expect(saved.settingsTab).toBe('general')
  expect(saved.limitStyle).toBe('ring')
  expect(saved.cardStyle).toBe('full')
})

test('the pane draws its sections in the chosen order', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ order: ['rank', 'today', ...ORDER.filter(k => k !== 'rank' && k !== 'today')] })
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = (await ui.findAll({ type: 'Text' })).map((n: any) => n.text)
    const at = (title: string) => all.indexOf(title)
    // The range switch goes with the rankings, the first section that uses it.
    expect(at('范围')).toBeGreaterThan(-1)
    expect(at('范围')).toBeLessThan(at('项目排行 · 近 1 月'))
    expect(at('项目排行 · 近 1 月')).toBeLessThan(at('今日'))
    expect(at('今日')).toBeLessThan(at('订阅额度'))
    expect(all.filter((x: string) => x === '范围').length).toBe(1)
    await ui.unmount()
  }
  VALUES.settings = prev
})

test('each page draws only its own sections, and every section has a page', async ($, on) => {
  const prev = VALUES.settings
  seed(on)
  const titles: Record<string, RegExp> = { 订阅额度: /^订阅额度$/, 上下文组成: /^上下文组成/, 调用明细: /^调用明细/, 订阅价值: /^订阅价值/, 生涯用量: /^生涯用量/ }
  const want: Record<string, string[]> = {
    overview: ['订阅额度', '上下文组成'], detail: ['调用明细'], cost: ['订阅价值'], history: ['生涯用量'], all: Object.keys(titles), settings: [],
  }
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    for (const [page, shown] of Object.entries(want)) {
      VALUES.settings = SET({ page })
      const ui = await $.ui.mount({ ...PANE, surface })
      const drawn = []
      for (const [name, text] of Object.entries(titles)) if (await ui.find({ type: 'Text', text })) drawn.push(name)
      expect(drawn).toEqual(shown)
      expect(!!(await ui.find({ type: 'Text', text: '启动时打开详情' }))).toBe(page === 'settings')
      await ui.unmount()
    }
  }
  VALUES.settings = prev
})

test('the limits and the card draw in every style', async ($, on) => {
  const prev = VALUES.settings
  seed(on)
  for (const limitStyle of ['ring', 'cells', 'line']) {
    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      VALUES.settings = SET({ limitStyle, cardStyle: 'slim' })
      const ui = await $.ui.mount({ ...PANE, surface })
      expect((await ui.find({ type: 'Text', text: /^剩余 73%$/ }))?.text).toBe('剩余 73%')
      await ui.unmount()
      const band = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100 }, surface } as any)
      expect(await band.find({ type: 'Text', text: /^最新调用/ })).toBeFalsy()
      expect((await band.find({ type: 'Text', text: /^≈\$0\.62$/ }))?.text).toBe('≈$0.62')
      await band.unmount()
    }
  }
  VALUES.settings = prev
})

test('the widget seat draws a glance', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PANE, requestId: 'daily-tokens-mini', props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^今日 $/ }))?.text).toBe('今日 ')
  expect(await ui.find({ type: 'Button', key: 'page-settings' })).toBeFalsy()
  await ui.unmount()
})

test('the strip leaves out the items the setting turns off', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ stripItems: ['five_hour', 'seven_day'] })
  VALUES.collapsed = true
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 }, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Text', text: /^缓存 $/ })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /^5h $/ }))?.text).toBe('5h ')
  await ui.unmount()
  VALUES.collapsed = false
  VALUES.settings = prev
})

test('a card placed in the conversation draws the dashboard without settings', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'Placed', requestId: 'row-1', props: { id: 'card-x', plugin: 'daily-tokens' }, surface } as any)
    expect((await ui.find({ type: 'Text', text: /^Claude 用量/ }))?.text).toContain('Claude 用量')
    expect((await ui.find({ type: 'Text', text: '今日模型 · 2 个' }))?.text).toBe('今日模型 · 2 个')
    expect(await ui.find({ type: 'Button', key: 'page-settings' })).toBeFalsy()
    await ui.unmount()
  }
})

test('/tokens-card places a card in the conversation', async ($, on) => {
  seed(on)
  let placed = ''
  on('ui.place', (_: unknown, e: any) => ((placed = e.id), { value: { isPlaced: true, requestId: 'r' } }))
  on('session.info', () => ({ value: { transcriptPath: '' } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  const r = await ($ as any).command.run({ command: 'tokens-card', args: '' })
  expect(placed).toMatch(/^card-/)
  expect(JSON.stringify(r)).toContain('实时用量卡')
})

test('on the Ultra plan the 5-hour window is left out', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ plan: 200 })
  VALUES.collapsed = true
  seed(on)
  const band = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 }, surface: 'desktop' } as any)
  expect(await band.find({ type: 'Text', text: /^5h $/ })).toBeFalsy()
  expect((await band.find({ type: 'Text', text: /^7d $/ }))?.text).toBe('7d ')
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: '5 小时额度用满' })).toBeFalsy()
  expect((await pane.find({ type: 'Text', text: /Ultra \$200 \/ 月/ }))?.text).toContain('Ultra $200')
  await pane.unmount()
  VALUES.collapsed = false
  VALUES.settings = prev
})

for (const mode of ['day', 'week', 'total']) {
  test(`the pane sums lifetime usage, streaks and the longest task (${mode})`, async ($, on) => {
    const prev = VALUES.settings
    VALUES.settings = SET({ lifeMode: mode })
    seed(on)
    for (const surface of ['desktop', 'terminal'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect((await ui.find({ type: 'Text', text: /^生涯用量$/ }))?.text).toBe('生涯用量')
      // On desktop the figures are drawn in an Svg.
      if (surface === 'desktop') { await ui.unmount(); continue }
      expect((await ui.find({ type: 'Text', text: /^164\.4亿$/ }))?.text).toBe('164.4亿')
      expect((await ui.find({ type: 'Text', text: /^17\.9亿$/ }))?.text).toBe('17.9亿')
      expect((await ui.find({ type: 'Text', text: /^9 时 49 分$/ }))?.text).toBe('9 时 49 分')
      expect((await ui.find({ type: 'Text', text: /^当前连续$/ }))?.text).toBe('当前连续')
      await ui.unmount()
    }
    VALUES.settings = prev
  })
}

test('the pane sums this calendar week', async ($, on) => {
  seed(on)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^本周$/ }))?.text).toBe('本周')
    expect((await ui.find({ type: 'Text', text: /^本周总用量$/ }))?.text).toBe('本周总用量')
    expect((await ui.find({ type: 'Text', text: /整周预计|次请求/ }))).toBeTruthy()
    await ui.unmount()
  }
})

test('the pane splits main conversations from subagents', async ($, on) => {
  seed(on)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // One line a section: the main conversations' share, then the subagents'.
    expect((await ui.find({ type: 'Text', text: /^主对话$/ }))?.text).toBe('主对话')
    expect((await ui.find({ type: 'Text', text: /^子代理$/ }))?.text).toBe('子代理')
    expect((await ui.find({ type: 'Text', text: /次（\d+ 个）$/ }))).toBeTruthy()
    await ui.unmount()
  }
})

test('the pane lists this session\'s calls and the context breakdown', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '调用明细 · 本会话' }))?.text).toBe('调用明细 · 本会话')
    expect((await ui.find({ type: 'Text', text: '上下文组成' }))?.text).toBe('上下文组成')
    expect((await ui.find({ type: 'Text', text: /12\.0s/ }))?.text).toContain('12.0s')
    expect((await ui.find({ type: 'Text', text: /Messages/ }))?.text).toContain('Messages')
    expect((await ui.find({ type: 'Text', text: '客户端 · 近 1 月' }))?.text).toBe('客户端 · 近 1 月')
    await ui.unmount()
  }
})

test('the call filter keeps only slow first tokens', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ callFilter: 'slow' })
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /12\.0s/ }))?.text).toContain('12.0s')
  expect(await ui.find({ type: 'Text', text: /^\d\d:\d\d .* 900ms/ })).toBeFalsy()
  await ui.unmount()
  VALUES.settings = prev
})

test('/tokens quota answers as text the model does not read', async ($, on) => {
  seed(on)
  const r = await ($ as any).command.run({ command: 'tokens', args: 'quota' })
  expect(JSON.stringify(r)).toContain('5 小时额度')
  expect(JSON.stringify(r)).toContain('isTextDisplayOnly')
  const h = await ($ as any).command.run({ command: 'tokens', args: 'help' })
  expect(JSON.stringify(h)).toContain('/tokens report')
  const c = await ($ as any).command.run({ command: 'tokens', args: 'calls' })
  expect(JSON.stringify(c)).toContain('3 次调用')
  const k = await ($ as any).command.run({ command: 'tokens', args: 'clients' })
  expect(JSON.stringify(k)).toContain('桌面 App')
})

test('the CLI status line gets a coloured usage line', async ($, on) => {
  seed(on)
  // The engine draws the line the mod passes on; catch it beneath the mod.
  let text = ''
  on('ui.render', { component: 'StatusLine' }, ($: any, e: any) => {
    text = e.props.text
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'StatusLine', props: { text: 'mine', isManaged: false, isTurnRunning: false, maxRows: 3 }, surface: 'terminal' } as any)
  expect(text.split('\n')[0]).toBe('mine')
  expect(text).toContain('99%')
  expect(text).toContain('38;2;')
  await ui.unmount()
})

test('the status line is left alone when that extra is off', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ extras: [] })
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'StatusLine', props: { text: 'mine', isManaged: false, isTurnRunning: false, maxRows: 3 }, surface: 'terminal' } as any)
  expect(await ui.find({ type: 'Text', text: /5h/ })).toBeFalsy()
  await ui.unmount()
  VALUES.settings = prev
})

test('a capsule beside the prompt shows the limits, narrower when room is short', async ($, on) => {
  seed(on)
  for (const [cols, want] of [[40, /C /], [8, /^7d|^5h/]] as const) {
    const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'BesidePrompt', props: { maxColumns: cols, floatRows: 0, floatColumns: 0 }, surface: 'desktop' } as any)
    expect(await ui.find({ type: 'Text', text: /99%/ })).toBeTruthy()
    if (cols === 40) expect(await ui.find({ type: 'Text', text: want })).toBeTruthy()
    await ui.unmount()
  }
})

test('the desktop right-click menu offers the card, the report and the pane', async ($, on) => {
  seed(on)
  let opened = ''
  on('ui.open', (_: unknown, e: any) => ((opened = e.id), { value: { isPlaced: true } }))
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'ContextMenu', props: {}, surface: 'desktop' } as any)
  expect((await ui.find({ key: 'm-report' }))?.text).toContain('复制用量报告')
  expect((await ui.find({ type: 'Text', text: /5h 99%/ }))?.text).toContain('今日')
  await ui.press({ key: 'm-open' })
  expect(opened).toBe('daily-tokens')
  await ui.unmount()
})

test('a new session starts from the scan cache and saves a new one', async ($, on) => {
  seed(on)
  const root = 'C:/u/.claude'
  const mine = `${root}/projects/p/s1.jsonl`
  const other = `${root}/projects/p/old.jsonl`
  const k = Math.floor(Date.now() / 600000) * 600000
  const CACHE_V = 'scan-1|8/40/0.2,10/50/0.25,10/50/1,4/20/0.2,5/25/0.5,15/75/1.5,2/10/0.1,2/10/0.2,3/15/0.3,0.1/0.5/0.01,1/5/0.1,0.8/4/0.08|4/20/0.2'
  const cache = {
    v: CACHE_V, at: 0, files: [other], offsets: [[0, 500]], seen: ['abc'],
    buckets: [[k, [1000, 0, 0, 0], [0.004, 0, 0, 0], 1, [['claude-opus-5-5', 1000, 0.004, 1, 1, 0, 0]], [0], [['p', 1000, 0.004, 1, [0]]], [0, 0, 0], [['CLI', 1000, 0.004, 1]]]],
    life: [], tasks: [], longest: null, subListed: [],
  }
  const reply = JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), requestId: 'r1', cwd: 'C:/w/p', entrypoint: 'cli',
    message: { id: 'msg_1', model: 'claude-opus-5-5', usage: { input_tokens: 2000, output_tokens: 0 } } }) + '\n'
  // The engine hands paths on in the platform's form.
  const norm = (p: string) => String(p).replace(/\\/g, '/')
  const writes: Record<string, string> = {}
  let renamed = ''
  let reads = 0
  on('session.info', () => ({ value: { transcriptPath: mine } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('store.get', () => ({ value: undefined }))
  on('fs.read', (_: unknown, e: any) => {
    const path = norm(e.path)
    if (path.endsWith('manifest.json')) return { value: JSON.stringify({ v: CACHE_V, gen: 'g1', parts: 1 }) }
    if (path.endsWith('g1-0.json')) return { value: JSON.stringify(cache) }
    if (path === mine) { reads += 1; return { value: reply } }
    throw new Error(`unexpected read ${path}`)
  })
  on('fs.list', ((_: unknown, e: any) => {
    const path = norm(e.path)
    if (path === `${root}/projects`) return { value: [{ name: 'p', kind: 'dir', size: 0, mtimeMs: 0 }] }
    if (path === `${root}/projects/p`) return { value: [
      { name: 's1.jsonl', kind: 'file', size: reply.length, mtimeMs: Date.now() },
      { name: 'old.jsonl', kind: 'file', size: 500, mtimeMs: 0 },
    ] }
    return { value: [] }
  }) as any)
  on('fs.write', (_: unknown, e: any) => ((writes[norm(e.path)] = e.data ?? e.text), { value: undefined }))
  on('fs.rename', (_: unknown, e: any) => ((renamed = norm(e.to)), { value: undefined }))
  on('fs.remove', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.place', () => ({ value: { isPlaced: true, requestId: 'r' } }))
  // Placing a card refreshes; wait for the scan to settle.
  await ($ as any).command.run({ command: 'tokens-card', args: '' })
  for (let i = 0; i < 40 && !renamed; i++) await new Promise(res => (globalThis as any).setTimeout(res, 50))
  // The cached file was not read again; this session's file was.
  expect(reads).toBe(1)
  expect(renamed).toBe(`${root}/daily-tokens-cache/manifest.json`)
  const part = Object.entries(writes).find(([p]) => /daily-tokens-cache\/[a-z0-9]+-0\.json$/.test(p))?.[1] ?? ''
  const saved = JSON.parse(part)
  expect(saved.seen.length).toBe(2)
  expect(saved.files).toContain(mine)
  expect(saved.buckets[0][1][0]).toBe(3000)
  const t = await ($ as any).command.run({ command: 'tokens', args: 'clients' })
  expect(JSON.stringify(t)).toContain('CLI')
})

test('a file that cannot be read is skipped, and the others still count', async ($, on) => {
  seed(on)
  const root = 'C:/u/.claude'
  const mine = `${root}/projects/p/s1.jsonl`
  let isBusy = true
  const listed: Record<string, number> = {}
  const line = (id: string) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), requestId: id, cwd: 'C:/w/p', entrypoint: 'cli',
    message: { id: `msg_${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 0 } } }) + '\n'
  const norm = (p: string) => String(p).replace(/\\/g, '/')
  let last: any = null
  on('session.info', () => ({ value: { transcriptPath: mine } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('state.set', (_: unknown, e: any) => { if (e.key === 'stats') last = e.value?.value ?? e.value; return { value: { isSet: true, version: 2 } } })
  on('store.get', () => ({ value: undefined }))
  on('fs.read', (_: unknown, e: any) => {
    const path = norm(e.path)
    if (path.endsWith('busy.jsonl') && isBusy) return { deny: 'EBUSY: resource busy or locked' } as any
    if (path.endsWith('gone.jsonl')) return { deny: 'ENOENT: no such file' } as any
    if (path.endsWith('.jsonl')) return { value: line(path) }
    return { deny: 'ENOENT: no cache' } as any
  })
  on('fs.list', ((_: unknown, e: any) => {
    const path = norm(e.path)
    listed[path] = (listed[path] ?? 0) + 1
    if (path === `${root}/projects`) return { value: ['p', 'quiet'].map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0 })) }
    if (path === `${root}/projects/quiet`) return { value: [{ name: 'q.jsonl', kind: 'file', size: 0, mtimeMs: 0 }] }
    // An idle session's subagent: its folder is listed once, unless a read of it failed.
    if (path === `${root}/projects/p/idle/subagents`) return { value: [{ name: 'busy.jsonl', kind: 'file', size: line(`${path}/busy.jsonl`).length, mtimeMs: 0 }] }
    if (path !== `${root}/projects/p`) return { value: [] }
    return { value: [{ name: 'idle', kind: 'dir', size: 0, mtimeMs: 0 }, { name: 'idle.jsonl', kind: 'file', size: 0, mtimeMs: 0 }, ...['gone', 's1', 'ok'].map((n, i) => ({ name: `${n}.jsonl`, kind: 'file', size: line(`${root}/projects/p/${n}.jsonl`).length, mtimeMs: Date.now() - i }))] }
  }) as any)
  on('fs.write', () => ({ value: undefined }))
  on('fs.rename', () => ({ value: undefined }))
  on('fs.remove', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.place', () => ({ value: { isPlaced: true, requestId: 'r' } }))
  await ($ as any).command.run({ command: 'tokens-card', args: '' })
  for (let i = 0; i < 40 && !last?.skipped; i++) await new Promise(res => (globalThis as any).setTimeout(res, 50))
  expect(last.error).toBe(null)
  expect(last.requests).toBe(2)
  // The deleted file is no news; the busy one is named by its reason alone.
  expect(last.skipped).toContain('1 个会话文件')
  expect(last.skipped).toContain('EBUSY')
  isBusy = false
  await ($ as any).command.run({ command: 'tokens-card', args: '' })
  for (let i = 0; i < 40 && last.requests < 3; i++) await new Promise(res => (globalThis as any).setTimeout(res, 50))
  expect(last.requests).toBe(3)
  expect(last.skipped).toBe(null)
  // A folder in use is listed again, one nobody touched is not.
  expect(listed[`${root}/projects/p`]).toBe(2)
  expect(listed[`${root}/projects/quiet`]).toBe(1)
})

test('the report covers this week and what the plan is worth', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ plan: 100 })
  seed(on)
  let md = ''
  on('ui.copy', (_: unknown, e: any) => ((md = e.text), { value: { isCopied: true } }))
  on('session.info', () => ({ value: { transcriptPath: 'C:/u/.claude/projects/p/s1.jsonl' } }))
  on('fs.write', () => ({ value: undefined }))
  await ($ as any).command.run({ command: 'tokens', args: 'report' })
  expect(md).toContain('## 本周')
  expect(md).toContain('## 订阅价值')
  expect(md).toContain('订阅方案：Max $100 / 月')
  VALUES.settings = prev
})

test('the settings page has tabs of its own', async ($, on) => {
  const prev = VALUES.settings
  const only: Record<string, string> = { general: 'open-true', alerts: 'alerts-80', card: 'band-true', strip: 'strip-7', pane: 'limitst-ring', order: 'layout-default' }
  seed(on)
  for (const tab of Object.keys(only)) {
    VALUES.settings = SET({ page: 'settings', settingsTab: tab })
    for (const surface of ['desktop', 'terminal'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      for (const t of Object.keys(only)) expect(await ui.find({ key: `stab-${t}` })).toBeTruthy()
      for (const [t, k] of Object.entries(only)) expect(!!(await ui.find({ key: k }))).toBe(t === tab)
      await ui.unmount()
    }
  }
  VALUES.settings = prev
})

test('while another session leads, this one takes its cache and lists no project', async ($, on) => {
  seed(on)
  const root = 'C:/u/.claude'
  const mine = `${root}/projects/p/s1.jsonl`
  const CACHE_V = 'scan-1|8/40/0.2,10/50/0.25,10/50/1,4/20/0.2,5/25/0.5,15/75/1.5,2/10/0.1,2/10/0.2,3/15/0.3,0.1/0.5/0.01,1/5/0.1,0.8/4/0.08|4/20/0.2'
  const k = Math.floor(Date.now() / 600000) * 600000
  const reply = (id: string) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), requestId: id, cwd: 'C:/w/p', entrypoint: 'cli',
    message: { id: `msg_${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 2000, output_tokens: 0 } } }) + '\n'
  let gen = 'g1'
  let requests = 1
  let own = reply('a')
  const cache = () => ({
    v: CACHE_V, at: 0, files: [`${root}/projects/p/old.jsonl`], offsets: [[0, 500]], seen: [],
    buckets: [[k, [1000, 0, 0, 0], [0.004, 0, 0, 0], requests, [], [0], [], [0, 0, 0], []]], life: [], tasks: [], longest: null, subListed: [],
  })
  const norm = (p: string) => String(p).replace(/\\/g, '/')
  const listed: string[] = []
  const wrote: string[] = []
  let last: any = null
  on('session.info', () => ({ value: { transcriptPath: mine } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('state.set', (_: unknown, e: any) => { if (e.key === 'stats') last = e.value?.value ?? e.value; return { value: { isSet: true, version: 2 } } })
  on('store.get', () => ({ value: undefined }))
  on('fs.stat', ((_: unknown, e: any) => (norm(e.path) === mine ? { value: { kind: 'file', size: own.length, mtimeMs: Date.now() } } : { deny: 'ENOENT: none' })) as any)
  on('fs.read', (_: unknown, e: any) => {
    const path = norm(e.path)
    if (path.endsWith('lead.json')) return { value: JSON.stringify({ at: Date.now() - 1000, dirs: [] }) }
    if (path.endsWith('manifest.json')) return { value: JSON.stringify({ v: CACHE_V, gen, parts: 1 }) }
    if (path.endsWith(`${gen}-0.json`)) return { value: JSON.stringify(cache()) }
    if (path === mine) return { value: own.slice(e.offset ?? 0) }
    return { deny: `ENOENT: ${path}` } as any
  })
  on('fs.list', ((_: unknown, e: any) => (listed.push(norm(e.path)), { value: [] })) as any)
  on('fs.write', (_: unknown, e: any) => (wrote.push(norm(e.path)), { value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.place', () => ({ value: { isPlaced: true, requestId: 'r' } }))
  const refreshed = async (n: number) => {
    await ($ as any).command.run({ command: 'tokens-card', args: '' })
    for (let i = 0; i < 60 && last?.requests !== n; i++) await new Promise(res => (globalThis as any).setTimeout(res, 50))
    expect(last.requests).toBe(n)
  }
  await refreshed(2)
  expect(last.sessionCalls).toBe(1)
  // The other session read more, and this one got a reply: both show, once each.
  gen = 'g2'
  requests = 5
  own += reply('b')
  await refreshed(7)
  expect(last.sessionCalls).toBe(2)
  expect(listed.filter(p => !p.endsWith('/subagents'))).toEqual([])
  expect(wrote).toEqual([])
})

test('a session started again shows the panes it had open', async ($, on) => {
  seed(on)
  const store: Record<string, any> = { 'panes-1': { me: { ids: ['daily-tokens', 'daily-tokens-full'], at: Date.now() }, other: { ids: ['daily-tokens-mini'], at: Date.now() } } }
  const opened: string[] = []
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'me' }))
  on('store.get', (_: unknown, e: any) => ({ value: store[e.key] }))
  on('store.set', (_: unknown, e: any) => ((store[e.key] = e.value), { value: undefined }))
  on('command.register', () => ({ value: { isRegistered: true } }) as any)
  on('clock.every', () => ({ value: undefined }) as any)
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 0 } } }))
  on('session.info', () => ({ value: { transcriptPath: '' } }) as any)
  let panes: string[] = []
  on('ui.panes', () => ({ value: panes.map(id => ({ id, title: '', isShown: true, isFocused: false, isPlaced: true })) }) as any)
  on('ui.open', (_: unknown, e: any) => (opened.push(e.id), panes.push(e.id), { value: { isPlaced: true } }) as any)
  on('ui.close', ((_: unknown, e: any) => ((panes = panes.filter(id => id !== e.id)), { value: undefined })) as any)
  on('ui.toast', () => ({ value: undefined }))
  await ($ as any).session.start({ source: 'resume', cwd: 'C:/w' })
  for (let i = 0; i < 40 && opened.length === 0; i++) await new Promise(res => (globalThis as any).setTimeout(res, 25))
  expect(opened).toEqual(['daily-tokens'])
  // Its full view opened and closed again: noted, then forgotten; the dock stays.
  const settled = async (ids: string[] | undefined) => {
    for (let i = 0; i < 80 && store['panes-1'].me?.ids.join() !== ids?.join(); i++) await new Promise(res => (globalThis as any).setTimeout(res, 25))
    expect(store['panes-1'].me?.ids).toEqual(ids)
  }
  await settled(['daily-tokens'])
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' } as any)
  await dock.press({ key: 'h-full' })
  await settled(['daily-tokens', 'daily-tokens-full'])
  const full = await $.ui.mount({ ...PANE, requestId: 'daily-tokens-full', props: { ...PANE.props, placement: 'full' }, surface: 'desktop' } as any)
  await full.press({ key: 'h-unfull' })
  await settled(['daily-tokens'])
  // The person closes the dock, which the next refresh sees.
  panes = []
  await dock.press({ key: 'h-refresh' })
  await settled(undefined)
  expect(store['panes-1'].other.ids).toEqual(['daily-tokens-mini'])
})

test('a hidden section can be brought back from the page that misses it', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ page: 'history', hidden: ['context', 'calls', 'life', 'heat'] })
  let saved: any = null
  on('state.set', (_: unknown, e: any) => { if (e.key === 'settings') saved = e.value?.value ?? e.value; return { value: { isSet: true, version: 2 } } })
  on('store.set', () => ({ value: undefined }))
  seed(on)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as any)
    // This page's own, not the other pages'.
    expect(await ui.find({ key: 'back-heat' })).toBeTruthy()
    expect(await ui.find({ key: 'back-context' })).toBeFalsy()
    await ui.press({ key: 'back-life' })
    expect(saved.hidden).toEqual(['context', 'calls', 'heat'])
    await ui.unmount()
  }
  VALUES.settings = SET({ page: 'history' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' } as any)
  expect(await ui.find({ key: 'back-life' })).toBeFalsy()
  await ui.unmount()
  VALUES.settings = prev
})

test('a scroll is answered with the tree drawn last, and noted', async ($: any, on: any) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ page: 'cost' })
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const before = JSON.stringify(await ui.find({ type: 'Svg' }))
  for (const offset of [6, 5, 4, 9]) await ui.redraw({ ...PANE.props, scroll: { offset, bodyRows: 40 } })
  expect(JSON.stringify(await ui.find({ type: 'Svg' }))).toBe(before)
  // Its buttons still answer, and a change of settings draws anew.
  expect(await ui.find({ type: 'Button', key: 'page-history' })).toBeTruthy()
  VALUES.settings = SET({ page: 'history' })
  await ui.redraw({ ...PANE.props, scroll: { offset: 0, bodyRows: 40 } })
  expect(await ui.find({ type: 'Text', text: '生涯用量' })).toBeTruthy()
  const r = await $.command.run({ command: 'tokens', args: 'scroll' })
  expect(r.text).toContain('6 → 5')
  expect(r.text).toMatch(/4 → 9.*被拉回/)
  expect(r.text).not.toMatch(/6 → 5.*重画/)
  await ui.unmount()
  VALUES.settings = prev
})

test('charts are as wide as the pane, and the call chart is about the cache', async ($: any, on: any) => {
  const prev = VALUES.settings
  seed(on)
  for (const cols of [40, 88, 160]) {
    VALUES.settings = SET({ page: 'all' })
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: cols }, surface: 'desktop' })
    const svgs = (await ui.findAll({ type: 'Svg' })) as any[]
    const charts = svgs.filter(x => x.props.isInteractive)
    expect(charts.length).toBeGreaterThan(5)
    for (const { props } of charts) {
      expect(props.width).toBeLessThanOrEqual(cols * 8)
      const [w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(props.source)!.slice(1).map(Number)
      // The box has the drawing's own shape: no blank above and below it.
      expect(Math.abs(props.height - (h! * props.width) / w!)).toBeLessThanOrEqual(2)
    }
    const calls = charts.find(x => /缓存命中/.test(x.props.alt))
    expect(calls.props.source).toContain('100%')
    await ui.unmount()
  }
  VALUES.settings = prev
})

test('big figures carry the effect the setting picks, and move only when they change', async ($: any, on: any) => {
  const prev = VALUES.settings
  seed(on)
  const card = { plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100 }, surface: 'desktop' }
  const draw = async (what: any, fx: string) => {
    VALUES.settings = SET({ page: 'all', plan: 100, fx })
    const ui = await $.ui.mount(what)
    const out = ((await ui.findAll({ type: 'Svg' })) as any[]).map(x => x.props)
    await ui.unmount()
    return out
  }
  for (const what of [card, { ...PANE, surface: 'desktop' }]) {
    const all = (list: any[]) => list.map(p => p.source).join('')
    expect(all(await draw(what, 'off'))).not.toContain('id="b')
    const still = all(await draw(what, 'still'))
    expect(still).toContain('filter id="b')
    expect(still).not.toContain('@keyframes')
    // First drawing: every figure is new, so the light sweeps over it.
    expect(all(await draw(what, 'motion'))).toContain('class="fxs"')
  }
  const figs = (await draw({ ...PANE, surface: 'desktop' }, 'still')).filter(p => /^≈ \$428\.57$/.test(p.alt))
  expect(figs.length).toBe(1)
  // Some time later the same figures are at rest.
  const later = Date.now() + 1700
  while (Date.now() < later) await null
  expect((await draw(card, 'motion')).map(p => p.source).join('')).not.toContain('class="fxs"')
  VALUES.settings = prev
})

test('the card is no wider than its slot', async ($: any, on: any) => {
  seed(on)
  for (const cols of [60, 100, 160]) {
    const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: cols }, surface: 'desktop' })
    const svg = await ui.find({ type: 'Svg' })
    expect(svg.props.width).toBeLessThanOrEqual(cols * 8.7)
    await ui.unmount()
  }
})
