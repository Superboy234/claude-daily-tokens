import { expect, test } from 'claude-code/testing'

const hours = Array.from({ length: 24 }, (_, i) => ({ tokens: i * 1000, cost: i * 0.1 }))
const S = {
  date: '2026-12-06',
  updatedAt: 0,
  tokens: { input: 1200, cacheWrite: 45000, cacheRead: 720000, output: 5600 },
  cost: { input: 0.01, cacheWrite: 0.36, cacheRead: 0.14, output: 0.11 },
  hours,
  models: [
    { model: 'claude-opus-5-5', tokens: 700000, cost: 0.55, isPriced: true },
    { model: 'mystery-model', tokens: 71800, cost: 0.07, isPriced: false },
  ],
  days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i}`, tokens: i * 1e6, cost: i })),
  sessionTokens: 500000,
  sessionCost: 0.4,
  sessionCalls: 1749,
  sessionHit: 96.2,
  lastCall: { at: 0, model: 'claude-opus-5-5', newTokens: 2665, cachedTokens: 294846, outputTokens: 1849 },
  spend5h: { start: 0, tokens: 1e7, cost: 9.9, requests: 10 },
  spend7d: { start: 0, tokens: 5e7, cost: 27, requests: 100 },
  sessions: 3,
  requests: 42,
  error: null,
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
const VALUES: Record<string, unknown> = {
  stats: { shape: 'stats-2', value: S },
  live: { shape: 'live-1', value: L },
  call: { shape: 'call-1', value: C },
  collapsed: false,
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
