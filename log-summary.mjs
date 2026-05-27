#!/usr/bin/env node
/**
 * Claude Code Stop hook.
 *
 * Extracts the last <prompt-summary> or <simplify-summary> block from the
 * most recent assistant message in the transcript and appends it to the
 * session's log file under <cwd>/.claude-sessions/.
 *
 *   stop_hook_active === false -> tag "prompt-summary", heading "Summary"
 *   stop_hook_active === true  -> tag "simplify-summary", heading "Simplify"
 *
 * The "true" branch fires after a prior hook (e.g. the user-level simplify
 * Stop hook) blocked the first Stop. If the corresponding tag is missing,
 * nothing is appended -- graceful degradation.
 *
 * Errors never break the session: exits 0 on anything unexpected.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtTime(d) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

function findLastAssistantText(transcriptPath) {
  const text = readFileSync(transcriptPath, 'utf8');
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.type !== 'assistant' || rec.isSidechain) continue;
    const blocks = rec?.message?.content;
    if (!Array.isArray(blocks)) continue;
    const parts = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text);
    if (parts.length) return parts.join('\n\n');
  }
  return '';
}

function extractLastTag(text, tag) {
  // Scan from the end: find the last </tag>, then the nearest preceding <tag>.
  // A naive global non-greedy regex would start from the first <tag> mention
  // anywhere in the reply (including backtick-wrapped references in body
  // prose), and grab everything through the single real closing tag.
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const closeIdx = text.lastIndexOf(close);
  if (closeIdx < 0) return null;
  const openIdx = text.lastIndexOf(open, closeIdx - 1);
  if (openIdx < 0) return null;
  return text.slice(openIdx + open.length, closeIdx).trim();
}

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
  const transcriptPath = payload.transcript_path;
  const stopActive = payload.stop_hook_active === true;

  if (!sessionId || !transcriptPath || !existsSync(transcriptPath)) process.exit(0);

  const sessionsDir = join(cwd, '.claude-sessions');
  const statePath = join(sessionsDir, '.state', `${sessionId}.json`);
  if (!existsSync(statePath)) process.exit(0);

  let state;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    process.exit(0);
  }
  if (!state?.file) process.exit(0);

  const logPath = join(sessionsDir, state.file);
  if (!existsSync(logPath)) process.exit(0);

  const tag = stopActive ? 'simplify-summary' : 'prompt-summary';
  const heading = stopActive ? 'Simplify' : 'Summary';

  const assistantText = findLastAssistantText(transcriptPath);
  if (!assistantText) process.exit(0);

  const body = extractLastTag(assistantText, tag);
  if (!body) process.exit(0);

  const timeStr = fmtTime(new Date());
  appendFileSync(logPath, `## ${timeStr} - ${heading}\n\n${body}\n\n`, 'utf8');
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(`log-summary hook error: ${err?.stack || err}\n`);
  process.exit(0);
});
