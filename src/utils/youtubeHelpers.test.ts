import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeChannelVideosUrl,
  buildYouTubeWatchUrl,
  clearProspectYouTubeComment,
  DEFAULT_YOUTUBE_COMMENT_STYLE,
  extractYouTubeChannelFromHtml,
  extractYouTubeChannelFromProspect,
  extractYouTubeHandle,
  extractYouTubeVideoId,
  extractYouTubeVideoInfoFromHtml,
  filterSendableYouTubeProspects,
  formatYouTubeCommentTemplate,
  hasCustomCommentTemplateTokens,
  hasUnresolvedTemplateTokens,
  isNonSendableYouTubeReason,
  isValidYouTubeVideoId,
  isYouTubeCommentSendable,
  normalizeYouTubeChannelUrl,
} from './youtubeHelpers.ts';

test('normalizeYouTubeChannelUrl normalizes @handles, UC channel IDs, /c/, and full URLs', () => {
  assert.equal(normalizeYouTubeChannelUrl('@MathWithSam'), 'https://www.youtube.com/@MathWithSam');
  assert.equal(
    normalizeYouTubeChannelUrl('https://youtube.com/@MathWithSam/videos?view=0'),
    'https://www.youtube.com/@MathWithSam'
  );
  assert.equal(
    normalizeYouTubeChannelUrl('https://m.youtube.com/c/AcmeChannel/about'),
    'https://www.youtube.com/c/AcmeChannel'
  );
  assert.equal(
    normalizeYouTubeChannelUrl('UC1234567890abcdefghij'),
    'https://www.youtube.com/channel/UC1234567890abcdefghij'
  );
  assert.equal(normalizeYouTubeChannelUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '');
  assert.equal(normalizeYouTubeChannelUrl('https://instagram.com/somebrand'), '');
});

test('extractYouTubeHandle extracts handles and channel IDs cleanly', () => {
  assert.equal(extractYouTubeHandle('https://www.youtube.com/@CodeCrafted/videos'), '@CodeCrafted');
  assert.equal(extractYouTubeHandle('CodeCrafted'), '@CodeCrafted');
  assert.equal(extractYouTubeHandle('https://www.youtube.com/c/AcmeStudio'), 'AcmeStudio');
  assert.equal(
    extractYouTubeHandle('https://www.youtube.com/channel/UC1234567890abcdefghij'),
    'UC1234567890abcdefghij'
  );
  assert.equal(extractYouTubeHandle('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '');
});

test('extractYouTubeVideoId and buildYouTubeWatchUrl handle watch, youtu.be, shorts, and live URLs', () => {
  assert.equal(isValidYouTubeVideoId('dQw4w9WgXcQ'), true);
  assert.equal(isValidYouTubeVideoId('short'), false);
  assert.equal(extractYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(
    extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'),
    'dQw4w9WgXcQ'
  );
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ'), '');
  assert.equal(buildYouTubeWatchUrl('dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
});

test('extractYouTubeChannelFromHtml and extractYouTubeChannelFromProspect find YouTube links', () => {
  const html = '<a href="https://instagram.com/co">IG</a><a href="https://www.youtube.com/@CoffeeLab">YT</a>';
  assert.equal(extractYouTubeChannelFromHtml(html), 'https://www.youtube.com/@CoffeeLab');

  assert.equal(
    extractYouTubeChannelFromProspect({
      website: 'https://coffeelab.io',
      youtubeHandle: '@CoffeeLab',
    }),
    'https://www.youtube.com/@CoffeeLab'
  );
  assert.equal(
    buildYouTubeChannelVideosUrl('@CoffeeLab'),
    'https://www.youtube.com/@CoffeeLab/videos'
  );
});

test('extractYouTubeVideoInfoFromHtml parses ytInitialData and videoId fallback', () => {
  const ytDataHtml = `
    <script>var ytInitialData = {"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[{"tabRenderer":{"content":{"richGridRenderer":{"contents":[{"richItemRenderer":{"content":{"videoRenderer":{"videoId":"abcDEF12345","title":{"runs":[{"text":"Building a Make.com Agent"}]}}}}}]}}}}]}}};</script>
  `;
  const parsed = extractYouTubeVideoInfoFromHtml(ytDataHtml);
  assert.deepEqual(parsed, {
    videoId: 'abcDEF12345',
    videoUrl: 'https://www.youtube.com/watch?v=abcDEF12345',
    videoTitle: 'Building a Make.com Agent',
  });

  const fallbackHtml = '<script>"videoId":"xyz98765432"</script>';
  assert.deepEqual(extractYouTubeVideoInfoFromHtml(fallbackHtml), {
    videoId: 'xyz98765432',
    videoUrl: 'https://www.youtube.com/watch?v=xyz98765432',
    videoTitle: '',
  });

  const lockupHtml = `
    <script>var ytInitialData = {"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[{"tabRenderer":{"content":{"richGridRenderer":{"contents":[{"richItemRenderer":{"content":{"lockupViewModel":{"contentId":"FKPw0JcmFrE","metadata":{"lockupMetadataViewModel":{"title":{"content":"Smartphone Awards 2026!"}}}}}}}]}}}}]}}};</script>
  `;
  assert.deepEqual(extractYouTubeVideoInfoFromHtml(lockupHtml), {
    videoId: 'FKPw0JcmFrE',
    videoUrl: 'https://www.youtube.com/watch?v=FKPw0JcmFrE',
    videoTitle: 'Smartphone Awards 2026!',
  });
});

test('formatYouTubeCommentTemplate expands tokens deterministically and respects freeform defaults', () => {
  assert.ok(DEFAULT_YOUTUBE_COMMENT_STYLE.includes('{channel}'));
  assert.equal(hasCustomCommentTemplateTokens('Hey {name}, loved {video}!'), true);
  assert.equal(hasCustomCommentTemplateTokens('Keep comments short and friendly'), false);

  const formatted = formatYouTubeCommentTemplate(
    'Hey {name}, loved "{video}" on {channel}! Sent from {sender}: {offer}',
    {
      contactName: 'Sam Rivera',
      companyName: 'Math With Sam',
      channelHandle: '@MathWithSam',
      videoTitle: 'Calculus Made Simple',
      senderName: 'Alex',
      offerSummary: 'We automate comment moderation.',
    }
  );

  assert.equal(
    formatted,
    'Hey Sam, loved "Calculus Made Simple" on Math With Sam! Sent from Alex: We automate comment moderation.'
  );
  assert.equal(
    formatYouTubeCommentTemplate('No tokens here', { companyName: 'Test' }),
    ''
  );
});

test('YouTube sendable guard rejects empty, short, unresolved-token, or disabled-comment prospects', () => {
  assert.equal(hasUnresolvedTemplateTokens('Hey {channel}, nice video!'), true);
  assert.equal(hasUnresolvedTemplateTokens('Loved {{video_title}}!'), true);
  assert.equal(hasUnresolvedTemplateTokens('Loved your latest Make tutorial!'), false);

  assert.equal(isNonSendableYouTubeReason('YOUTUBE_COMMENTS_DISABLED'), true);
  assert.equal(isNonSendableYouTubeReason('NO_VIDEO_FOUND: Channel has no public videos.'), true);
  assert.equal(isNonSendableYouTubeReason('commentsDisabled on this video'), true);
  assert.equal(isNonSendableYouTubeReason('Transient network timeout'), false);

  assert.equal(
    isYouTubeCommentSendable({
      status: 'drafted',
      youtubeStatus: 'drafted',
      youtubeChannelUrl: 'https://www.youtube.com/@ValidCreator',
      youtubeComment: 'Loved your recent breakdown!',
    }),
    true
  );
  assert.equal(
    isYouTubeCommentSendable({
      status: 'drafted',
      youtubeStatus: 'drafted',
      youtubeChannelUrl: 'https://www.youtube.com/@TokenCreator',
      youtubeComment: 'Hey {channel}, great video!',
    }),
    false
  );
  assert.equal(
    isYouTubeCommentSendable({
      status: 'drafted',
      youtubeStatus: 'drafted',
      youtubeChannelUrl: 'https://www.youtube.com/@ShortCreator',
      youtubeComment: 'Hi',
    }),
    false
  );
  assert.equal(
    isYouTubeCommentSendable({
      status: 'drafted',
      youtubeStatus: 'commented',
      youtubeChannelUrl: 'https://www.youtube.com/@DoneCreator',
      youtubeComment: 'Already posted',
    }),
    false
  );
  assert.equal(
    isYouTubeCommentSendable({
      status: 'archived',
      youtubeStatus: 'drafted',
      youtubeChannelUrl: 'https://www.youtube.com/@ArchivedCreator',
      youtubeComment: 'Should never mutate archived prospect',
    }),
    false
  );

  const cleared = clearProspectYouTubeComment({
    id: 'p1',
    youtubeComment: 'Bad comment',
    youtubeStatus: 'drafted',
    youtubeVideoId: 'dQw4w9WgXcQ',
  });
  assert.deepEqual(cleared, {
    id: 'p1',
    youtubeComment: '',
    youtubeStatus: 'none',
    youtubeVideoId: '',
  });

  const filtered = filterSendableYouTubeProspects(
    [
      {
        campaignId: 'c1',
        status: 'drafted',
        youtubeStatus: 'drafted',
        youtubeChannelUrl: 'https://www.youtube.com/@Alpha',
        youtubeComment: 'Great breakdown on automation!',
      },
      {
        campaignId: 'c1',
        status: 'drafted',
        youtubeStatus: 'drafted',
        youtubeChannelUrl: 'https://www.youtube.com/@Beta',
        youtubeComment: 'Hey {name} check {offer}',
      },
      {
        campaignId: 'c1',
        status: 'archived',
        youtubeStatus: 'drafted',
        youtubeChannelUrl: 'https://www.youtube.com/@ArchivedCo',
        youtubeComment: 'Valid comment text on archived record',
      },
      {
        campaignId: 'c2',
        status: 'drafted',
        youtubeStatus: 'drafted',
        youtubeChannelUrl: 'https://www.youtube.com/@OtherCamp',
        youtubeComment: 'Great video on systems!',
      },
    ],
    'c1'
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.youtubeChannelUrl, 'https://www.youtube.com/@Alpha');
});

