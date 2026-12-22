# Commands, flags, and examples

Full command surface of `fy-newapi-cli` (generic new-api admin面). SKILL.md keeps the short index; read this file when you
need an exact flag or an example. Deployment-specific extensions are documented by that
deployment, not here.

## Command tree

```text
auth login|status|logout
user   list [--p 1] [--page-size 20] | get <id>
channel list [--p 1] [--page-size 20] | get <id>
token  list [--p 1] [--page-size 20] | get <id> | create --name <name> [flags]
log    list [--p 1] [--page-size 20] [--type <n>] [--start-timestamp <s>]
            [--end-timestamp <s>] [--model-name <m>] [--token-name <t>]
            [--group <g>] [--request-id <id>] [--upstream-request-id <id>]
            [--username <u>] [--channel <id>]
        | files
        | tail <file> [--lines N] [--follow]
        | search <keyword> [--since <duration>] [--limit N]
option get <key> | update <key>=<value>
version
self-update [--run]
api    <METHOD> </path> [--data '<json>' | --data @file.json]
```

Global flags: `--profile <name>`, `--pretty`.

## `token create` flags

- `--name` (required, max 50 characters).
- `--unlimited-quota` (default `true`): ignores `--quota`.
- `--quota` (default `500000`): only sent when `--unlimited-quota=false`.
- `--expires-in` (Go duration, e.g. `24h`, `720h`): empty means never expires
  (`expired_time = -1`). Invalid durations and negative quota return
  `usage_error` (exit 3).

The create response includes the new token `id` and its **full** `key`. This is
the only time the key is returned; later `token list` / `token get` calls are
masked. Capture it immediately if the caller needs the key.

## Version and self-update

```bash
fy-newapi-cli version              # prints the version, then checks npm for updates
fy-newapi-cli self-update          # prints the command without running it
fy-newapi-cli self-update --run    # runs npm install -g @aswless_854771076/fy-newapi-cli@latest
```

`version` is non-fatal: a failed or unreachable registry lookup is silently
skipped. `self-update` refreshes the binary and the bundled `fy-newapi-cli` skill
(server default and skill version ship with the npm package).