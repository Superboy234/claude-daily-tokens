# claude-daily-tokens

A Claude Code mod that shows your usage at a glance, right above the prompt:

- **5-hour and weekly limits**: the percentages and reset times Claude Code itself reports, a countdown, and a warning when the current pace would run a window out before it resets.
- **Latest call**: output speed (tokens/s), end-to-end time, context window fill, and cache hit rate for the call and the session.
- **Today, the last week, month and 3 months**: token usage across every local session (subagents included), priced at Anthropic's API list prices as an "API-equivalent" estimate. This is not what a subscription is charged.

The band above the prompt has a card plus a one-line status strip (**收起** collapses it to the strip). **详情** (or `/tokens`) opens a side pane with limit gauges, today's totals (compared with yesterday and the past week, by hour, by model, and main conversations against subagents), this calendar week from Monday (compared with last week to the same day and the 4 weeks before, with a per-day chart), cost estimates for today / 1 week / 1 month / 3 months, a subscription value estimate (pick Pro / Max / Ultra there to see usage at API prices as a multiple of the plan's price; Ultra has no 5-hour limit, so its 5h gauge and value tile are hidden), lifetime usage (total tokens, the busiest day, the longest task, the longest and current streaks, and an activity grid of up to 53 weeks (as many as fit the width) by day, week or running total; it counts only the transcripts still on this machine), a heat map (7 days by hour, or 3 months by day), and, for the chosen range, a daily cost trend stacked by token kind plus rankings by project, by source (main conversations or subagents) and by model. Hover any cell, bar or row for details. The pane's 设置 section sets whether the pane opens when a session starts (off by default), whether the card above the prompt shows, which items the strip shows, which pane sections show, the default range, the heat map's measure and which period the strip's cost covers (today, 1 week, 1 month or 3 months); settings are shared by all sessions. On a narrow window the strip drops its minor items (cache, speed, countdowns) before the cost. The pane's 全屏 button opens it over the whole window and 小窗 as a small widget. `/tokens-card` (or `/tokens card`, or the pane's 放进对话 button) places a live usage card in the conversation itself. The UI text is in Chinese.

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
