import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseVideoCountNumber,
  parseYouTubeRssUploadStats,
  rankYouTubeChannelsByActivity,
} from './youtubeParser.ts';

test('parseVideoCountNumber parses standard, comma-separated, and K/M video counts', () => {
  assert.equal(parseVideoCountNumber('0 videos'), 0);
  assert.equal(parseVideoCountNumber('42 videos'), 42);
  assert.equal(parseVideoCountNumber('1,250 videos'), 1250);
  assert.equal(parseVideoCountNumber('2.5K videos'), 2500);
});

test('parseYouTubeRssUploadStats detects frequent weekly creators from RSS feed', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00Z');
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
    <entry>
      <yt:videoId>vid00000001</yt:videoId>
      <title>Weekly Workflow &amp; Automation Breakdown</title>
      <published>2026-12-15T10:00:00+00:00</published>
    </entry>
    <entry>
      <yt:videoId>vid00000002</yt:videoId>
      <title>How We Ship Faster</title>
      <published>2026-12-08T10:00:00+00:00</published>
    </entry>
    <entry>
      <yt:videoId>vid00000003</yt:videoId>
      <title>Behind The Scenes Setup</title>
      <published>2026-12-01T10:00:00+00:00</published>
    </entry>
    <entry>
      <yt:videoId>vid00000004</yt:videoId>
      <title>Q&amp;A Episode 12</title>
      <published>2026-11-24T10:00:00+00:00</published>
    </entry>
  </feed>`;

  const stats = parseYouTubeRssUploadStats(rssXml, nowMs);
  assert.equal(stats.latestVideoId, 'vid00000001');
  assert.equal(stats.latestVideoTitle, 'Weekly Workflow & Automation Breakdown');
  assert.equal(stats.recentUploadCount30d, 4);
  assert.equal(stats.isFrequentUploader, true);
  assert.equal(stats.isDormant, false);
  assert.equal(stats.uploadFrequencyLabel, 'Uploads weekly+');
  assert.ok(stats.activityScore > 80);
});

test('parseYouTubeRssUploadStats flags dormant channels (>180 days since upload)', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00Z');
  const oldXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
    <entry>
      <yt:videoId>oldvid00001</yt:videoId>
      <title>Old Intro Video</title>
      <published>2025-01-10T10:00:00+00:00</published>
    </entry>
  </feed>`;

  const stats = parseYouTubeRssUploadStats(oldXml, nowMs);
  assert.equal(stats.isFrequentUploader, false);
  assert.equal(stats.isDormant, true);
  assert.equal(stats.uploadFrequencyLabel, 'Inactive (180d+ ago)');
});

test('rankYouTubeChannelsByActivity places frequent active creators first and drops 0-video channels', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00Z');
  const frequentStats = parseYouTubeRssUploadStats(
    `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <entry><yt:videoId>a1234567890</yt:videoId><title>Latest</title><published>2026-12-16T10:00:00Z</published></entry>
      <entry><yt:videoId>a1234567891</yt:videoId><title>Prev</title><published>2026-12-10T10:00:00Z</published></entry>
      <entry><yt:videoId>a1234567892</yt:videoId><title>Prev2</title><published>2026-12-03T10:00:00Z</published></entry>
    </feed>`,
    nowMs
  );
  const occasionalStats = parseYouTubeRssUploadStats(
    `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <entry><yt:videoId>b1234567890</yt:videoId><title>Old</title><published>2026-10-01T10:00:00Z</published></entry>
    </feed>`,
    nowMs
  );

  const ranked = rankYouTubeChannelsByActivity([
    {
      name: 'Empty Channel',
      candidate: { videoCountHint: '0 videos' },
      about: { videoCount: '0 videos' },
      rssStats: null,
    },
    {
      name: 'Occasional Channel',
      candidate: { videoCountHint: '12 videos' },
      about: { videoCount: '12 videos' },
      rssStats: occasionalStats,
    },
    {
      name: 'Frequent Creator',
      candidate: { videoCountHint: '180 videos' },
      about: { videoCount: '180 videos' },
      rssStats: frequentStats,
    },
  ]);

  assert.deepEqual(
    ranked.map((r) => r.name),
    ['Frequent Creator', 'Occasional Channel']
  );
});
