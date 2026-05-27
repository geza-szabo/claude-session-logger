# Claude Code session logger

Two small hooks that save every Claude Code session to a Markdown file.

For each prompt you send, the log file contains:
- the prompt itself
- a short summary (max 10 lines) of what Claude did in reply

One Markdown file per session, named `<date> <subject>.md`, where the subject is taken from the first prompt of the session. When you run `/clear`, the next prompt starts a fresh file.

If a session runs across midnight, the filename grows into a date range. Examples:

- One day: `2026.05.24 my-subject.md`
- Two days, same month: `2026.05.24-25 my-subject.md`
- Across a month boundary: `2026.05.31-06.02 my-subject.md`
- Across a year boundary: `2026.12.30-2027.01.02 my-subject.md`

## Example log

```md
# add a search filter to the users table

- **Session**: 9f1c8a2b-...
- **Date**: 2026.05.23 10:42

---

## 10:42 - User

add a search filter to the users table

## 10:43 - Summary

- Added a text input above the users table
- Wired it to a signal that filters the rows
- Updated the column header alignment to match the new layout
```

## How it works

There are two hook scripts. Each one is plain Node, no dependencies.

`log-prompt.mjs` runs on the `UserPromptSubmit` event:
1. It writes `## HH:MM - User` plus your prompt to the log file.
2. It adds a hidden instruction to your prompt: "at the end of your reply, include a `<prompt-summary>` block with a short summary".

`log-summary.mjs` runs on the `Stop` event:
1. It reads the transcript.
2. It pulls out the `<prompt-summary>` block from Claude's reply.
3. It appends that block as `## HH:MM - Summary` to the same log file.

A small piece of state is stored in `.claude-sessions/.state/<session-id>.json` so the second prompt in a session writes to the same file as the first.

## Install

1. Copy `log-prompt.mjs` and `log-summary.mjs` to `~/.claude/hooks/`.
2. Open your `~/.claude/settings.json` and add the `hooks` block from `settings-snippet.json`. If you already have a `hooks` block, merge the entries in.
3. Replace `<HOME>` in the paths with your actual home directory. On Windows that is something like `C:/Users/YourName`. On macOS or Linux, something like `/Users/yourname` or `/home/yourname`.
4. (Optional) If your project is a git repo and you do not want the state files committed, add `.claude-sessions/` (which contains a `.state/` subfolder used for bookkeeping) to `.gitignore`.

Restart Claude Code. The next prompt you send creates a `.claude-sessions/` folder in the current working directory and starts writing to it.

## Coexists with other Stop hooks

If you already have another `Stop` hook (for example, one that triggers an auto code review after each turn), this logger plays well with it.

The Stop hook here looks at the `stop_hook_active` flag:
- `false` (first stop of the turn) → it reads `<prompt-summary>` and writes a `## HH:MM - Summary` section.
- `true` (second stop, after another hook blocked the first one and your code review ran) → it reads `<simplify-summary>` and writes a `## HH:MM - Simplify` section.

If you do not want the simplify part, just remove the second instruction from the `SUMMARY_INSTRUCTION` constant near the top of `log-prompt.mjs`.

## Notes and limits

- The model writes the summary inside `<prompt-summary>` tags as part of its normal reply. The hook reads those tags. If the model forgets, no summary is written that turn. This is rare in practice.
- The `<prompt-summary>` block is visible in the chat. You can ignore it; it lands at the end of the reply.
- The hook never blocks the session. Any error is logged to stderr and the script exits 0.
- The state file lives at `.claude-sessions/.state/<session-id>.json`. You can delete the whole `.state/` folder any time; the next prompt creates a new state and a new log file.
- The folder name starts with a dot on purpose: most editors and file browsers hide dot-folders by default, and Git tooling treats them as "tool data" automatically. If you want the logs visible in your file tree, rename or symlink to `claude-sessions/`.

## License

Public domain. Use, change, share. No attribution needed.
