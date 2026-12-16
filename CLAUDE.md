# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Claude Code **mod** (a plugin whose behaviour is a hooks module, not a CLI tool or web app) named `daily-tokens`. It draws a usage card and status strip above the prompt and a details pane: 5-hour/weekly limits, latest-call speed, context fill, cache hit rate, and token usage priced at API list prices. The repository is also its own plugin marketplace (`.claude-plugin/marketplace.json`, `source: "./"`), so users install it with `/plugin install daily-tokens --marketplace Superboy234/claude-daily-tokens`. UI strings are Chinese.

## Commands

There is no build step or package.json; the engine compiles `hooks/register.tsx` itself.

```
claude plugin validate .   # manifest, marketplace, hooks module as the engine reads them, plus TS diagnostics
claude plugin test .       # runs hooks/*.test.tsx against the engine (no fs/network)
claude --plugin-dir .      # run a session with the mod loaded from this folder (hot-reloads on save)
```

On this machine `claude` may not be on PATH; the desktop app bundles one at `%LOCALAPPDATA%\Claude-Data\<id>\claude-code\<version>\<hash>\claude.exe`.

`tsconfig.json` extends `.claude-plugin/types/tsconfig.json`, which the engine writes (and gitignores) when it loads the mod. `tsc -p .` only works after a session has loaded the mod from this folder; otherwise rely on `claude plugin validate`, which reports the same TS errors as warnings. Its one standing warning, that `CLAUDE.md` at the plugin root is not loaded as context, is expected.

## Releasing

Installed copies update only when `version` in `.claude-plugin/plugin.json` changes, so bump it with every pushed change, then refresh an install:

```
claude plugin marketplace update claude-daily-tokens
claude plugin update daily-tokens@claude-daily-tokens   # takes effect in new sessions
```

## Hooks-module rules that bite

These are enforced at load time; a violation means the whole mod silently does not load in a session (validate shows it):

- The module runs with no Node and no DOM. All I/O goes through `$` (`$.fs`, `$.session`, `$.clock`, `$.ui`, ...).
- `$` may only be passed to **function declarations at the top level of the file** (or imported ones). Helpers like `refresh($)`, `scanFile($, ...)` are top-level for this reason; do not move them inside `register` or into arrow consts.
- Streaming events (`turn.step`) must be hooked with `async function* ($, e, next)` and `yield* next(e)`.
- Elements come from `$.ui.resolve(e)` per surface (`terminal`, `desktop`, `vscode`, `mobile`); `Svg` exists only on desktop/mobile, so every Svg has a text fallback.
- `types/index.d.ts` is the state contract: it may only export types plus the `declare module 'claude-code'` block (no `export {}`). An atom created with `{ shape }` must be declared as `Shaped<T>` there. Bump the atom's shape tag (`stats-7`, `live-1`, `call-1`, `settings-5`) whenever the stored value's fields change, so values persisted by an older version are dropped instead of misread.

## Architecture (hooks/register.tsx)

Five state atoms feed the band's `ui.render` hook and `dashboard()`, a top-level function hooked for both `Pane` and `Placed`:

| Atom | Written by | Holds |
|---|---|---|
| `stats` | `refresh()` -> `snapshot()` | today's totals and models (each `ModelRow` with requests, output and cache-read tokens); 90 daily rows (by kind); a `sub` `Share` (the subagents' tokens, cost, requests and transcripts) for today, each day and each range, summed per bucket from files under `/subagents/`; a 7x24 `heat` grid; `ranges` for 7/30/90 days (totals, active days, models, `projects` named by the entry's `cwd` basename); 5h & 7d window spend; session totals; last call from transcript; `life` (`lifeOf()`: lifetime totals, best day, longest task, streaks, and the last `LIFE_WEEKS` weeks as `LifeDay` rows) |
| `live` | `refreshLive()` via `$.session.usage()` | rate-limit windows (`five_hour`, `seven_day`, `percentUsed`, `resetsAt`) and context fill. `mergeLimits()` keeps both rows when a reading omits one (it does right after a 5h reset) and shows a window past its reset as 0% / 未开始. The engine has no limits until this session gets an API response, so the last reading is also saved to `$.store` (`limits-1`, shared by all sessions) and a new session starts from it |
| `call` | `turn.step` hook (main loop only) | timing of the latest model call: tokens/s, duration, new vs cached input |
| `collapsed` | strip button | whether the card is hidden |
| `settings` | `loadSettings()` at `session.start`, `changeSettings()` from the pane | `openOnStart` (default off), `showBand`, `range` (7/30/90), `heatMetric`, `stripPeriod` (1/7/30/90: the period of the strip's cost figure, labelled by `STRIP_LABEL`), `plan` (0/20/100/200 USD a month, from `PLANS`: Pro, Max (formerly Max 5x), Ultra (formerly Max 20x); set in the 订阅价值 section, not 设置; with Ultra (`ULTRA`), which has no 5-hour window, `forPlan()` drops the `five_hour` limit row for the band and pane, and the 5h value tile is hidden), `heatGrain` (`hour`: 7 days x 24 h, `day`: a 90-day calendar), `stripItems` (which of tps/ctx/hit/five_hour/seven_day the collapsed strip may show), `hidden` (pane sections from `SECTIONS`), `settingsOpen` (the 设置 fold), `lifeMode` (`day`/`week`/`total`: what the lifetime grid colours). Persisted in `$.store` under `settings-1` (shared by all sessions; the store key stays put when fields are added, since `cleanSettings()` fills defaults); always read through `cleanSettings()` |

**Scanning** (`refresh`): derives `~/.claude` from `$.session.info().transcriptPath`, then reads every `projects/*/*.jsonl` and `<session>/subagents/*.jsonl` (all of them, for the lifetime totals; Claude Code deletes old transcripts, so lifetime means what is still on disk). Only files whose size differs from their stored byte offset are read, newest first, `SCAN_PARALLEL` (6) at a time; a first scan publishes a snapshot every 2 s. A session's `subagents/` folder is listed only when the project listing shows the session folder, and again only while the session's file changes or is under 2 h old (`state.subListed`). Reads are incremental, as text (no base64), in <=4 MiB ranges cut at the last newline; the byte offset comes from `utf8Len()` of the tail, or `bytesThroughLastNl()` re-reads the range's end as bytes when a character was cut (U+FFFD). `scanText()` searches for `"usage"` / `"type":"user"` instead of splitting lines, and `skipSeen()` drops a line whose reply id was already counted before `JSON.parse`. A reply copied with all-zero usage is ignored and not marked seen. Assistant entries are deduped globally by `message.id:requestId` (resumed sessions copy earlier messages) and summed into 10-minute buckets for entries within `HORIZON_DAYS` (90), and into `state.life` (per local date) for every entry; everything but the lifetime section is derived from the buckets. Lines with `"type":"user"` and no `tool_use_id` are typed prompts: `addPrompt()` starts a task per main transcript and `extendTask()` stretches it to the latest reply, ending it after a `TASK_GAP` (30 min) quiet spell; the longest is kept. Module state resets on every hot reload, which triggers a full rescan.

**Triggers**: `session.start` (registers `/tokens` and `/tokens-card`, loads settings, opens the pane only if `openOnStart`, starts a 30 s `$.clock.every`), `turn.complete`, `session.measure` (limits/context only), `turn.step` (call timing).

**Pricing**: `PRICES` is an ordered regex table (more specific model ids first): input/output/cache-read per MTok; cache writes are 1.25x input (5 m) / 2x (1 h, from `cache_creation.ephemeral_1h_input_tokens`); `usage.speed === 'fast'` doubles everything. Unknown models fall back to Opus 5.5 pricing and render with `*`.

**Band (`AbovePrompt`)**: the strip (with the buttons) renders first so it is never pushed out of view; below it, `cardSvg()` draws the whole card as one SVG. With no `width` prop desktop stretches an Svg to the slot, so the card gets an explicit width: the band reports `e.props.bodyColumns`, measured at about 13 px per column on desktop (`COL_PX`); `cardSvg({ width, zoom })` lays the card out at that width (tiles, bars and the limit row spread to fill it). Above `CARD_BASE_W` (640) it also zooms, up to `CARD_MAX_ZOOM`: laid out at width/zoom and drawn larger. Below `CARD_MIN_W` (480) it lays out at 480 and scales down. The Svg gets no `height` prop, so its box follows the drawn card with no blank space. Card height is `CARD_H` (times the zoom); the band has a limited height, so keep it short. The strip is one truncating line: when expanded it shows only 本会话 and the `stripPeriod` cost (今日 by default), and the full metrics line (tok/s, Ctx, Cache, 5h, 7d) appears when collapsed. When the strip is still too wide, `fitStrip()` estimates its width (desktop ~12.6 px per character, CJK ~25, ~260 px for padding and buttons, measured from a screenshot and erring wide; terminal columns) and applies `STRIP_CUTS` in order: Cache, tok/s, countdowns that are not red, Ctx, all countdowns, 7d. The cost goes last. Signal states with color, not extra text (a limit projected to run out before its reset tints its countdown red; the card's header chip carries the time), or the tail gets cut off.

**Card in the conversation (`Placed`)**: `placeCard()` (from `/tokens-card`, `/tokens card` or the pane's 放进对话 button) calls `$.ui.place({ id: 'card-<time>' })`; `dashboard()` draws the row as the pane without its header buttons, settings and plan picker. Only the newest card (`latestCard`, module state) draws in full; older ones draw one line, and after a reload, when `latestCard` is null, every card draws in full. Placed rows are display only: the model never reads them and `--resume` does not bring them back.

**Colors**: one dark palette. `UI` holds the surface, border and tooltip tones and the semantic colors; `COLORS` (per token kind), `HEAT` (6 steps), `ACCENT` (terracotta), `T_FG`/`T_DIM`/`T_LINE`, `MUTED` and `levelColor()`/`levelBorder()` derive from it. Use these constants, not new literals.

**Pane (`Pane`, ids `PANE_IDS`)**: one hook draws `daily-tokens` (the dock), `daily-tokens-full` (opened with `placement: 'full'` by the 全屏 button) and `daily-tokens-mini` (`placement: 'widget'`, the 小窗 button; when `e.props.placement` is `widget` it draws only a glance). A header row holds those buttons and 刷新; then the foldable 设置 section, limit cards with `ringSvg`, today (comparison with yesterday and the 7-day average, tiles, `hourSvg` of today's hours, a ranking of today's models, and `sourceBlock()`: main conversations against subagents via `sourceRows()`), 本周 (the calendar week from Monday: totals, the rolling 7-day limit, comparisons with last week to the same weekday and the 4 weeks before, kind tiles, and `trendSvg` per day with weekday labels via its `labelOf` argument, then the same main/subagent split), 费用估算 tiles (today / 7 / 30 / 90 days), 订阅价值 (its own plan picker; the last 30 days at API prices and each window's spend divided by its percent used, i.e. the value of a full 5h / week / month, as multiples of the plan price), 生涯用量 (`lifeStatsSvg()`: the five figures in one row on desktop/mobile, Text tiles elsewhere; `lifeSvg()` via `lifeChart()`: as many of the 53 weeks as fit with `LIFE_MIN_CELL` (14 px) cells, newest kept, drawn at the pane's own width with no zoom, one-line tooltips only on active cells, dropped if the source would pass 128000 characters), then `heatSvg` (7 days x 24 h) or `calendarSvg` (one cell a day, weeks as columns), per `heatGrain`, a range switch, `trendSvg` (the chosen range, stacked by kind) and `rankSvg` (projects, main/subagent split, models for that range). Each section is skipped when its key is in `hidden`. Every Svg gets `height={drawnH()}` (or the `h` from `rankCharts()`), so its box keeps its size while a new source loads rather than collapsing and moving what is below it. Every chart goes through `fitChart(width, W => ...)`: it lays the chart out at width/zoom and draws it zoom times larger (from `CHART_BASE_W`, up to `CHART_MAX_ZOOM`), but stops zooming where the chart would pass `SVG_MAX_H`, because the desktop pane shrinks an Svg drawn taller than about 230 px (measured, not documented) to fit, keeping its aspect. For the same reason `rankCharts()` splits a ranking into Svgs of `RANK_CHUNK` rows. Tooltip sizes live in `TIP`; a chart must be at least `tipHeight(rows, note)` tall, since a tooltip cannot leave its frame. These charts are `isInteractive` Svgs with their own tooltips (no `<title>`): each hover target `#hN` has a tooltip group `#tN` in a top layer, shown by `svg:has(#hN:hover) #tN`. A target with child shapes must be a `<g>`, or hovering a child does not hover it. Tooltip markup is styled by CSS class to stay small: an Svg source is capped at 131072 characters, and the heat map can carry 168 tooltips. Limit projections (`outlook()`) extrapolate the average rate since the window started (`resetsAt` minus 5 h / 7 d).

## Tests

`hooks/render.test.tsx` mounts the band and pane on several surfaces with seeded state: a `state.get` hook returns `{ value: { shape, value }, version }` keyed by atom key, so the seeded shape tags must match the atoms'. Text inside an Svg is not findable, so assertions target `Text` nodes (the strip, the terminal fallback, pane section titles). The `session.start` tests fire it with `$.session.start({ source, cwd })` and stub what it calls (`store.get`, `command.register`, `clock.every`, `session.usage`, `session.info`, `state.set` answering `{ isSet: true, version }`). Fire-and-forget refreshes end in `.catch(() => {})`, or they reject after a test ends and fail the file.
