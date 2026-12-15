import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLUEPRINT_LIMITS,
  buildInstagramDmUrl,
  buildInstagramProfileUrl,
  buildMimeEmail,
  computePipelineMetrics,
  deduplicateLeads,
  filterProspects,
  isValidEmail,
  isValidFirestoreId,
  normalizeDomain,
  normalizeInstagramHandle,
  safeParseJsonFromModel,
  sanitizeCampaignInput,
  sanitizeProspectInput,
  toSafeExternalHref,
} from './outreachLogic.ts';
import type { Prospect } from '../types/agent.ts';

test('isValidEmail validates standard addresses and rejects malformed strings', () => {
  assert.equal(isValidEmail('founder@acme.io'), true);
  assert.equal(isValidEmail('  sales.team+us@coffee-roast.co.uk  '), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail('missing@domain'), false);
  assert.equal(isValidEmail(''), false);
});

test('isValidFirestoreId enforces blueprint regex and max length', () => {
  assert.equal(isValidFirestoreId('camp_123-abc'), true);
  assert.equal(isValidFirestoreId('bad id with spaces'), false);
  assert.equal(isValidFirestoreId('bad/slash'), false);
  assert.equal(isValidFirestoreId('a'.repeat(BLUEPRINT_LIMITS.id + 1)), false);
});

test('normalizeDomain strips protocol, www, and path', () => {
  assert.equal(normalizeDomain('https://www.ExampleCo.com/about'), 'exampleco.com');
  assert.equal(normalizeDomain('http://acme.io'), 'acme.io');
  assert.equal(normalizeDomain('sub.domain.org/contact'), 'sub.domain.org');
});

test('normalizeInstagramHandle extracts usernames from URLs and @handles and ignores reserved paths', () => {
  assert.equal(normalizeInstagramHandle('@ExtractoCoffee'), 'extractocoffee');
  assert.equal(normalizeInstagramHandle('https://www.instagram.com/upperleft.roasters/?hl=en'), 'upperleft.roasters');
  assert.equal(normalizeInstagramHandle('https://instagram.com/p/C12345/'), '');
  assert.equal(normalizeInstagramHandle('https://instagram.com/reel/abc/'), '');
  assert.equal(normalizeInstagramHandle('https://www.instagram.com/popular/fitness-instagram-influencers'), '');
  assert.equal(buildInstagramDmUrl('@extracto.coffee'), 'https://ig.me/m/extracto.coffee');
  assert.equal(buildInstagramProfileUrl('extracto.coffee'), 'https://www.instagram.com/extracto.coffee/');
});

test('deduplicateLeads removes duplicates by email, domain, or company name', () => {
  const existing = [
    {
      companyName: 'Acme Robotics',
      email: 'hi@acmerobotics.com',
      website: 'https://www.acmerobotics.com',
    },
  ];
  const incoming = [
    {
      companyName: 'Acme Robotics Inc',
      contactName: 'Jane',
      contactRole: 'CEO',
      email: 'HI@acmerobotics.com',
      website: 'https://acmerobotics.com/contact',
      location: 'Austin, TX',
      fitReason: 'Same email',
      sourceUrl: 'https://acmerobotics.com',
      sourceEngine: 'tavily' as const,
    },
    {
      companyName: 'Beacon Coffee',
      contactName: 'Sam',
      contactRole: 'Owner',
      email: 'sam@beaconcoffee.com',
      website: 'https://beaconcoffee.com',
      location: 'Seattle, WA',
      fitReason: 'New prospect',
      sourceUrl: 'https://beaconcoffee.com',
      sourceEngine: 'tavily' as const,
      instagramHandle: '@beacon.coffee',
    },
    {
      companyName: 'Beacon Coffee',
      contactName: 'Sam',
      contactRole: 'Owner',
      email: 'other@beaconcoffee.com',
      website: 'https://beaconcoffee.com',
      location: 'Seattle, WA',
      fitReason: 'Duplicate in same batch',
      sourceUrl: 'https://beaconcoffee.com',
      sourceEngine: 'tavily' as const,
    },
  ];

  const result = deduplicateLeads(existing, incoming);
  assert.equal(result.length, 1);
  assert.equal(result[0].companyName, 'Beacon Coffee');
  assert.equal(result[0].instagramHandle, 'beacon.coffee');
});

test('buildMimeEmail encodes RFC 2822 message as base64url without padding', () => {
  const raw = buildMimeEmail({
    to: 'lead@example.com',
    subject: 'Quick question — Acme',
    body: 'Hello there,\n\nLet us connect.',
    fromName: 'Alex Rivera',
  });

  assert.equal(raw.includes('+'), false);
  assert.equal(raw.includes('/'), false);
  assert.equal(raw.endsWith('='), false);

  const decoded = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(decoded, /From: "Alex Rivera" <me>/);
  assert.match(decoded, /To: lead@example\.com/);
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
  assert.match(decoded, /Hello there,/);
});

test('sanitizeCampaignInput and sanitizeProspectInput clamp fields to blueprint limits', () => {
  const campaign = sanitizeCampaignInput({
    ownerId: 'user_1',
    name: 'x'.repeat(250),
    targetAudience: 'y'.repeat(500),
    offerSummary: 'z'.repeat(1200),
    senderName: 's'.repeat(200),
    searchProvider: 'both',
    autoDraft: true,
  });
  assert.equal(campaign.name.length, BLUEPRINT_LIMITS.campaignName);
  assert.equal(campaign.targetAudience.length, BLUEPRINT_LIMITS.targetAudience);
  assert.equal(campaign.offerSummary.length, BLUEPRINT_LIMITS.offerSummary);
  assert.equal(campaign.senderName.length, BLUEPRINT_LIMITS.senderName);
  assert.equal(campaign.searchProvider, 'both');

  const allCampaign = sanitizeCampaignInput({
    ownerId: 'user_1',
    name: 'Unified Campaign',
    targetAudience: 'Math tutors',
    offerSummary: 'Automate messaging',
    senderName: 'Alex',
    searchProvider: 'all',
    autoDraft: true,
  });
  assert.equal(allCampaign.searchProvider, 'all');

  const prospect = sanitizeProspectInput({
    ownerId: 'user_1',
    campaignId: 'camp_1',
    companyName: 'c'.repeat(300),
    emailBody: 'b'.repeat(5000),
    sourceEngine: 'gemini_tavily',
    instagramHandle: 'https://instagram.com/CoffeeCo',
    instagramMessage: 'm'.repeat(1500),
  });
  assert.equal(prospect.companyName.length, BLUEPRINT_LIMITS.companyName);
  assert.equal(prospect.emailBody.length, BLUEPRINT_LIMITS.emailBody);
  assert.equal(prospect.sourceEngine, 'gemini_tavily');
  assert.equal(prospect.instagramHandle, 'coffeeco');
  assert.equal(prospect.instagramMessage.length, BLUEPRINT_LIMITS.instagramMessage);
  assert.equal(prospect.instagramStatus, 'drafted');
});

test('computePipelineMetrics and filterProspects compute accurate counts and filters', () => {
  const base: Omit<
    Prospect,
    'id' | 'status' | 'email' | 'companyName' | 'instagramHandle' | 'instagramStatus'
  > = {
    ownerId: 'u1',
    campaignId: 'c1',
    contactName: 'Alex',
    contactRole: 'Founder',
    website: 'https://example.com',
    location: 'Portland, OR',
    fitReason: 'Wholesale program',
    sourceUrl: 'https://example.com',
    sourceEngine: 'tavily',
    emailSubject: 'Hi',
    emailBody: 'Body',
    gmailMessageId: '',
    gmailThreadId: '',
    sentAtIso: '',
    replySnippet: '',
    instagramMessage: 'Hey there',
    instagramSentAtIso: '',
  };

  const list: Prospect[] = [
    { ...base, id: '1', companyName: 'Alpha Co', email: 'a@alpha.com', status: 'discovered', instagramHandle: 'alphaco', instagramStatus: 'drafted' },
    { ...base, id: '2', companyName: 'Beta Co', email: 'b@beta.com', status: 'drafted', instagramHandle: '', instagramStatus: 'none' },
    { ...base, id: '3', companyName: 'Gamma Co', email: 'bad-email', status: 'drafted', instagramHandle: 'gammaco', instagramStatus: 'sent' },
    { ...base, id: '4', companyName: 'Delta Co', email: 'd@delta.com', status: 'sent', instagramHandle: '', instagramStatus: 'none' },
    { ...base, id: '5', companyName: 'Epsilon Co', email: 'e@epsilon.com', status: 'replied', instagramHandle: '', instagramStatus: 'none' },
    { ...base, id: '6', companyName: 'Zeta Co', email: 'z@zeta.com', status: 'archived', instagramHandle: 'zetaco', instagramStatus: 'none' },
  ];

  const igCampaign = sanitizeCampaignInput({
    ownerId: 'user_1',
    name: 'IG Creators',
    targetAudience: 'Fitness coaches',
    offerSummary: 'Automate DMs',
    senderName: 'Alex',
    searchProvider: 'instagram',
    autoDraft: true,
  });
  assert.equal(igCampaign.searchProvider, 'instagram');

  const igProspect = sanitizeProspectInput({
    ownerId: 'user_1',
    campaignId: 'camp_1',
    companyName: 'Fit Coach Studio',
    sourceEngine: 'instagram',
    instagramHandle: '@FitCoachStudio',
  });
  assert.equal(igProspect.sourceEngine, 'instagram');
  assert.equal(igProspect.instagramHandle, 'fitcoachstudio');

  const metrics = computePipelineMetrics(list);
  assert.equal(metrics.total, 5);
  assert.equal(metrics.readyToDraft, 1);
  assert.equal(metrics.readyToSend, 1); // Beta Co only (Gamma has invalid email)
  assert.equal(metrics.sent, 2); // Delta + Epsilon
  assert.equal(metrics.replied, 1);
  assert.equal(metrics.replyRatePct, 50);
  assert.equal(metrics.instagramFound, 2);
  assert.equal(metrics.instagramSent, 1);

  assert.equal(filterProspects(list, 'beta', 'all').length, 1);
  assert.equal(filterProspects(list, '', 'sent').length, 1);
  assert.equal(filterProspects(list, '', 'has_ig').length, 3);
  assert.equal(filterProspects(list, 'gammaco', 'all').length, 1);

  const mixedList: Prospect[] = [
    ...list,
    {
      ...base,
      id: '7',
      companyName: 'Creator Maya',
      email: 'maya@example.com',
      status: 'drafted',
      sourceEngine: 'instagram',
      sourceUrl: 'https://www.instagram.com/mayafit/',
      website: 'https://linktr.ee/mayafit',
      instagramHandle: 'mayafit',
      instagramStatus: 'drafted',
    },
    {
      ...base,
      id: '8',
      companyName: 'Apex Math Page',
      email: '',
      status: 'drafted',
      sourceEngine: 'facebook',
      sourceUrl: 'https://www.facebook.com/ApexMathTutoring/',
      website: 'https://www.facebook.com/ApexMathTutoring/',
      instagramHandle: '',
      instagramStatus: 'none',
    },
  ];
  assert.equal(filterProspects(mixedList, '', 'instagram').length, 1);
  assert.equal(filterProspects(mixedList, '', 'instagram')[0].id, '7');
  assert.equal(filterProspects(mixedList, '', 'facebook').length, 1);
  assert.equal(filterProspects(mixedList, '', 'facebook')[0].id, '8');

  const fbProspect = sanitizeProspectInput({
    ownerId: 'user_1',
    campaignId: 'camp_1',
    companyName: 'Apex Math Page',
    sourceEngine: 'facebook',
    website: 'https://www.facebook.com/ApexMathTutoring/',
  });
  assert.equal(fbProspect.sourceEngine, 'facebook');

  const exaCampaign = sanitizeCampaignInput({
    ownerId: 'user_1',
    name: 'Exa Search',
    targetAudience: 'Math tutors',
    offerSummary: 'Automate',
    senderName: 'Alex',
    searchProvider: 'exa',
    autoDraft: true,
  });
  assert.equal(exaCampaign.searchProvider, 'exa');

  const firecrawlProspect = sanitizeProspectInput({
    ownerId: 'user_1',
    campaignId: 'camp_1',
    companyName: 'BrightSpark',
    sourceEngine: 'firecrawl',
  });
  assert.equal(firecrawlProspect.sourceEngine, 'firecrawl');
});

test('toSafeExternalHref normalizes safe URLs and rejects unsafe schemes', () => {
  assert.equal(toSafeExternalHref('https://cascadecrest.com/about'), 'https://cascadecrest.com/about');
  assert.equal(toSafeExternalHref('northstar.com'), 'https://northstar.com/');
  assert.equal(toSafeExternalHref('javascript:alert(1)'), '');
  assert.equal(toSafeExternalHref('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(toSafeExternalHref('vbscript:msgbox(1)'), '');
  assert.equal(toSafeExternalHref('/relative/path'), '');
  assert.equal(toSafeExternalHref('not a url'), '');

  const sanitized = sanitizeProspectInput({
    ownerId: 'u1',
    campaignId: 'c1',
    companyName: 'Acme',
    email: '  Team@Acme.COM ',
    website: 'javascript:alert(1)',
    sourceUrl: 'acme.com/blog',
  });
  assert.equal(sanitized.email, 'team@acme.com');
  assert.equal(sanitized.website, '');
  assert.equal(sanitized.sourceUrl, 'https://acme.com/blog');
});

test('safeParseJsonFromModel extracts JSON objects and arrays wrapped in prose or fences', () => {
  const arr = safeParseJsonFromModel<Array<{ name: string }>>(
    'Here are the results:\n```json\n[{"name":"Acme {Co}"}]\n```\nHope that helps!',
    []
  );
  assert.deepEqual(arr, [{ name: 'Acme {Co}' }]);

  const obj = safeParseJsonFromModel<{ subject?: string }>(
    'Sure!\n{"subject": "Hello [team]"}\nDone.',
    {}
  );
  assert.deepEqual(obj, { subject: 'Hello [team]' });

  assert.deepEqual(safeParseJsonFromModel('not valid json', { ok: false }), { ok: false });
  assert.deepEqual(safeParseJsonFromModel('{"wrong": "shape"}', [] as unknown[]), []);
});

test('buildMimeEmail strips CRLF/null bytes, normalizes CRLF body, and encodes non-ASCII sender names', () => {
  const raw = buildMimeEmail({
    to: 'lead@example.com\r\nBcc: evil@attacker.com',
    subject: 'Hi\0\r\nInjected: bad',
    body: 'Line 1\nLine 2\r\nLine 3',
    fromName: 'José Rivera\r\n',
  });
  const decoded = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.equal(/\r\nBcc:/i.test(decoded), false);
  assert.equal(/\r\nInjected:/i.test(decoded), false);
  assert.equal(decoded.includes('\0'), false);
  assert.match(decoded, /From: =\?UTF-8\?B\?.*?\?= <me>/);
  assert.match(decoded, /Line 1\r\nLine 2\r\nLine 3/);
});
