import { closeSync, openSync, readSync, readdirSync, fstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Read a bounded tail of this run's rollout. Codex's turn.completed event
// can aggregate multiple model calls, so it cannot measure the current window.
export function codexContext(
  thread: string,
  started: Date,
  base = process.env.CODEX_HOME || join(homedir(), '.codex'),
): string | undefined {
  if (!/^[a-f\d-]{36}$/i.test(thread)) return;
  const localDay = [
    started.getFullYear(),
    String(started.getMonth() + 1).padStart(2, '0'),
    String(started.getDate()).padStart(2, '0'),
  ].join('-');
  for (const day of new Set([localDay, started.toISOString().slice(0, 10)])) {
    const dir = join(base, 'sessions', ...day.split('-'));
    let fd;
    try {
      const file = readdirSync(dir).find(
        (n) => n.startsWith('rollout-') && n.endsWith('-' + thread + '.jsonl'),
      );
      if (!file) continue;
      fd = openSync(join(dir, file), 'r');
      const size = fstatSync(fd).size,
        length = Math.min(size, 512 * 1024),
        buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      for (const line of buf.toString('utf8').split('\n').reverse()) {
        if (!line.includes('"token_count"')) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        const info = e.payload?.info,
          used = info?.last_token_usage?.total_tokens;
        if (
          e.payload?.type === 'token_count' &&
          Number.isFinite(used) &&
          info.model_context_window > 0
        )
          return (
            used.toLocaleString('en-US') +
            ' / ' +
            Number(info.model_context_window).toLocaleString('en-US') +
            ' tokens'
          );
      }
    } catch {
      /* The CLI may disable session storage or rotate the file. */
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
