import test from 'node:test';
import assert from 'node:assert/strict';
import {
  interleaveLeadsByChannel,
  resolveUnifiedSourceEngine,
  summarizeDiscoveredChannels,
} from './discoveryMerge.ts';
import type { DiscoveredLead } from '../types/agent.ts';

function makeLead(overrides: Partial<DiscoveredLead>): DiscoveredLead {
  return {
    companyName: 'Acme Studio',
    contactName: 'Alex',
    contactRole: 'Founder',
    email: '',
    website: 'https://acme.example.com',
    location: 'Austin, TX',
    fitReason: 'Needs messaging automation',
    sourceUrl: 'https://acme.example.com',
    sourceEngine: 'gemini_tavily',
    ...overrides,
  };
}

test('resolveUnifiedSourceEngine identifies youtube, instagram, facebook, and web leads accurately', () => {
  assert.equal(
    resolveUnifiedSourceEngine({
      channelHint: 'youtube',
      sourceUrl: 'https://www.youtube.com/@mathwithsam',
      defaultWebEngine: 'gemini_tavily',
    }),
    'youtube'
  );

  assert.equal(
    resolveUnifiedSourceEngine({
      channelHint: '',
      sourceUrl: 'https://www.instagram.com/fitcoachmaya/',
      contactRole: 'Instagram Creator',
      defaultWebEngine: 'gemini_search',
    }),
    'instagram'
  );

  assert.equal(
    resolveUnifiedSourceEngine({
      channelHint: '',
      sourceUrl: 'https://www.facebook.com/MathTutorAcademy/',
      website: 'https://www.facebook.com/MathTutorAcademy/',
      contactRole: 'Facebook Page',
      defaultWebEngine: 'gemini_tavily',
    }),
    'facebook'
  );

  assert.equal(
    resolveUnifiedSourceEngine({
      channelHint: 'web',
      website: 'https://roasters.example.com',
      sourceUrl: 'https://roasters.example.com/about',
      contactRole: 'Founder',
      defaultWebEngine: 'gemini_tavily',
    }),
    'gemini_tavily'
  );
});

test('interleaveLeadsByChannel balances YouTube, Instagram, Facebook, and Web leads and deduplicates', () => {
  const yt = [
    makeLead({ companyName: 'YT Channel 1', website: 'https://youtube.com/@yt1', sourceEngine: 'youtube' }),
    makeLead({ companyName: 'YT Channel 2', website: 'https://youtube.com/@yt2', sourceEngine: 'youtube' }),
  ];
  const ig = [
    makeLead({ companyName: 'IG Creator 1', website: 'https://instagram.com/ig1', sourceEngine: 'instagram' }),
    makeLead({ companyName: 'YT Channel 1', website: 'https://youtube.com/@yt1', sourceEngine: 'instagram' }),
  ];
  const fb = [
    makeLead({ companyName: 'FB Page 1', website: 'https://facebook.com/profile.php?id=101', sourceEngine: 'facebook' }),
    makeLead({ companyName: 'FB Page 2', website: 'https://facebook.com/profile.php?id=202', sourceEngine: 'facebook' }),
  ];
  const web = [
    makeLead({ companyName: 'Web Biz 1', website: 'https://web1.example.com', sourceEngine: 'gemini_tavily' }),
    makeLead({ companyName: 'Web Biz 2', website: 'https://web2.example.com', sourceEngine: 'gemini_tavily' }),
  ];

  const merged = interleaveLeadsByChannel([yt, ig, fb, web], 7);
  assert.equal(merged.length, 7);
  assert.deepEqual(
    merged.map((l) => l.companyName),
    ['YT Channel 1', 'IG Creator 1', 'FB Page 1', 'Web Biz 1', 'YT Channel 2', 'FB Page 2', 'Web Biz 2']
  );
});

test('summarizeDiscoveredChannels reports active discovery engines including Facebook, Exa, and Firecrawl in canonical order', () => {
  const summary = summarizeDiscoveredChannels(
    [
      { sourceEngine: 'instagram' },
      { sourceEngine: 'facebook' },
      { sourceEngine: 'youtube' },
      { sourceEngine: 'exa' },
      { sourceEngine: 'firecrawl' },
      { sourceEngine: 'gemini_tavily' },
    ],
    [{ engine: 'gemini_url_context' }]
  );
  assert.deepEqual(summary, [
    'YouTube',
    'Instagram',
    'Facebook',
    'Exa',
    'Firecrawl',
    'Tavily',
    'Gemini Search',
  ]);
});
