import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeSearchQuery,
  buildYouTubeSearchUrl,
  decodeYouTubeRedirectUrl,
  isEducationalYouTubeTopic,
  parseYouTubeAboutPage,
  parseYouTubeSearchChannels,
} from './youtubeParser.ts';

test('buildYouTubeSearchQuery preserves any YouTube niche without forcing tutor', () => {
  assert.equal(buildYouTubeSearchQuery('tech product reviewers'), 'tech product reviewers');
  assert.equal(buildYouTubeSearchQuery('fitness coaches and vloggers'), 'fitness coaches and vloggers');
  assert.equal(buildYouTubeSearchQuery('python coding tutor'), 'python coding tutor');
  assert.equal(buildYouTubeSearchQuery('   '), 'creators and business channels');
  assert.match(buildYouTubeSearchUrl('podcasts'), /search_query=podcasts.*sp=EgIQAg%3D%3D/);
  assert.equal(isEducationalYouTubeTopic('calculus lectures'), true);
  assert.equal(isEducationalYouTubeTopic('tech product unboxings'), false);
});

test('decodeYouTubeRedirectUrl unwraps YouTube redirect q parameter cleanly', () => {
  const raw =
    'https://www.youtube.com/redirect?event=channel_header\\u0026redir_token=abc\\u0026q=https%3A%2F%2Fwww.acmetutor.com%2Fcontact';
  assert.equal(decodeYouTubeRedirectUrl(raw), 'https://www.acmetutor.com/contact');
  assert.equal(decodeYouTubeRedirectUrl('https://instagram.com/acmetutor'), 'https://instagram.com/acmetutor');
  assert.equal(decodeYouTubeRedirectUrl('javascript:alert(1)'), '');
});

test('parseYouTubeSearchChannels extracts channel metadata from ytInitialData HTML', () => {
  const mockInitialData = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      channelRenderer: {
                        channelId: 'UC12345',
                        title: { simpleText: 'Calculus Made Easy' },
                        navigationEndpoint: {
                          browseEndpoint: { canonicalBaseUrl: '/@CalculusMadeEasy' },
                        },
                        subscriberCountText: { simpleText: '@CalculusMadeEasy' },
                        descriptionSnippet: {
                          runs: [{ text: 'Step by step ' }, { text: 'calculus lectures.' }],
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  };
  const html = `<html><script>var ytInitialData = ${JSON.stringify(mockInitialData)};</script></html>`;
  const channels = parseYouTubeSearchChannels(html, 5);
  assert.equal(channels.length, 1);
  assert.equal(channels[0].title, 'Calculus Made Easy');
  assert.equal(channels[0].channelUrl, 'https://www.youtube.com/@CalculusMadeEasy');
  assert.equal(channels[0].handle, '@CalculusMadeEasy');
  assert.equal(channels[0].descriptionSnippet, 'Step by step calculus lectures.');
  assert.equal(channels[0].subscriberHint, '');
});

test('parseYouTubeAboutPage extracts website, Instagram handle, email, and subscriber count', () => {
  const mockAbout = {
    metadata: {
      channelMetadataRenderer: {
        description: 'Weekly physics lectures in Urdu & English. Contact: hello@physicsacademy.org',
      },
    },
    header: {
      pageHeaderRenderer: {
        subscriberCountText: '120K subscribers',
        videoCountText: '340 videos',
      },
    },
    links: [
      {
        urlEndpoint: {
          url: 'https://www.youtube.com/redirect?q=https%3A%2F%2Fwww.instagram.com%2Fphysicsacademy.pk%2F',
        },
      },
      {
        urlEndpoint: {
          url: 'https://www.youtube.com/redirect?q=https%3A%2F%2Fphysicsacademy.org%2F',
        },
      },
    ],
  };
  const html = `<html><script>var ytInitialData = ${JSON.stringify(mockAbout)};</script></html>`;
  const details = parseYouTubeAboutPage(html);
  assert.equal(details.subscriberCount, '120K subscribers');
  assert.equal(details.videoCount, '340 videos');
  assert.equal(details.instagramHandle, 'physicsacademy.pk');
  assert.equal(details.website, 'https://physicsacademy.org/');
  assert.equal(details.email, 'hello@physicsacademy.org');
});
