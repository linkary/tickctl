# tickctl

Schedule local commands with macOS launchd or Linux cron. The `tickctl` command manages user-level jobs, runs them on demand, and records output and exit codes. The operating system triggers each run. There is no additional daemon.

## Install

Use Node.js 22.4 or newer, npm and a logged-in macOS desktop or a Linux user with a running cron service and `crontab` access.

```sh
npm install --global tickctl
tickctl --version
```

If you choose a user prefix such as `--prefix ~/.local`, put its `bin` directory on PATH. Scheduled triggers use the absolute paths of Node and the installed CLI. Use a stable installation. After moving it, run `tickctl set NAME WHEN` again for each job to refresh the trigger.

## First job

```sh
tickctl set heartbeat 5m --dry-run -- /bin/echo 'hello from tickctl'
tickctl set heartbeat 5m -- /bin/echo 'hello from tickctl'
tickctl list
tickctl get heartbeat --json
tickctl run heartbeat
tickctl logs heartbeat -n 10
tickctl history heartbeat -n 5
tickctl pause heartbeat
tickctl set heartbeat 09:30
tickctl resume heartbeat
tickctl doctor
tickctl rm heartbeat
```

### When jobs run

| WHEN | macOS | Linux |
| --- | --- | --- |
| `5m`, `2h`, `1d` | Elapsed interval, also supports seconds | Aligned to the clock. Whole minutes must divide 60, whole hours must divide 24. One day runs at midnight. |
| `09:30` | Daily at local time | Daily at local time |
| `'*/5 8-18 * * 1-5'` | Unsupported | Five numeric cron fields. Lists, ranges and steps are supported. |

User LaunchAgents run while the user is logged in. macOS can coalesce missed calendar runs on wake. Interval triggers can be skipped while sleeping. Cron normally skips missed runs. A registered job can still fail, so check `history` for execution results.

### Setting and changing jobs

`tickctl set NAME WHEN [OPTIONS] [-- COMMAND [ARG...]]` creates a job or updates the job with that name. Names start with a letter or digit, may include dots, underscores or hyphens, and have a 100-character limit.

- Supply the command on creation. Updates preserve omitted settings and the current pause state. A new command replaces all arguments and captures the current PATH. The initial working directory defaults to the directory where you run `set`.
- Arguments after `--` are passed literally. Use an executable script for pipelines, shell functions or environment setup. Scheduled commands receive the scheduler's environment plus the saved PATH. The CLI does not load interactive shell startup files.
- `--cwd DIR` sets the working directory. `--timeout 2m` terminates a long run and its process group. Use `0` for no timeout, the default. Durations accept s, m, h or d.
- `--notify` enables best-effort desktop notifications on failure. Use `--no-notify` to turn them off. Linux requires `notify-send` and access to a desktop session.
- macOS supports additional triggers. Repeat `--watch PATH` to replace the list of watched paths or use `--clear-watch`. `--run-at-load` may run immediately when registered. `--keep-alive` repeatedly restarts the process and implies a start at load. Reserve it for long-lived services. Disable these options with `--no-run-at-load` and `--no-keep-alive`.

`set`, `pause`, `resume`, `rm` and `run` accept `--dry-run`. Preview validates the job without installing triggers or running commands. A paused job can still be run manually. A simultaneous second invocation is rejected. A failed scheduler change attempts to restore the previous definition and registration. A rollback cannot undo effects of a command that has already started.

### Inspection and automation

Use `--json` before the command delimiter for structured results. Operational errors go to stderr. `run` prints a summary, records the command output in logs and returns the command's exit code. A timeout returns 124. A missing executable at runtime returns 127. `doctor` reports registration inconsistencies, unavailable executables and recent failures and returns 1 for issues. It checks the scheduler's registered entries and cannot guarantee a cron daemon is running.

```sh
tickctl list --json
tickctl history heartbeat -n 5 --json
tickctl logs heartbeat -n 50 --json
tickctl doctor --json
```

`tickctl completion bash`, `tickctl completion zsh` and `tickctl completion fish` print subcommand completions. Load them in the corresponding interactive shell. In zsh, initialize completion first.

### Agent Skills

The package includes a single [Agent Skills](https://agentskills.io/specification) file, `skills/tickctl/SKILL.md`. Run `tickctl skill` to locate its directory. For clients that scan `~/.agents/skills`, including Codex, Gemini CLI and OpenCode, link the directory once.

```sh
skills_dir="$HOME/.agents/skills"
mkdir -p "$skills_dir"
ln -s "$(tickctl skill)" "$skills_dir/tickctl"
```

If your client uses a different skills directory, set `skills_dir` to that path (for example, `$HOME/.claude/skills` for Claude Code). Skip this step if the directory already points to the shared location. If symlinks are unsupported, copy the whole `tickctl` directory and refresh it after upgrades.

Start a new session and ask “Use tickctl to show the latest scheduled failures and the last five log lines. Leave the jobs unchanged.” Agents with shell access can also read `$(tickctl skill)/SKILL.md` directly and run the CLI.

### Storage and removal

Job definitions are private JSON files in `~/.config/tickctl`. The CLI manages only its marked LaunchAgents or matching pairs of marker and command in crontab. Existing system jobs are outside its scope. Avoid editing generated triggers by hand.

Each job keeps up to 500 runs in `~/.local/state/tickctl/NAME`. Logs capture stdout and stderr, retain up to 64 KiB of output per run, and rotate at 5 MiB with one previous file. Avoid putting secrets in command arguments or output. Removing a job keeps its history and logs, including when you reuse the name.

Before uninstalling the CLI, remove its jobs with `tickctl rm NAME` and unlink the skill if you installed it. Use the same npm prefix for uninstallation.

MIT
