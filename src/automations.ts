import { randomUUID } from 'node:crypto';
import type { Office, Task } from './office';

export const triggers = [
  'interval',
  'weekly',
  'prompt',
  'turn',
  'report',
  'failure',
  'done',
  'blocked',
] as const;
export type Trigger = (typeof triggers)[number];
export interface Rule {
  ID: string;
  Name: string;
  Enabled: boolean;
  When: Trigger;
  Minutes: number;
  Days: number[];
  Time: string;
  Zone: string;
  Agent: string;
  Status: string;
  NoQuestion: boolean;
  NoOpenTitle: string;
  ChangedFiles: boolean;
  Action: 'review' | 'notify';
  Message: string;
  Preferred: string;
  Next: number;
  Seen: Record<string, number>;
  History: RecordEntry[];
}
interface RecordEntry {
  ID: string;
  Finished?: number;
  At: number;
  Due?: number;
  TaskID?: string;
  AgentID?: string;
  Outcome: string;
  Detail: string;
}
export interface Signal {
  when: Trigger;
  agent?: string;
  task?: Task;
  files?: string[];
  detail?: string;
  due?: number;
}
const minute = 60000;
const day = 1440 * minute;
export function nextTime(r: Rule, after: number): number {
  if (r.When === 'interval') return after + r.Minutes * minute;
  if (r.When !== 'weekly') return 0;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: r.Zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  function localStamp(ts: number) {
    const parts = Object.fromEntries(fmt.formatToParts(ts).map((p) => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  }
  const midnight = Math.floor(localStamp(after) / day) * day;
  const [h, m] = r.Time.split(':').map(Number);
  for (let n = 0; n <= 14; n++) {
    const wall = midnight + n * day + (60 * h + m) * minute;
    if (!r.Days.includes(new Date(wall).getUTCDay())) continue;
    // Try both offsets around a clock change. Skip nonexistent local times and
    // choose only the first occurrence of a repeated wall-clock minute.
    const offsets = [wall - day, wall + day].map((t) => localStamp(t) - t);
    const candidates = offsets.map((o) => wall - o).filter((t) => localStamp(t) === wall);
    const first = Math.min(...candidates);
    if (Number.isFinite(first) && first > after) return first;
  }
  throw Error('Could not find the next weekly occurrence.');
}
export function makeRule(o: Office, input: Partial<Rule>, old?: Rule, now = Date.now()): Rule {
  if (!input || !triggers.includes(input.When!)) throw Error('Choose a trigger.');
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const r: Rule = {
    ID: old?.ID ?? randomUUID(),
    Name: str(input.Name),
    Message: str(input.Message),
    Enabled: input.Enabled === true,
    When: input.When!,
    Minutes: Number(input.Minutes ?? 60),
    Days: Array.isArray(input.Days) ? [...new Set(input.Days)].sort() : [],
    Time: str(input.Time) || '09:00',
    Zone: str(input.Zone) || 'UTC',
    Agent: str(input.Agent),
    Status: str(input.Status),
    NoQuestion: input.NoQuestion === true,
    NoOpenTitle: str(input.NoOpenTitle),
    ChangedFiles: input.ChangedFiles === true,
    Action: input.Action === 'notify' ? 'notify' : 'review',
    Preferred: str(input.Preferred),
    Next: 0,
    Seen: {},
    History: old?.History ?? [],
  };
  if (!['notify', 'review'].includes(input.Action ?? 'review'))
    throw Error('Choose a valid action.');
  if (!r.Name || !r.Message) throw Error('Enter a rule name and action message.');
  if (
    ['interval', 'blocked'].includes(r.When) &&
    (!Number.isInteger(r.Minutes) || r.Minutes < 1 || r.Minutes > 525600)
  )
    throw Error('Choose a duration between 1 and 525600 minutes.');
  if (r.When === 'weekly') {
    if (
      !r.Days.length ||
      r.Days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.Time)
    )
      throw Error('Select weekdays and a valid time.');
    try {
      new Intl.DateTimeFormat('en', { timeZone: r.Zone });
    } catch {
      throw Error('Enter a valid time zone, such as America/Chicago.');
    }
  }
  if ((r.Agent || r.Status) && ['interval', 'weekly'].includes(r.When))
    throw Error('Scheduled rules have no triggering agent or task.');
  for (const id of [r.Agent, r.Preferred])
    if (id && !o.Agents.some((a) => a.ID === id)) throw Error('Choose a current office agent.');
  if (r.Status && !['To-Do', 'In-Progress', 'Blocked', 'Needs-Input', 'Done'].includes(r.Status))
    throw Error('Choose a valid task status.');
  if (r.ChangedFiles && r.When !== 'report') throw Error('Changed files requires a worker report.');
  const same =
    old &&
    old.When === r.When &&
    old.Minutes === r.Minutes &&
    old.Time === r.Time &&
    old.Zone === r.Zone &&
    String(old.Days) === String(r.Days);
  if (same && old.Enabled && r.Enabled) {
    r.Next = old.Next;
    r.Seen = old.Seen;
  } else if (r.Enabled) r.Next = nextTime(r, now);
  return r;
}
export function skipReason(o: Office, r: Rule, s: Signal) {
  if (r.Agent && r.Agent !== s.agent) return 'Triggering agent does not match.';
  if (r.Status && r.Status !== s.task?.Status) return 'Task status does not match.';
  if (r.Preferred && !o.Agents.some((a) => a.ID === r.Preferred))
    return 'Preferred agent is no longer in this office.';
  if (
    r.NoQuestion &&
    o.Questions.some(
      (q) => ['review', 'open'].includes(q.State) && (!s.task || s.task.ID === q.TaskID),
    )
  )
    return 'A question is already pending.';
  if (
    r.NoOpenTitle &&
    o.Tasks.some(
      (t) => t.Status !== 'Done' && t.Title.toLowerCase().includes(r.NoOpenTitle.toLowerCase()),
    )
  )
    return 'An open task matches “' + r.NoOpenTitle + '”.';
  if (r.ChangedFiles && !s.files?.length) return 'No changed files reported.';
  return '';
}
export function record(r: Rule, s: Signal, outcome: string, detail: string, now: number) {
  const entry: RecordEntry = {
    ID: randomUUID(),
    At: now,
    Due: s.due,
    AgentID: s.agent,
    TaskID: s.task?.ID,
    Outcome: outcome,
    Detail: detail,
  };
  r.History.unshift(entry);
  r.History.length = Math.min(r.History.length, 100);
  return entry.ID;
}
