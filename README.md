# mention-monitor

Searches Google News RSS (and Instagram if credentials are set) for mentions of named terms and sends new ones to Slack.

Copy `config.example.json` to `config.json`, add your terms, run `py monitor.py`.

Set `SLACK_WEBHOOK_URL` to send to Slack, otherwise it prints results. Set `META_ACCESS_TOKEN` and `META_IG_USER_ID` to also search Instagram. See `.env.example` for details.

Tests: `py test_monitor.py`
