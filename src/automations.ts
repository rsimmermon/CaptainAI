import { randomUUID } from 'node:crypto';
import type { Office, Task } from './office';

export const triggers = [
  'context',
  'pressure',
  'switch',
  'heartbeat',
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
  QuietMinutes?: number;
  CompactOnFire?: boolean;
  SmallPercent?: number;
  LargePercent?: number;
  Action: 'review' | 'notify' | 'compact' | 'clear';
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
  if (['interval', 'context', 'pressure', 'heartbeat'].includes(r.When)) return after + r.Minutes * minute;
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
    Action: input.Action ?? 'review',
    ...(['context', 'pressure'].includes(input.When!) && {
      SmallPercent: Number(input.SmallPercent ?? (input.When === 'pressure' ? 90 : 50)),
      LargePercent: Number(input.LargePercent ?? (input.When === 'pressure' ? 80 : 30)),
    }),
    ...(input.When === 'heartbeat' && { QuietMinutes: Number(input.QuietMinutes ?? 5) }),
    ...(['weekly', 'interval'].includes(input.When!) && { CompactOnFire: input.CompactOnFire === true }),
    Preferred: str(input.Preferred),
    Next: 0,
    Seen: {},
    History: old?.History ?? [],
  };
  if (!['notify', 'review', 'compact', 'clear'].includes(input.Action ?? 'review'))
    throw Error('Choose a valid action.');
  if ((r.When === 'context') !== (r.Action === 'compact'))
    throw Error('Context maintenance requires the compact action and context trigger.');
  if (['pressure', 'switch'].includes(r.When) !== (r.Action === 'clear'))
    throw Error('Choose the clear session action for a session reset.');
  if (r.When === 'heartbeat' && (r.Action !== 'review' || !Number.isInteger(r.QuietMinutes) || r.QuietMinutes! < 1 || r.QuietMinutes! > 525600))
    throw Error('Heartbeat requires an orchestrator review and a positive quiet period in minutes.');
  if (['context','pressure'].includes(r.When)) {
    if ([r.SmallPercent!, r.LargePercent!].some(p => !Number.isInteger(p) || p < (r.When === 'pressure' ? 1 : 0) || p > 100))
      throw Error(r.When === 'pressure' ? 'Enter context percentages from 1 to 100.' : 'Enter context percentages from 0 to 100.');
    if (r.Preferred || r.Status || r.ChangedFiles) throw Error('Context maintenance targets agent sessions.');
  }
  if (!r.Name || (!r.Message && r.Action !== 'clear')) throw Error('Enter a rule name and action message.');
  if (
    ['interval', 'blocked', 'context', 'pressure', 'heartbeat', 'switch'].includes(r.When) &&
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
  if ((r.Agent || r.Status) && ['interval', 'weekly', 'heartbeat'].includes(r.When))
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

export function seedOfficeRules(o: Office) {
  if (o.ContextRuleSeeded && o.OfficeRulesSeeded) return false;
  if (!o.ContextRuleSeeded) o.Automations.push(makeRule(o, {
    Name: 'Compact agent context', When: 'context', Action: 'compact', Enabled: true,
    Minutes: 40, Message: 'Preserve decisions, unfinished work, and the next step.',
  }));
  if (!o.OfficeRulesSeeded) {
    o.Automations.push(
      makeRule(o, { Name: 'Office heartbeat', When: 'heartbeat', Minutes: 2, QuietMinutes: 5,
        Action: 'review', Message: 'Review outstanding work and blockers. Assign a next step where the board needs one.' }),
      makeRule(o, { Name: 'Clear a full session', When: 'pressure', Minutes: 120, Action: 'clear' }),
      makeRule(o, { Name: 'Clear on task switch', When: 'switch', Minutes: 60, Action: 'clear' }),
    );
  }
  o.OfficeRulesSeeded = true;
  o.ContextRuleSeeded = true;
  return true;
}

export function contextTrigger(rule: Rule, usage: string | undefined, model: string) {
  const match = usage?.replaceAll(',', '').match(/^(\d+)(?: \/ (\d+))? tokens$/);
  if (!match) return 'timer';
  const window = Number(match[2]) || (/1m/i.test(model) ? 1_000_000 : 200_000);
  const percent = window >= 500_000 ? rule.LargePercent ?? 30 : rule.SmallPercent ?? 50;
  if (!percent) return 'timer';
  return Number(match[1]) >= Math.round(window * percent / 100) ? 'turn' : 'below';
}
