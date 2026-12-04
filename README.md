# mention-monitor

Watches Google News (and Instagram if you want) for mentions of names you care about — brands, events, venues — and pings Slack when it finds something new. Runs as a dry run if no Slack webhook is set.

No dependencies. Standard library only.

## Setup

```
copy config.example.json config.json
```

Edit `config.json` with the names you want to track and any words that should disqualify a result.

```json
{
  "terms": ["Example Festival", "The Loft Venue"],
  "ignore": ["cancelled", "postponed"]
}
```

## Run

```
py monitor.py
```

## Slack (optional)

```
set SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
```

## Instagram (optional)

Needs a Facebook App with an Instagram Business or Creator account connected. Then:

1. Generate a User Access Token in Graph API Explorer with `instagram_basic` permission
2. Get your IG user ID — `GET /me?fields=id` with your token
3. Set both before running:

```
set META_ACCESS_TOKEN=...
set META_IG_USER_ID=...
```

Tokens expire after 60 days. See `.env.example` for how to extend to 90.

## Test

```
py test_monitor.py
```
