# Escape hatch: `api`

Use `api` for endpoints without a dedicated subcommand, or for raw calls in
scripts.

```bash
fy-newapi-cli api GET /api/user/self
fy-newapi-cli api GET '/api/log/?p=1&page_size=20&type=2'
fy-newapi-cli api POST /api/channel/ --data '{"mode":"single","channel":{"name":"upstream","type":1,"key":"sk-..."}}'
fy-newapi-cli api POST /api/token/ --data @token.json

# auth status 拿 server URL（脚本探测当前配置的 server 用）
fy-newapi-cli auth status   # → {"server":"https://gateway.example.com","..."}
```

- METHOD must be uppercase; path must start with `/`.
- `--data` accepts inline JSON or `@file`; it must be valid JSON.
- Channel creation wraps the object as `{"mode":"single","channel":{...}}`.
- List endpoints take `p` and `page_size` query parameters.
- `auth status` **不**需要 scope，在任何脚本里都能调；`server` 字段是探测当前
  配置 server 的最稳妥方式。
- Deployment-specific endpoints (custom billing, product, or OAuth-app routes)
  are not part of the generic surface; consult that deployment's docs before
  calling them through `api`.