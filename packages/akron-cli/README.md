# akron

The free Akron command line. No account, no dependencies.

## The SaaS twin

A local stand-in for the services an app talks to, so you (or your coding agent) can test sign-in, payments and email codes without real accounts or real money:

- **Stripe-style webhooks**, signed exactly like Stripe (`Stripe-Signature: t=…,v1=…`), with chaos: duplicates, out-of-order events, delays, bad signatures, stale timestamps.
- **OAuth 2 / OpenID Connect**: discovery, authorization code with PKCE (S256), refresh tokens, RS256 ID tokens, JWKS, userinfo.
- **Email/SMS outbox**: point the app's test mailer at `/outbox`, then read the latest one-time code.
- **Test clock**: move time forward; tokens and codes expire by it.

```bash
npx @akronlogic/akron twin --port 8790
```

Every secret it hands out starts with `twin_`, so test values are easy to spot and never meant for production code.

## MCP server

`akron mcp serve` exposes the twin as MCP tools (`twin_start`, `twin_send_webhook`, `twin_latest_code`, `twin_clock_advance`, …). Register it with your tools:

```bash
npx @akronlogic/akron mcp install all          # claude-code, codex, antigravity, cursor, windsurf
npx @akronlogic/akron mcp install cursor --dry-run
npx @akronlogic/akron mcp uninstall all
```

Only the `akron` entry is added or removed; each config file is backed up once (`<file>.akron-backup`) before the first change.
