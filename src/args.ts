import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { duration, validateName } from './job.js';
import type { Change } from './store.js';

export const commands = [
  'set',
  'list',
  'get',
  'pause',
  'resume',
  'rm',
  'run',
  'history',
  'logs',
  'doctor',
  'completion',
  'skill',
] as const;

export const help = `tickctl — scheduled commands on macOS and Linux

  tickctl set NAME WHEN [OPTIONS] [-- COMMAND [ARG...]]
  tickctl list | get NAME
  tickctl pause NAME | resume NAME | rm NAME
  tickctl run NAME
  tickctl history NAME [-n RUNS] | logs NAME [-n LINES]
  tickctl doctor | skill | completion bash|zsh|fish

WHEN     5m, 2h, 1d, 09:30 (local time), or '*/5 * * * *' (Linux).
SET      Supply -- COMMAND on creation. Updates preserve omitted fields and pause state.
         --cwd DIR   --timeout 30s (0 disables)   --notify / --no-notify
macOS    --watch PATH (repeatable) / --clear-watch
         --run-at-load / --no-run-at-load   --keep-alive / --no-keep-alive
         KeepAlive restarts the command continuously. Use only for services.
OPTIONS  --json for machine-readable output, --dry-run for changes and run.
         Put tickctl flags before --. Arguments after -- are passed literally.

Example  tickctl set heartbeat 5m --timeout 30s -- /bin/echo ok`;

const options = {
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  'dry-run': { type: 'boolean' },
  cwd: { type: 'string' },
  timeout: { type: 'string' },
  notify: { type: 'boolean' },
  limit: { type: 'string', short: 'n' },
  watch: { type: 'string', multiple: true },
  'clear-watch': { type: 'boolean' },
  'keep-alive': { type: 'boolean' },
  'run-at-load': { type: 'boolean' },
} as const;

export function parseCli(args: string[], command: string[]) {
  const { values, positionals } = parseArgs({
    args,
    options,
    allowNegative: true,
    allowPositionals: true,
  });
  const [action, target, schedule] = positionals;
  if (values.help || (!args.length && !command.length)) return { action: 'help' } as const;
  if (values.version) return { action: 'version' } as const;
  if (!commands.some((cmd) => action === cmd) && action !== '_run') {
    throw new Error('Unknown command. Run tickctl --help.');
  }
  const count = action === 'set' ? 3 : ['list', 'doctor', 'skill'].includes(action) ? 1 : 2;
  if (positionals.length !== count)
    throw new Error('Wrong arguments for ' + action + '. Run tickctl --help.');
  if (action !== 'set' && command.length) throw new Error('Only set accepts -- COMMAND.');
  const allowed = new Set(['json']);
  if (['set', 'run', 'pause', 'resume', 'rm'].includes(action)) allowed.add('dry-run');
  if (action === 'set') {
    for (const opt of [
      'cwd',
      'timeout',
      'notify',
      'watch',
      'clear-watch',
      'keep-alive',
      'run-at-load',
    ])
      allowed.add(opt);
  }
  if (action === 'logs' || action === 'history') allowed.add('limit');
  for (const key of Object.keys(values)) {
    if (!allowed.has(key)) throw new Error('Unexpected option for ' + action + ': --' + key);
  }
  if (target !== undefined) validateName(target);
  if (values.watch && values['clear-watch']) throw new Error('Choose --watch or --clear-watch.');
  const limit = Number(values.limit ?? (action === 'logs' ? 50 : 10));
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Expected a positive integer for -n.');
  const dryRun = values['dry-run'] ?? false;
  let change: Change | undefined;
  if (action === 'set') {
    const timeout = values.timeout;
    change = {
      action,
      name: target,
      schedule,
      command: command.length ? command : undefined,
      cwd: values.cwd === undefined ? undefined : resolve(values.cwd),
      timeoutMs: timeout === undefined ? undefined : timeout === '0' ? 0 : duration(timeout) * 1000,
      notify: values.notify,
      watchPaths: values['clear-watch'] ? [] : values.watch?.map((p) => resolve(p)),
      keepAlive: values['keep-alive'],
      runAtLoad: values['run-at-load'],
    };
  } else if (action === 'pause' || action === 'resume' || action === 'rm') {
    change = { action, name: target };
  }
  return { action, target, dryRun, change, limit };
}

export function completion(shell: string) {
  const words = commands.join(' ');
  switch (shell) {
    case 'bash':
      return "complete -W '" + words + "' tickctl";
    case 'zsh':
      return 'compdef \'_arguments "1:command:(' + words + ')"\' tickctl';
    case 'fish':
      return "complete -c tickctl -f -n '__fish_use_subcommand' -a '" + words + "'";
    default:
      throw new Error('Expected bash, zsh or fish.');
  }
}
