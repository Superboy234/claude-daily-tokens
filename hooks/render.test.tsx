import { expect, test } from 'claude-code/testing'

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
}
const C = {
  at: 0, model: 'claude-opus-5-5', durationMs: 8160, outputTokens: 1849, tokensPerSecond: 226.6,
  newTokens: 2665, cachedTokens: 294846, stepHit: 99.1, turnMs: 8160, turns: 118,
}
const SET = (o: Record<string, unknown> = {}) => ({
  shape: 'settings-5',
  value: {
    openOnStart: false, showBand: true, range: 30, heatMetric: 'tokens', stripPeriod: 1, plan: 0,
    heatGrain: 'hour', stripItems: ['tps', 'ctx', 'hit', 'five_hour', 'seven_day'], hidden: [], settingsOpen: true, lifeMode: 'day', ...o,
  },
})
const VALUES: Record<string, unknown> = {
  stats: { shape: 'stats-7', value: S },
  live: { shape: 'live-1', value: L },
  call: { shape: 'call-1', value: C },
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
    for (const title of ['费用估算', '用量热力图 · 近 7 天', '每日趋势 · 近 1 月', '项目排行 · 近 1 月', '模型 · 近 1 月', '设置']) {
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
    if (surface === 'terminal') expect((await ui.find({ type: 'Text', text: /226\.6 t\/s/ }))?.text).toContain('226.6')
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
  expect(await ui.find({ type: 'Text', text: /^Cache $/ })).toBeFalsy()
  await ui.unmount()
  const wide = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 }, surface: 'desktop' } as any)
  expect((await wide.find({ type: 'Text', text: /^Cache $/ }))?.text).toBe('Cache ')
  await wide.unmount()
  VALUES.collapsed = false
})

test('the pane analyses today: by hour and by model', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '每小时 · 今天' }))?.text).toBe('每小时 · 今天')
    expect((await ui.find({ type: 'Text', text: '今日模型 · 2 个' }))?.text).toBe('今日模型 · 2 个')
    expect((await ui.find({ type: 'Text', text: /每次请求/ }))?.text).toContain('每次请求')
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

test('the widget seat draws a glance', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PANE, requestId: 'daily-tokens-mini', props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^今日 $/ }))?.text).toBe('今日 ')
  expect(await ui.find({ type: 'Text', text: '设置' })).toBeFalsy()
  await ui.unmount()
})

test('the strip leaves out the items the setting turns off', async ($, on) => {
  const prev = VALUES.settings
  VALUES.settings = SET({ stripItems: ['five_hour', 'seven_day'] })
  VALUES.collapsed = true
  seed(on)
  const ui = await $.ui.mount({ plugin: 'daily-tokens', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 }, surface: 'desktop' } as any)
  expect(await ui.find({ type: 'Text', text: /^Cache $/ })).toBeFalsy()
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
    expect(await ui.find({ type: 'Text', text: '设置' })).toBeFalsy()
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
      expect((await ui.find({ type: 'Text', text: /^9 小时 49 分$/ }))?.text).toBe('9 小时 49 分')
      expect((await ui.find({ type: 'Text', text: /^目前连续记录$/ }))?.text).toBe('目前连续记录')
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
    expect((await ui.find({ type: 'Text', text: /^每天 · 本周$/ }))?.text).toBe('每天 · 本周')
    await ui.unmount()
  }
})

test('the pane splits main conversations from subagents', async ($, on) => {
  seed(on)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const title of ['主对话 / 子代理 · 今天', '主对话 / 子代理 · 本周']) {
      expect((await ui.find({ type: 'Text', text: title }))?.text).toBe(title)
    }
    expect((await ui.find({ type: 'Text', text: /^主对话 \/ 子代理 · \d+ 天$|^主对话 \/ 子代理 · / }))).toBeTruthy()
    if (surface === 'terminal') expect((await ui.find({ type: 'Text', text: /^子代理$/ }))?.text).toBe('子代理')
    await ui.unmount()
  }
})
