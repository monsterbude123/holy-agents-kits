# Permissions carried by the PAT

The PAT carries Casbin scopes. A command whose resource/action is missing
fails with HTTP 403, code `ACCESS_TOKEN_SCOPE_DENIED`, exit code 2 — re-run
`auth login` and grant the missing scope rather than retrying.

This table covers the generic command surface only; deployment-specific
extensions carry their own scopes and are documented by that deployment.

| Commands | Scopes |
| --- | --- |
| `user list`, `user get` | `user:read` |
| `channel list`, `channel get` | `channel:read` |
| `token list`, `token get`, `token create` | `api_key:read`, `api_key:write` |
| `log list` | `log:read` |
| `log files`, `log tail`, `log search` | `ops:read` (also requires a root-role token) |
| `option get` | `option:read` |
| `option update` | `option:write` |
| `api ...` | the scope of the target endpoint |
| `auth status` | none (local config only) |

The authorize page preselects `profile:read`, `usage:read`, `api_key:read`,
`api_key:write`, `user:read`, `user:write`, `channel:read`, `log:read`,
`model:read`, `model:write`, `deployment:read`, `deployment:write`,
`option:read`, `option:write`.