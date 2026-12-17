import { describe, expect, it } from 'vitest';
import { cronExpression } from '../../../backends/cron/schedule.js';

describe('Linux cron schedules', () => {
  it.each([
    ['60s', '* * * * *'],
    ['1m', '* * * * *'],
    ['5m', '*/5 * * * *'],
    ['900s', '*/15 * * * *'],
    ['30m', '*/30 * * * *'],
    ['1h', '0 * * * *'],
    ['120m', '0 */2 * * *'],
    ['8h', '0 */8 * * *'],
    ['12h', '0 */12 * * *'],
    ['24h', '0 0 * * *'],
    ['1d', '0 0 * * *'],
    ['09:05', '5 9 * * *'],
    ['23:59', '59 23 * * *'],
    ['  */7   *  * * * ', '*/7 * * * *'],
    ['0,30 9-17/2 1,15,31 1-12 0,7', '0,30 9-17/2 1,15,31 1-12 0,7'],
  ])('renders %s', (schedule, expected) => {
    expect(cronExpression({ schedule })).toBe(expected);
  });

  it.each(['30s', '90s', '7m', '59m', '90m', '5h', '23h', '2d'])(
    'rejects an inexact interval %s',
    (schedule) => expect(() => cronExpression({ schedule })).toThrow(/Cron requires/),
  );

  it.each([
    '60 * * * *',
    '* 24 * * *',
    '* * 0 * *',
    '* * 32 * *',
    '* * * 0 *',
    '* * * 13 *',
    '* * * * 8',
    '*/0 * * * *',
    '*/5/2 * * * *',
    '0/3 * * * *',
    '5-2 * * * *',
    '0-60 * * * *',
    '0,,1 * * * *',
    '* * * * 0-6/0',
    '* * * *',
    '* * * * * *',
    '@reboot',
    '0 * * * *\nmalformed',
    '0 * * * *;exit',
  ])('rejects invalid input %s', (schedule) => {
    expect(() => cronExpression({ schedule })).toThrow();
  });
});
