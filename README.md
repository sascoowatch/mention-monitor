mention-monitor

Searches Google News RSS and Instagram for mentions of named terms (brands, events, venues) and sends new ones to Slack. Runs as a dry run and prints results if no Slack webhook is set. No dependencies, standard library only.

Setup

Copy config.example.json to config.json and add the terms you want to track and any words that should disqualify a result. Then run:

    py monitor.py

The script reads each term, checks Google News RSS for exact matches, filters out anything containing an ignored word, and skips anything it has already seen. Seen links are stored in seen.json so the same story never alerts twice.

Slack

Set SLACK_WEBHOOK_URL in the environment before running and matches will be posted to that channel instead of printed.

Instagram

Set META_ACCESS_TOKEN and META_IG_USER_ID to also search Instagram by hashtag. Needs a Facebook App with an Instagram Business or Creator account connected. Generate a User Access Token in Graph API Explorer with the instagram_basic permission and find your user ID with GET /me?fields=id. Tokens expire after 60 days. See .env.example for how to extend to 90.

Tests

    py test_monitor.py

Covers RSS parsing, filtering, duplicate detection, Instagram filtering, and cross-source deduplication. Runs fully offline.
