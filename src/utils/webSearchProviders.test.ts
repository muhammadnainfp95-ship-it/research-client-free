import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateWebHits,
  normalizeExaResults,
  normalizeFirecrawlResults,
} from './webSearchProviders.ts';

test('normalizeExaResults parses valid Exa items and filters invalid URLs', () => {
  const normalized = normalizeExaResults([
    {
      title: 'Summit Math Tutors',
      url: 'https://summitmathtutors.example.com/contact',
      text: 'Contact us at hello@summitmathtutors.example.com or @summitmath.',
    },
    {
      title: 'Highlight fallback',
      url: 'https://instagram.com/summitmath/',
      highlights: ['DM for 1-on-1 math tutoring'],
    },
    {
      title: 'Invalid URL',
      url: 'notaurl',
      text: 'ignored',
    },
  ]);

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].engine, 'exa');
  assert.match(normalized[0].content, /hello@summitmathtutors/);
  assert.equal(normalized[1].content, 'DM for 1-on-1 math tutoring');
});

test('normalizeFirecrawlResults combines description and markdown cleanly', () => {
  const normalized = normalizeFirecrawlResults([
    {
      title: 'BrightSpark Tutoring',
      url: 'https://brightspark.example.com',
      description: 'Online STEM & Math coaching',
      markdown: 'Email: team@brightspark.example.com',
    },
    {
      title: 'Bad scheme',
      url: 'javascript:alert(1)',
      description: 'unsafe',
    },
  ]);

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].engine, 'firecrawl');
  assert.equal(
    normalized[0].content,
    'Online STEM & Math coaching — Email: team@brightspark.example.com'
  );
});

test('deduplicateWebHits removes duplicate URLs across Exa, Firecrawl, and Tavily', () => {
  const unique = deduplicateWebHits([
    {
      title: 'Acme',
      url: 'https://acme.example.com/',
      content: 'Exa snippet',
      engine: 'exa',
    },
    {
      title: 'Acme duplicate',
      url: 'https://acme.example.com',
      content: 'Firecrawl snippet',
      engine: 'firecrawl',
    },
    {
      title: 'Beta',
      url: 'https://beta.example.com',
      content: 'Tavily snippet',
      engine: 'tavily',
    },
  ]);

  assert.equal(unique.length, 2);
  assert.equal(unique[0].engine, 'exa');
  assert.equal(unique[1].engine, 'tavily');
});
