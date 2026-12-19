---
title: Organisation API
description: Read your Akron Code organisation's details, members, audit log and billing over HTTPS with a scoped API key.
---

The organisation API lets scripts and other systems read your Akron Code organisation: its seats, its members, its audit log and its billing records. It is read-only, answers in JSON, and every call needs an organisation API key.

**Base address:** `https://akroncode.dev/api/v1`

## API keys

1. Sign in at akroncode.dev and open your organisation → **API keys** (`/app/org/api-keys`). Only the organisation's **Owner** and **Admins** can see this page.
2. Give the key a name and tick the scopes it needs (below), then create it.
3. Copy the key now: it is shown **once**. Akron stores only a hash of it, so a lost key cannot be shown again; revoke it and make a new one.

A key looks like `akc_org_` followed by an 8-character prefix, an underscore and a long random part. The prefix is shown in the key list so you can tell keys apart. Creating and revoking a key are written to the organisation's audit log, and the list shows when each key was last used.

| Scope | Lets the key read |
|---|---|
| `read:members` | the member list: name, email, role, two-factor status, sign-ins and devices |
| `read:audit` | the organisation's audit log |
| `read:billing` | orders and invoices |

Every key can call `GET /org` without a scope. Give each key only the scopes it needs, and keep it on a server, never in a web page or an app you ship.

## Making a request

Send the key in the `Authorization` header as a bearer token:

```bash
curl -s https://akroncode.dev/api/v1/org \
  -H "Authorization: Bearer $AKRON_ORG_KEY"
```

Responses carry `Cache-Control: no-store`. Each network address may make **120 requests a minute**; past that the API answers `429` until the minute is over.

### Errors

| Status | Body | Means |
|---|---|---|
| `401` | `{"error":"invalid_api_key"}` | the header is missing, the key is malformed, revoked or unknown (the response also has `WWW-Authenticate: Bearer`) |
| `403` | `{"error":"insufficient_scope","required":"read:audit"}` | the key is valid but lacks the scope named in `required` |
| `404` | `{"error":"not_found"}` | the organisation API is switched off on this server |
| `429` | rate-limit message | too many requests this minute |

## GET /org

The organisation and its seats, plus the scopes of the key you used. No scope needed.

```json
{
  "org": {
    "id": 12,
    "name": "Example Ltd",
    "slug": "example",
    "status": "active",
    "seats": {
      "active": 25,
      "monthly": 20,
      "monthly_paid_until": "2027-01-10T00:00:00.000Z",
      "lifetime": 5,
      "complimentary": 0
    }
  },
  "scopes": ["read:members", "read:audit"]
}
```

`seats.active` is the number of seats in use now: monthly seats count while they are paid (plus the grace period), lifetime and complimentary seats always count. It is 0 while the organisation is not active.

## GET /org/members

Scope: `read:members`. Every member of the organisation, in the order they joined.

```json
{
  "members": [
    {
      "id": 301,
      "email": "alex@example.com",
      "name": "Alex",
      "role": "owner",
      "joined_at": "2026-11-02T09:15:00.000Z",
      "seat": true,
      "two_factor": true,
      "last_sign_in_at": "2026-12-10T08:01:00.000Z",
      "devices": 2,
      "app_last_seen_at": "2026-12-10T17:44:00.000Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `role` | `owner`, `admin`, `billing` or `member` |
| `seat` | whether this member has one of the organisation's active seats (seats go to members in the order they joined) |
| `two_factor` | whether the member turned on two-factor sign-in |
| `last_sign_in_at` | the member's last sign-in on the website |
| `devices` | computers signed in to the app and not revoked |
| `app_last_seen_at` | the last time any of those computers checked in |

## GET /org/audit

Scope: `read:audit`. The organisation's audit log, newest first.

| Query parameter | Default | Meaning |
|---|---|---|
| `limit` | `100` | how many events to return, 1 to 1000 |
| `since` | none | an ISO 8601 date or time; only events after it are returned |

```bash
curl -s "https://akroncode.dev/api/v1/org/audit?since=2026-12-01T00:00:00Z&limit=500" \
  -H "Authorization: Bearer $AKRON_ORG_KEY"
```

```json
{
  "events": [
    {
      "id": 9812,
      "action": "api_key_created",
      "user_id": null,
      "actor_id": 301,
      "ip": "203.0.113.7",
      "meta": { "name": "SIEM export", "scopes": ["read:audit"], "prefix": "a1b2c3d4" },
      "created_at": "2026-12-10T08:05:12.000Z"
    }
  ]
}
```

`actor_id` is the member who did it and `user_id` the member it was done to, when there is one. `meta` holds details that depend on the action. To copy the log into another system, remember the newest `created_at` you received and pass it as `since` next time.

## GET /org/billing

Scope: `read:billing`. The organisation (as in `GET /org`), its last 200 orders and its last 200 invoices, newest first.

```json
{
  "org": { "id": 12, "name": "Example Ltd", "slug": "example", "status": "active", "seats": { "active": 25, "monthly": 20, "monthly_paid_until": "2027-01-10T00:00:00.000Z", "lifetime": 5, "complimentary": 0 } },
  "orders": [
    { "id": 77, "plan": "monthly", "seats": 20, "usd_cents": 0, "amount_minor": 0, "usd_bdt": null, "rate_as_of": null, "coupon_code": null, "discount_usd_cents": 0, "status": "paid", "method": "card", "paid_at": "2026-12-10T00:00:00.000Z", "created_at": "2026-12-10T00:00:00.000Z" }
  ],
  "invoices": [
    { "number": "INV-2026-000077", "order_id": 77, "description": "Monthly seats", "seats": 20, "usd_cents": 0, "amount_minor": 0, "usd_bdt": null, "rate_as_of": null, "method": "card", "status": "paid", "paid_at": "2026-12-10T00:00:00.000Z" }
  ]
}
```

| Field | Meaning |
|---|---|
| `usd_cents` | the price in US cents |
| `amount_minor` | the amount charged, in the smallest unit of the currency it was paid in |
| `usd_bdt`, `rate_as_of` | the exchange rate used when the payment was in another currency, and when that rate was taken |
| `discount_usd_cents`, `coupon_code` | a discount applied to the order, if any |

The numbers in the example are placeholders; your own records show the real amounts. Invoices can also be downloaded as files from the organisation's billing page on akroncode.dev.

## Good practice

- Keep keys in a secret store or environment variable, never in source code.
- Make one key per system, with only the scopes it needs, so you can revoke one without breaking the others.
- Revoke keys you no longer use; the key list shows when each was last used.
