#!/usr/bin/env node
/**
 * Claude Code UserPromptSubmit hook.
 *
 * Maintains one Markdown file per session under <cwd>/.claude-sessions/
 * named "<YYYY-MM-DD> <subject>.md", where <subject> is slugified from the
 * first real prompt of the session.
 *
 * Per turn:
 *  - Auto-creates <cwd>/.claude-sessions/ on first prompt of any project.
 *  - Detects /clear and resets state so the next real prompt starts a new file.
 *  - Skips slash commands / meta-content (same predicate as import-claude-sessions.mjs).
 *  - Appends "## HH:MM - User\n\n<prompt>\n\n" to the session's log.
 *  - Echoes instructions to stdout telling the assistant to emit
 *    <prompt-summary> + (conditionally) <simplify-summary> blocks. The Stop
 *    hook extracts those.
 *
 * Errors never break the session: anything unexpected logs to stderr and
 * exits 0.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DESC_MAX = 60;

function slugify(s) {
  return s
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/[^\p{L}\p{N}\s\-_.]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DESC_MAX)
    .trim();
}

function isSkippableUserContent(s) {
  if (typeof s !== 'string') return true;
  const trimmed = s.trimStart();
  return (
    trimmed.startsWith('<command-name>') ||
    trimmed.startsWith('<local-command-caveat>') ||
    trimmed.startsWith('<system-reminder>') ||
    trimmed.startsWith('<command-stdout>') ||
    trimmed.startsWith('<command-message>') ||
    trimmed.startsWith('<bash-input>') ||
    trimmed.startsWith('<bash-stdout>') ||
    trimmed.startsWith('<bash-stderr>') ||
    trimmed.startsWith('Caveat: The messages below') ||
    trimmed === ''
  );
}

function stripSystemReminders(s) {
  if (typeof s !== 'string') return s;
  return s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtDate(d) {
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

function fmtTime(d) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Filename for a session that started on `created` and last touched at `now`.
// Same day        -> "2026.05.24 <subject>.md"
// Same year+month -> "2026.05.24-26 <subject>.md"
// Same year       -> "2026.05.31-06.02 <subject>.md"
// Different year  -> "2026.12.30-2027.01.02 <subject>.md"
function computeFilename(created, now, subject) {
  const cy = created.getFullYear();
  const cm = created.getMonth() + 1;
  const cd = created.getDate();
  const ny = now.getFullYear();
  const nm = now.getMonth() + 1;
  const nd = now.getDate();

  const start = `${cy}.${pad(cm)}.${pad(cd)}`;
  if (cy === ny && cm === nm && cd === nd) return `${start} ${subject}.md`;

  let end;
  if (cy === ny && cm === nm) end = pad(nd);
  else if (cy === ny) end = `${pad(nm)}.${pad(nd)}`;
  else end = `${ny}.${pad(nm)}.${pad(nd)}`;

  return `${start}-${end} ${subject}.md`;
}

async function readStdin() {
  return await new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (buf += chunk));
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', reject);
  });
}

const SUMMARY_INSTRUCTION = [
  '<system-reminder>',
  'Daily log: at the very end of your final visible reply this turn, include a `<prompt-summary>` block summarizing what you did in <=10 lines (bullet form preferred). Example:',
  '<prompt-summary>',
  '- Did X',
  '- Found Y',
  '</prompt-summary>',
  '',
  'If a Stop hook then triggers code-simplifier and you actually run it, at the very end of your follow-up reply also include a `<simplify-summary>` block (same <=10-line bullet format) recapping what simplify changed. Skip the simplify block if simplify was not run.',
  '</system-reminder>',
].join('\n');

async function main() {
  const raw = await readStdin();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.exit(0);
  }

  const cwd = payload.cwd || process.cwd();
  const sessionId = payload.session_id;
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';

  if (!sessionId) process.exit(0);

  const sessionsDir = join(cwd, '.claude-sessions');
  const stateDir = join(sessionsDir, '.state');
  const statePath = join(stateDir, `${sessionId}.json`);

  // /clear detection: reset state so the next real prompt opens a new file.
  if (/<command-name>\s*\/clear\s*<\/command-name>/.test(prompt)) {
    rmSync(statePath, { force: true });
    process.exit(0);
  }

  // Skip slash commands / meta — but only after /clear detection above.
  if (isSkippableUserContent(prompt)) process.exit(0);

  const cleanedPrompt = stripSystemReminders(prompt);
  if (!cleanedPrompt) process.exit(0);

  const now = new Date();
  const dateStr = fmtDate(now);
  const timeStr = fmtTime(now);

  mkdirSync(stateDir, { recursive: true });

  let logFile;
  let state;
  if (existsSync(statePath)) {
    try {
      state = JSON.parse(readFileSync(statePath, 'utf8'));
      if (state?.file) logFile = state.file;
    } catch {
      // corrupt state - fall through to recreate
    }
  }

  if (logFile && state?.createdAt && state?.subject) {
    // Existing session: re-derive the canonical filename and rename if the
    // date range has grown since last turn (session crossed midnight).
    const created = new Date(state.createdAt);
    let desired = computeFilename(created, now, state.subject);
    if (desired !== logFile) {
      if (existsSync(join(sessionsDir, desired))) {
        // Vanishingly unlikely, but stay safe.
        desired = desired.replace(/\.md$/, ` (${sessionId.slice(0, 6)}).md`);
      }
      try {
        renameSync(join(sessionsDir, logFile), join(sessionsDir, desired));
        logFile = desired;
        writeFileSync(
          statePath,
          JSON.stringify({ ...state, file: logFile }, null, 2),
          'utf8',
        );
      } catch (err) {
        // If rename fails, keep the old name -- data integrity beats cosmetics.
        process.stderr.write(`log-prompt: rename failed: ${err?.message}\n`);
      }
    }
  }

  if (!logFile) {
    const subject = slugify(cleanedPrompt) || `session-${sessionId.slice(0, 6)}`;

    let candidate = computeFilename(now, now, subject);
    if (existsSync(join(sessionsDir, candidate))) {
      candidate = candidate.replace(/\.md$/, ` (${sessionId.slice(0, 6)}).md`);
    }
    logFile = candidate;
    const candidatePath = join(sessionsDir, candidate);

    const header =
      `# ${subject}\n\n` +
      `- **Session**: ${sessionId}\n` +
      `- **Date**: ${dateStr} ${timeStr}\n\n` +
      `---\n\n`;
    writeFileSync(candidatePath, header, 'utf8');

    writeFileSync(
      statePath,
      JSON.stringify({ file: logFile, subject, createdAt: now.toISOString() }, null, 2),
      'utf8',
    );
  }

  appendFileSync(
    join(sessionsDir, logFile),
    `## ${timeStr} - User\n\n${cleanedPrompt}\n\n`,
    'utf8',
  );

  process.stdout.write(SUMMARY_INSTRUCTION);
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(`log-prompt hook error: ${err?.stack || err}\n`);
  process.exit(0);
});
