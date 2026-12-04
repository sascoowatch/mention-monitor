"""
Offline tests for monitor.py. Run with: py test_monitor.py
"""

import os
import sys
import tempfile

# Ensure this folder is on the path however the test is invoked.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import monitor

SAMPLE_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Google News</title>
    <item>
      <title>Example Festival announces lineup</title>
      <link>https://example.com/story1</link>
      <description>Example Festival will return this summer with a new stage.</description>
    </item>
    <item>
      <title>Another music event this weekend</title>
      <link>https://example.com/story2</link>
      <description>A local event with no mention of the target brand.</description>
    </item>
    <item>
      <title>Example Festival cancelled due to weather</title>
      <link>https://example.com/story3</link>
      <description>Example Festival will not go ahead after flooding.</description>
    </item>
  </channel>
</rss>
"""

SAMPLE_INSTAGRAM = [
    {
        "title": "Example Festival is back this August",
        "link": "https://www.instagram.com/p/abc123/",
        "description": "Example Festival is back this August with two stages and camping.",
    },
    {
        "title": "Great night out",
        "link": "https://www.instagram.com/p/xyz789/",
        "description": "Great night out at the pub, nothing to do with any festival.",
    },
]


def test_parsing():
    items = monitor.parse_items(SAMPLE_XML)
    assert len(items) == 3, f"Expected 3 items, got {len(items)}"
    assert items[0]["title"] == "Example Festival announces lineup"
    print("PASS: parsing returns all items with correct fields")


def test_filtering():
    items = monitor.parse_items(SAMPLE_XML)
    term = "Example Festival"
    ignore_words = ["cancelled"]
    matched = [item for item in items if monitor.is_match(item, term, ignore_words)]
    # story1 matches; story2 lacks the term; story3 is dropped by the ignore word
    assert len(matched) == 1, f"Expected 1 match, got {len(matched)}"
    assert matched[0]["link"] == "https://example.com/story1"
    print("PASS: filtering keeps term matches and drops ignored words")


def test_no_duplicate_on_second_run():
    config = {"terms": ["Example Festival"], "ignore": []}
    xml_source = {"Example Festival": SAMPLE_XML}

    with tempfile.TemporaryDirectory() as tmpdir:
        original_seen = monitor.SEEN_FILE
        monitor.SEEN_FILE = os.path.join(tmpdir, "seen.json")
        try:
            first_run = monitor.run(config, xml_source=xml_source)
            second_run = monitor.run(config, xml_source=xml_source)
        finally:
            monitor.SEEN_FILE = original_seen

    # story1 and story3 both mention "Example Festival"; story2 does not
    assert len(first_run) == 2, f"First run: expected 2 results, got {len(first_run)}"
    assert len(second_run) == 0, f"Second run: expected 0 results, got {len(second_run)}"
    print("PASS: second run produces no duplicates")


def test_instagram_source():
    config = {"terms": ["Example Festival"], "ignore": []}
    # Pass an empty xml_source so no RSS items are returned
    instagram_source = {"Example Festival": SAMPLE_INSTAGRAM}

    with tempfile.TemporaryDirectory() as tmpdir:
        original_seen = monitor.SEEN_FILE
        monitor.SEEN_FILE = os.path.join(tmpdir, "seen.json")
        try:
            results = monitor.run(config, xml_source={}, instagram_source=instagram_source)
        finally:
            monitor.SEEN_FILE = original_seen

    # post 1 mentions "example festival"; post 2 does not
    assert len(results) == 1, f"Expected 1 Instagram result, got {len(results)}"
    assert results[0]["link"] == "https://www.instagram.com/p/abc123/"
    print("PASS: Instagram source filtering works")


def test_cross_source_deduplication():
    """The same link seen via RSS and then via Instagram should only alert once."""
    config = {"terms": ["Example Festival"], "ignore": []}
    shared_link = "https://www.instagram.com/p/abc123/"
    xml_with_ig_link = (
        b'<?xml version="1.0"?><rss version="2.0"><channel>'
        b'<item><title>Example Festival post</title>'
        b'<link>' + shared_link.encode() + b'</link>'
        b'<description>Example Festival is back.</description></item>'
        b'</channel></rss>'
    )
    instagram_source = {"Example Festival": SAMPLE_INSTAGRAM}

    with tempfile.TemporaryDirectory() as tmpdir:
        original_seen = monitor.SEEN_FILE
        monitor.SEEN_FILE = os.path.join(tmpdir, "seen.json")
        try:
            results = monitor.run(
                config,
                xml_source={"Example Festival": xml_with_ig_link},
                instagram_source=instagram_source,
            )
        finally:
            monitor.SEEN_FILE = original_seen

    # The same link appears in both RSS and Instagram; it should only count once
    links = [r["link"] for r in results]
    assert links.count(shared_link) == 1, f"Expected 1 alert for shared link, got {links.count(shared_link)}"
    print("PASS: same link across sources only alerts once")


if __name__ == "__main__":
    test_parsing()
    test_filtering()
    test_no_duplicate_on_second_run()
    test_instagram_source()
    test_cross_source_deduplication()
    print("\nAll tests passed.")
