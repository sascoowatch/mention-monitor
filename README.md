# Mention monitor

A Python script that checks Google News RSS and Instagram for new mentions of named brands, events or venues and sends matches to Slack.

## How it works

For each term in `config.json`, the script searches Google News RSS and, if Instagram credentials are set, searches Instagram by hashtag. An item passes the filter if it mentions the term in its title or description and contains none of the words in the `ignore` list. Seen links are stored in `seen.json`, so the same story is never reported twice. If a source fails for a term, the script skips it and carries on with the rest.

If `SLACK_WEBHOOK_URL` is set in the environment, matches are posted to Slack. If it is not set, the script prints results as a dry run and writes nothing.

## Setup

Copy `config.example.json` to `config.json` and edit it to set your terms and ignored words.

```json
{
  "terms": ["Example Festival", "The Loft Venue", "Sounds Good Tour"],
  "ignore": ["cancelled", "postponed"]
}
```

### Slack (optional)

```
set SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
```

### Instagram via Meta Graph API (optional)

Instagram search requires a Facebook App with an Instagram Business or Creator account connected to it. Once you have that:

1. Generate a User Access Token with the `instagram_basic` permission in the Graph API Explorer.
2. Find your Instagram Business Account's numeric user ID (`GET /me?fields=id` with your token).
3. Set both environment variables before running:

```
set META_ACCESS_TOKEN=your_token_here
set META_IG_USER_ID=your_ig_user_id_here
```

The script searches Instagram by converting each term to a hashtag (spaces removed, lowercase). It only runs the Instagram source when both variables are set.

User Access Tokens expire after 60 days. Exchange yours for a long-lived token to extend this to 90 days, or regenerate it when it expires. See `.env.example` for the exchange endpoint.

## Run

```
py monitor.py
```

## Test

```
py test_monitor.py
```

The tests run offline using sample feed data and cover RSS parsing, filtering, duplicate detection, Instagram source filtering, and deduplication across sources.

## Files

| File | Purpose |
|------|---------|
| `monitor.py` | Main script |
| `config.example.json` | Example configuration |
| `test_monitor.py` | Offline tests |
| `seen.json` | Auto-created on first run; stores seen links |
| `.gitignore` | Excludes `config.json`, `seen.json` and cache |

Python standard library only. No dependencies.
