"""
Mention monitor - checks Google News RSS and Instagram for new mentions of
named terms and sends matches to Slack, or prints them as a dry run.
"""

import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
import urllib.parse
import xml.etree.ElementTree as ET

_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(_DIR, "config.json")
SEEN_FILE = os.path.join(_DIR, "seen.json")
SLACK_WEBHOOK_URL = os.environ.get("SLACK_WEBHOOK_URL")
META_ACCESS_TOKEN = os.environ.get("META_ACCESS_TOKEN")
META_IG_USER_ID = os.environ.get("META_IG_USER_ID")

META_API = "https://graph.facebook.com/v19.0"


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save_json(path, data):
    dir_ = os.path.dirname(os.path.abspath(path))
    with tempfile.NamedTemporaryFile("w", dir=dir_, delete=False, suffix=".tmp") as f:
        json.dump(data, f, indent=2)
        tmp = f.name
    os.replace(tmp, path)


def fetch_feed(term):
    """Download the Google News RSS feed for one search term."""
    query = urllib.parse.quote(f'"{term}"')
    url = f"https://news.google.com/rss/search?q={query}&hl=en-GB&gl=GB&ceid=GB:en"
    try:
        with urllib.request.urlopen(url, timeout=10) as response:
            return response.read()
    except Exception as exc:
        print(f"  [skip] {term}: {exc}", file=sys.stderr)
        return None


def parse_items(xml_bytes):
    """Return a list of {title, link, description} dicts from an RSS feed."""
    items = []
    try:
        root = ET.fromstring(xml_bytes)
        for item in root.findall(".//item"):
            items.append({
                "title": (item.findtext("title") or "").strip(),
                "link": (item.findtext("link") or "").strip(),
                "description": (item.findtext("description") or "").strip(),
            })
    except ET.ParseError:
        pass
    return items


def _meta_get(url):
    """GET a Meta Graph API endpoint, sending the token in the Authorization header."""
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {META_ACCESS_TOKEN}"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


def fetch_instagram_items(term):
    """
    Search Instagram for recent posts using a hashtag matching the term.
    Returns items in the same {title, link, description} shape as parse_items.
    Requires META_ACCESS_TOKEN and META_IG_USER_ID to be set.
    """
    if not META_ACCESS_TOKEN or not META_IG_USER_ID:
        return []

    hashtag = urllib.parse.quote(term.lower().replace(" ", ""))
    user_id = urllib.parse.quote(META_IG_USER_ID)

    # Step 1: look up the hashtag ID for this term
    try:
        result = _meta_get(
            f"{META_API}/ig-hashtag-search?user_id={user_id}&q={hashtag}"
        )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")
        print(f"  [instagram skip] {term}: {exc.code} {body}", file=sys.stderr)
        return []
    except Exception as exc:
        print(f"  [instagram skip] {term}: {exc}", file=sys.stderr)
        return []

    hashtag_ids = result.get("data", [])
    if not hashtag_ids:
        return []
    hashtag_id = hashtag_ids[0]["id"]

    # Step 2: fetch recent posts for that hashtag
    try:
        result = _meta_get(
            f"{META_API}/{hashtag_id}/recent_media"
            f"?user_id={user_id}&fields=id,caption,permalink"
        )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")
        print(f"  [instagram skip] {term}: {exc.code} {body}", file=sys.stderr)
        return []
    except Exception as exc:
        print(f"  [instagram skip] {term}: {exc}", file=sys.stderr)
        return []

    items = []
    for post in result.get("data", []):
        caption = (post.get("caption") or "").strip()
        permalink = post.get("permalink", "")
        items.append({
            "title": caption[:100],
            "link": permalink,
            "description": caption,
        })
    return items


def is_match(item, term, ignore_words):
    """Return True if the item mentions the term and contains none of the ignore words."""
    text = (item["title"] + " " + item["description"]).lower()
    if term.lower() not in text:
        return False
    for word in ignore_words:
        if word.lower() in text:
            return False
    return True


def send_to_slack(webhook_url, message):
    payload = json.dumps({"text": message}).encode()
    req = urllib.request.Request(
        webhook_url,
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10):
        pass


def run(config, xml_source=None, instagram_source=None):
    """
    Check each term across all sources and alert or print matches.

    xml_source: {term: bytes} to bypass HTTP in tests (RSS).
    instagram_source: {term: list[dict]} to bypass HTTP in tests (Instagram).
    Returns the list of new matching items found this run.
    """
    terms = config.get("terms", [])
    ignore_words = config.get("ignore", [])
    seen = load_json(SEEN_FILE, [])
    seen_set = set(seen)
    new_links = []
    results = []

    for term in terms:
        items = []

        # --- RSS source ---
        if xml_source is not None:
            xml_bytes = xml_source.get(term)
        else:
            print(f"Checking: {term}")
            xml_bytes = fetch_feed(term)
        if xml_bytes:
            items.extend(parse_items(xml_bytes))

        # --- Instagram source ---
        if instagram_source is not None:
            items.extend(instagram_source.get(term, []))
        elif META_ACCESS_TOKEN and META_IG_USER_ID:
            items.extend(fetch_instagram_items(term))

        # --- Filter and alert ---
        for item in items:
            if item["link"] in seen_set:
                continue
            if not is_match(item, term, ignore_words):
                continue

            seen_set.add(item["link"])
            new_links.append(item["link"])
            results.append(item)

            message = f"*{term}* — {item['title']}\n{item['link']}"
            if SLACK_WEBHOOK_URL:
                try:
                    send_to_slack(SLACK_WEBHOOK_URL, message)
                    print(f"  Sent to Slack: {item['title']}")
                except Exception as exc:
                    print(f"  [slack error] {exc}", file=sys.stderr)
            else:
                print(f"  [dry run] {item['title']}")
                print(f"           {item['link']}")

    if new_links:
        save_json(SEEN_FILE, seen + new_links)

    return results


if __name__ == "__main__":
    config = load_json(CONFIG_FILE, {})
    if not config.get("terms"):
        print("No terms in config.json. Copy config.example.json to config.json and edit it.")
        sys.exit(1)
    run(config)
