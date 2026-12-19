# Contributing

Eva is a personal project shared as is. Issues and small pull requests are welcome; replies are best effort.

## Before you change anything

- Read [docs/SPEC.md](docs/SPEC.md) (what Eva does and must never do) and [docs/SECURITY.md](docs/SECURITY.md).
- Never weaken the approval gateway, the sensitivity rules or the blocklist. Confirmation is checked by Eva's code, never by the model.
- No permanent-delete capability, no new AI providers, no new shell commands, no telemetry.
- No silent memories, no vector search or embeddings, no logging of secrets, screenshots or email and file content.
- macOS only.
- Add a dependency only with a reason, pinned to an exact version.

## Work on it

```bash
./scripts/setup.sh
```
```bash
npm ci
```
```bash
npm run dev
```

Before a pull request: `npm run typecheck` and `npm test` must pass. Add a test for new logic. Keep changes small and say why in the description.

## Security problems

Do not open a public issue. See "Reporting a security problem" in [docs/SECURITY.md](docs/SECURITY.md).
