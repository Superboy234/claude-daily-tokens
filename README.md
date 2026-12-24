<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.webp">
  <img src="docs/media/hero-light.webp" width="100%" alt="Illustration: the mod's own limit ring set into a five-hour clock dial. The solid arc is the share of the limit used, the pale arc is where the current pace ends, and the added clock hand is the time. Sample data.">
</picture>

<sub>Illustration with sample data. The ring is in the details pane (<b>详情</b> or <code>/tokens</code>); the dial and hand are not part of the mod.</sub>

# claude-daily-tokens

A Claude Code mod that shows your usage at a glance, right above the prompt:

- **5-hour and weekly limits**: the percentages and reset times Claude Code itself reports, a countdown, and a warning when the current pace would run a window out before it resets.
- **Latest call**: output speed (tokens/s), end-to-end time, context window fill, and cache hit rate for the call and the session.
- **Today, the last week, month and 3 months**: token usage across every local session (subagents included), priced at Anthropic's API list prices as an "API-equivalent" estimate. This is not what a subscription is charged.

<a href="docs/media/promo.mp4"><img src="docs/media/promo-preview.webp" width="100%" alt="Preview of the film: a clock hand goes round a five-hour dial while the usage arc grows, passes the hand and the pale arc closes the ring. In the full film, the five hours then become cells of a heat map, then seven days, then 53 weeks. Today's cell opens into the usage card above a prompt, and the card's 5-hour bar bends into the ring. Sample data."></a>

<sub>Click for the full film with sound. Sample data; the dial, hand and prompt box are illustration.</sub>

The band above the prompt has a card plus a one-line status strip (**收起** collapses it to the strip). **详情** (or `/tokens`) opens a side pane with limit gauges, today's totals (compared with yesterday and the past week, by hour, by model, and main conversations against subagents), this calendar week from Monday (compared with last week to the same day and the 4 weeks before, with a per-day chart), cost estimates for today / 1 week / 1 month / 3 months, a subscription value estimate (pick Pro / Max / Ultra there to see usage at API prices as a multiple of the plan's price; Ultra has no 5-hour limit, so its 5h gauge and value tile are hidden), lifetime usage (total tokens, the busiest day, the longest task, the longest and current streaks, and an activity grid of up to 53 weeks (as many as fit the width) by day, week or running total; it counts only the transcripts still on this machine), a heat map (7 days by hour, or 3 months by day), and, for the chosen range, a daily cost trend stacked by token kind plus rankings by project, by source (main conversations or subagents) and by model. Hover any cell, bar or row for details. The pane's 设置 section sets whether the pane opens when a session starts (off by default), whether the card above the prompt shows, which items the strip shows, the default range, the heat map's measure and which period the strip's cost covers (today, 1 week, 1 month or 3 months); settings are shared by all sessions. On a narrow window the strip drops its minor items (cache, speed, countdowns) before the cost. The pane's 全屏 button opens it over the whole window and 小窗 as a small widget; a pane left open comes back when its session is started again. With many sessions open, one of them reads the folders for all, so figures from other sessions can be a minute or two old (up to 5 in a session unused for 10 minutes) until 刷新. `/tokens-card` (or `/tokens card`, or the pane's 放进对话 button) places a live usage card in the conversation itself. The UI text is in Chinese.

**Layout.** The pane has pages (概览, 明细, 费用, 历史, 全部) and a 设置 page of its own. 设置 has tabs of its own (通用, 提醒, 卡片, 状态条, 样式, 布局). 设置 › 布局 applies a ready-made layout to the pane: 默认 (everything), 极简 (limits, context, today), 费用优先 (value and costs first) or 性能优先 (calls and context first). The list under it shows, hides and moves each section up or down; a page also ends with a button for each section hidden from it. 额度样式 draws the limits as rings, ten cells or one line each, and 卡片样式 swaps the card above the prompt for a slim one about a quarter as tall.

**Text effects.** The big figures have a gradient and a soft glow, and a band of light sweeps over a figure once when it changes. 设置 › 样式 › 文字特效 turns the motion or all of it off. The terminal and VS Code show plain text.

**Calls and context.** The pane's 调用明细 section lists this session's model calls: time to first token, output speed, duration, new vs cached input, cache hit and cost per call, with a chart of the cache hit that names the cost of each call that missed, and filters for slow first tokens (over 8 s) and low cache hits (under 50%). 上下文组成 breaks the context window down by category, as `/context` does (a local estimate, no request), and says how long the prompt cache stays warm. The rankings also split usage by client (desktop app, CLI, VS Code / JetBrains, SDK), read from each transcript entry's `entrypoint`.

**Reminders.** When a 5-hour or weekly window passes one of the thresholds picked in 设置 (80% and 95% by default), a toast says so once per window, across all sessions; turn on 系统通知 to also get a native notification. A context window over 90% gets a toast too.

**Text queries and export.** `/tokens quota`, `today`, `week`, `month`, `projects`, `clients` and `calls` answer as text, computed locally: no model request reads them and they use no quota. `/tokens report` (or 设置 › 通用 › 导出 › 复制报告) copies a Markdown report (limits, today, this week, what the plan is worth, rankings, records) and saves it to `~/Downloads`; `/tokens csv` (导出 CSV, in the same place) saves the last 90 days, one row a day. `/tokens help` lists them all.

**Where it shows.** Besides the band and the pane, 设置 › 通用 › 其他显示位置 turns on:

| | Terminal (CLI) | Desktop app | VS Code / JetBrains |
|---|---|---|---|
| Band above the prompt | text card | drawn card | text card |
| Pane, full screen, widget | yes | yes | yes |
| CLI 状态栏: a 24-bit coloured line under your own status line | yes | | |
| 输入框旁胶囊: a small 5h / 7d / context meter right of the prompt | fullscreen layout | Code tab | |
| 右键菜单: place a card, copy the report, open the pane | | yes | |
| 固定状态行: a pinned one-line summary (off by default) | yes | yes | yes |

Limits appear only on a Claude subscription, after the first reply in a session.

## Install

At the prompt of a terminal session:

```
/plugin install daily-tokens --marketplace Superboy234/claude-daily-tokens
```

Answer `y` to add the marketplace, then pick a scope (the user scope makes it load in every session).

From a shell:

```
claude plugin install daily-tokens --marketplace Superboy234/claude-daily-tokens
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `Superboy234/claude-daily-tokens`, then **Add plugin**.

## How costs are estimated

Each assistant message in `~/.claude/projects/**/*.jsonl` is priced by its model at API list prices (USD per million tokens). Cache writes cost 1.25× input for a 5-minute TTL and 2× for 1 hour; fast mode costs 2×. A model the table does not know is priced as Opus 5.5 and marked `*`. Messages repeated across resumed sessions are counted once.

## License

MIT
