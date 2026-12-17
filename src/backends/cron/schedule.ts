import { scheduleOf } from '../../job.js';
import type { Job } from '../../job.js';

const fields = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

function validAtom(atom: string, [min, max]: readonly [number, number]): boolean {
  if (/^\d+$/.test(atom)) return Number(atom) >= min && Number(atom) <= max;

  // Steps apply to a wildcard or a range, never a lone number or another step.
  const match = /^(?:\*|(\d+)-(\d+))(?:\/(\d+))?$/.exec(atom);
  if (!match) return false;
  const [, from = min, to = max, step = 1] = match;
  return (
    Number(from) >= min &&
    Number(from) <= Number(to) &&
    Number(to) <= max &&
    Number(step) >= 1 &&
    Number(step) <= max
  );
}

export function cronExpression(job: Pick<Job, 'schedule'>): string {
  const schedule = scheduleOf(job);
  if (schedule.kind === 'daily') return `${schedule.minute} ${schedule.hour} * * *`;
  if (schedule.kind === 'cron') {
    const parts = schedule.expression.split(' ');
    if (!parts.every((part, i) => part.split(',').every((atom) => validAtom(atom, fields[i])))) {
      throw new Error(`Invalid five-field cron expression: ${schedule.expression}`);
    }
    return schedule.expression;
  }

  // Cron steps restart at each clock boundary. For example, */7 isn't every 7 minutes.
  const minutes = schedule.seconds / 60;
  const hours = minutes / 60;
  if (hours === 24) return '0 0 * * *';
  if (Number.isInteger(hours) && 24 % hours === 0) {
    return hours === 1 ? '0 * * * *' : `0 */${hours} * * *`;
  }
  if (Number.isInteger(minutes) && 60 % minutes === 0) {
    return minutes === 1 ? '* * * * *' : `*/${minutes} * * * *`;
  }
  throw new Error('Cron requires whole minutes dividing 60, whole hours dividing 24, or 1d.');
}
