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
  getSendableEmailProspects,
  isEmailReadyToSend,
  isValidEmail,
  isValidFirestoreId,
  normalizeDomain,
  normalizeInstagramHandle,
  runWithConcurrency,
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

test('deduplicateLeads removes duplicates by email, domain, or company name and preserves YouTube handles', () => {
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
      youtubeChannelUrl: 'https://www.youtube.com/@BeaconCoffee/videos',
      youtubeComment: 'Great pour-over series!',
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
  assert.equal(result[0].youtubeChannelUrl, 'https://www.youtube.com/@BeaconCoffee');
  assert.equal(result[0].youtubeHandle, '@BeaconCoffee');
  assert.equal(result[0].youtubeComment, 'Great pour-over series!');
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

test('sanitizeCampaignInput and sanitizeProspectInput clamp fields including YouTube fields to blueprint limits', () => {
  const campaign = sanitizeCampaignInput({
    ownerId: 'user_1',
    name: 'x'.repeat(250),
    targetAudience: 'y'.repeat(500),
    offerSummary: 'z'.repeat(1200),
    senderName: 's'.repeat(200),
    searchProvider: 'both',
    autoDraft: true,
    youtubeCommentStyle: 'c'.repeat(800),
  });
  assert.equal(campaign.name.length, BLUEPRINT_LIMITS.campaignName);
  assert.equal(campaign.targetAudience.length, BLUEPRINT_LIMITS.targetAudience);
  assert.equal(campaign.offerSummary.length, BLUEPRINT_LIMITS.offerSummary);
  assert.equal(campaign.senderName.length, BLUEPRINT_LIMITS.senderName);
  assert.equal(campaign.youtubeCommentStyle.length, BLUEPRINT_LIMITS.youtubeCommentStyle);
  assert.equal(campaign.searchProvider, 'both');

  const prospect = sanitizeProspectInput({
    ownerId: 'user_1',
    campaignId: 'camp_1',
    companyName: 'c'.repeat(300),
    emailBody: 'b'.repeat(5000),
    sourceEngine: 'gemini_tavily',
    instagramHandle: 'https://instagram.com/CoffeeCo',
    instagramMessage: 'm'.repeat(1500),
    youtubeChannelUrl: 'https://youtube.com/@CoffeeChannel/videos',
    youtubeComment: 'y'.repeat(1400),
  });
  assert.equal(prospect.companyName.length, BLUEPRINT_LIMITS.companyName);
  assert.equal(prospect.emailBody.length, BLUEPRINT_LIMITS.emailBody);
  assert.equal(prospect.sourceEngine, 'gemini_tavily');
  assert.equal(prospect.instagramHandle, 'coffeeco');
  assert.equal(prospect.instagramMessage.length, BLUEPRINT_LIMITS.instagramMessage);
  assert.equal(prospect.instagramStatus, 'drafted');
  assert.equal(prospect.youtubeChannelUrl, 'https://www.youtube.com/@CoffeeChannel');
  assert.equal(prospect.youtubeHandle, '@CoffeeChannel');
  assert.equal(prospect.youtubeComment.length, BLUEPRINT_LIMITS.youtubeComment);
  assert.equal(prospect.youtubeStatus, 'drafted');
});

test('computePipelineMetrics and filterProspects compute accurate YouTube and email counts', () => {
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
    youtubeChannelUrl: '',
    youtubeHandle: '',
    youtubeComment: '',
    youtubeStatus: 'none',
    youtubeCommentedAtIso: '',
    youtubeVideoId: '',
    youtubeCommentId: '',
  };

  const list: Prospect[] = [
    {
      ...base,
      id: '1',
      companyName: 'Alpha Co',
      email: 'a@alpha.com',
      status: 'discovered',
      instagramHandle: 'alphaco',
      instagramStatus: 'drafted',
      youtubeChannelUrl: 'https://www.youtube.com/@AlphaCo',
      youtubeHandle: '@AlphaCo',
      youtubeComment: 'Great channel!',
      youtubeStatus: 'drafted',
    },
    { ...base, id: '2', companyName: 'Beta Co', email: 'b@beta.com', status: 'drafted', instagramHandle: '', instagramStatus: 'none' },
    {
      ...base,
      id: '3',
      companyName: 'Gamma Co',
      email: 'bad-email',
      status: 'drafted',
      instagramHandle: 'gammaco',
      instagramStatus: 'sent',
      youtubeChannelUrl: 'https://www.youtube.com/@GammaCo',
      youtubeHandle: '@GammaCo',
      youtubeComment: 'Nice video!',
      youtubeStatus: 'commented',
    },
    { ...base, id: '4', companyName: 'Delta Co', email: 'd@delta.com', status: 'sent', instagramHandle: '', instagramStatus: 'none' },
    { ...base, id: '5', companyName: 'Epsilon Co', email: 'e@epsilon.com', status: 'replied', instagramHandle: '', instagramStatus: 'none' },
    { ...base, id: '6', companyName: 'Zeta Co', email: 'z@zeta.com', status: 'archived', instagramHandle: 'zetaco', instagramStatus: 'none' },
  ];

  const metrics = computePipelineMetrics(list);
  assert.equal(metrics.total, 5);
  assert.equal(metrics.readyToDraft, 1);
  assert.equal(metrics.readyToSend, 1);
  assert.equal(metrics.sent, 2);
  assert.equal(metrics.replied, 1);
  assert.equal(metrics.replyRatePct, 50);
  assert.equal(metrics.instagramFound, 2);
  assert.equal(metrics.instagramSent, 1);
  assert.equal(metrics.youtubeFound, 2);
  assert.equal(metrics.youtubeCommented, 1);

  assert.equal(filterProspects(list, 'beta', 'all').length, 1);
  assert.equal(filterProspects(list, '', 'sent').length, 1);
  assert.equal(filterProspects(list, '', 'has_ig').length, 3);
  assert.equal(filterProspects(list, '', 'youtube').length, 2);
  assert.equal(filterProspects(list, 'gammaco', 'all').length, 1);
  assert.equal(filterProspects(list, '@alphaco', 'youtube').length, 1);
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

test('getSendableEmailProspects and runWithConcurrency handle batch outreach reliably', async () => {
  const sampleBase = {
    ownerId: 'u1',
    campaignId: 'c1',
    companyName: 'Co',
    contactName: 'Alex',
    contactRole: 'Founder',
    website: 'https://example.com',
    location: 'US',
    fitReason: 'Fit',
    sourceUrl: 'https://example.com',
    sourceEngine: 'tavily' as const,
    gmailMessageId: '',
    gmailThreadId: '',
    sentAtIso: '',
    replySnippet: '',
    instagramHandle: '',
    instagramMessage: '',
    instagramStatus: 'none' as const,
    instagramSentAtIso: '',
  };

  const sendablePool: Prospect[] = [
    { ...sampleBase, id: '1', status: 'drafted', email: 'a@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '2', status: 'queued', email: 'b@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '3', status: 'sent', email: 'c@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '4', status: 'drafted', email: 'bad', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '5', status: 'drafted', email: 'missing@co.com', emailSubject: '   ', emailBody: 'Body' },
    { ...sampleBase, id: '6', status: 'queued', email: 'nobody@co.com', emailSubject: 'Sub', emailBody: '' },
    { ...sampleBase, id: '7', status: 'discovered', email: 'disc@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '8', status: 'bounced', email: 'bounce@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '9', status: 'replied', email: 'reply@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...sampleBase, id: '10', status: 'archived', email: 'arch@co.com', emailSubject: 'Sub', emailBody: 'Body' },
  ];

  const candidates = getSendableEmailProspects(sendablePool);
  assert.deepEqual(candidates.map((p) => p.id), ['1', '2']);
  assert.equal(computePipelineMetrics(sendablePool).readyToSend, candidates.length);
  assert.equal(isEmailReadyToSend(sendablePool[0]), true);
  assert.equal(isEmailReadyToSend(sendablePool[4]), false);
  assert.equal(isEmailReadyToSend(sendablePool[6]), false);

  const settled = await runWithConcurrency([1, 2, 3, 4], 3, async (num) => {
    if (num === 3) throw new Error('boom');
    return num * 10;
  });
  assert.equal(settled.length, 4);
  assert.deepEqual(settled[0], { status: 'fulfilled', value: 10 });
  assert.deepEqual(settled[1], { status: 'fulfilled', value: 20 });
  assert.equal(settled[2].status, 'rejected');
  assert.deepEqual(settled[3], { status: 'fulfilled', value: 40 });
});
