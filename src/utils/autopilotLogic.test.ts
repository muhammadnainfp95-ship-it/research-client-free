import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiscoveredLead, Prospect } from '../types/agent.ts';
import {
  AUTOPILOT_LIMITS,
  consumeNextKeyword,
  filterAutopilotWebAndFacebookLeads,
  filterWebOnlyEmailLeads,
  formatRemainingDuration,
  getNextRunRemainingMs,
  isCoffeeNicheKeyword,
  isScheduleDue,
  isSocialPlatformWebsite,
  matchFacebookThreadToProspect,
  mergeResearchedKeywords,
  normalizeAutopilotConfig,
  sanitizeMixedKeywords,
  selectScheduledEmailProspects,
  selectScheduledFacebookProspects,
} from './autopilotLogic.ts';

test('normalizeAutopilotConfig clamps intervals and sanitizes keyword lists', () => {
  const cfg = normalizeAutopilotConfig({
    autopilotEnabled: true,
    keywordIntervalMinutes: 1,
    emailIntervalMinutes: 9999,
    emailsPerBatch: 25,
    keywordQueue: ['  Math Tutors  ', 'math tutors', 'x', 'SaaS Agencies'],
    usedKeywords: ['Coffee Roasters', 'coffee roasters'],
  });

  assert.equal(cfg.autopilotEnabled, true);
  assert.equal(cfg.keywordIntervalMinutes, AUTOPILOT_LIMITS.minIntervalMinutes);
  assert.equal(cfg.emailIntervalMinutes, AUTOPILOT_LIMITS.maxIntervalMinutes);
  assert.equal(cfg.emailsPerBatch, AUTOPILOT_LIMITS.maxBatchSize);
  assert.deepEqual(cfg.keywordQueue, ['Math Tutors', 'SaaS Agencies']);
  assert.deepEqual(cfg.usedKeywords, ['Coffee Roasters']);
});

test('mergeResearchedKeywords deduplicates against queue, used history, and current audience', () => {
  const merged = mergeResearchedKeywords(
    ['Shopify Pet Brands'],
    ['YouTube Physics Tutors'],
    [
      'shopify pet brands',
      'YouTube Physics Tutors',
      'Independent Coffee Roasters',
      'Dental Clinics Austin',
      'Boutique Fitness Studios',
    ],
    'Independent Coffee Roasters'
  );

  assert.deepEqual(merged, [
    'Shopify Pet Brands',
    'Dental Clinics Austin',
    'Boutique Fitness Studios',
  ]);
});

test('consumeNextKeyword pops FIFO keyword and prepends to used history without duplicates', () => {
  const first = consumeNextKeyword(
    ['Dental Clinics', 'YouTube Math Tutors'],
    ['SaaS Agencies', 'Dental Clinics']
  );
  assert.equal(first.nextKeyword, 'Dental Clinics');
  assert.deepEqual(first.nextQueue, ['YouTube Math Tutors']);
  assert.deepEqual(first.nextUsed, ['Dental Clinics', 'SaaS Agencies']);

  const empty = consumeNextKeyword([], ['SaaS Agencies']);
  assert.equal(empty.nextKeyword, null);
  assert.deepEqual(empty.nextQueue, []);
  assert.deepEqual(empty.nextUsed, ['SaaS Agencies']);
});

test('isScheduleDue and getNextRunRemainingMs evaluate cadence accurately', () => {
  const now = Date.UTC(2026, 11, 13, 12, 0, 0);
  const thirtyMinAgo = new Date(now - 30 * 60_000).toISOString();
  const sixtyOneMinAgo = new Date(now - 61 * 60_000).toISOString();

  assert.equal(isScheduleDue('', 60, now), true);
  assert.equal(isScheduleDue('invalid-date', 60, now), true);
  assert.equal(isScheduleDue(thirtyMinAgo, 60, now), false);
  assert.equal(isScheduleDue(sixtyOneMinAgo, 60, now), true);

  assert.equal(getNextRunRemainingMs(thirtyMinAgo, 60, now), 30 * 60_000);
  assert.equal(getNextRunRemainingMs(sixtyOneMinAgo, 60, now), 0);
  assert.equal(formatRemainingDuration(0), 'Due now');
  assert.equal(formatRemainingDuration(65_000), '1m 05s');
  assert.equal(formatRemainingDuration(3665_000), '1h 01m');
});

test('selectScheduledEmailProspects picks only drafted/queued campaign leads with valid emails up to cap', () => {
  const base: Omit<Prospect, 'id' | 'campaignId' | 'status' | 'email' | 'emailSubject' | 'emailBody'> = {
    ownerId: 'u1',
    companyName: 'Co',
    contactName: 'Alex',
    contactRole: 'Founder',
    website: 'https://example.com',
    location: 'US',
    fitReason: 'Fit',
    sourceUrl: 'https://example.com',
    sourceEngine: 'tavily',
    gmailMessageId: '',
    gmailThreadId: '',
    sentAtIso: '',
    replySnippet: '',
    instagramHandle: '',
    instagramMessage: '',
    instagramStatus: 'none',
    instagramSentAtIso: '',
  };

  const list: Prospect[] = [
    { ...base, id: '1', campaignId: 'c1', status: 'discovered', email: 'a@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...base, id: '2', campaignId: 'c1', status: 'drafted', email: 'invalid-email', emailSubject: 'Sub', emailBody: 'Body' },
    { ...base, id: '3', campaignId: 'c2', status: 'drafted', email: 'other@co.com', emailSubject: 'Sub', emailBody: 'Body' },
    { ...base, id: '4', campaignId: 'c1', status: 'drafted', email: 'b@co.com', emailSubject: 'Sub 1', emailBody: 'Body 1' },
    { ...base, id: '5', campaignId: 'c1', status: 'queued', email: 'c@co.com', emailSubject: 'Sub 2', emailBody: 'Body 2' },
    { ...base, id: '6', campaignId: 'c1', status: 'drafted', email: 'd@co.com', emailSubject: 'Sub 3', emailBody: 'Body 3' },
  ];

  const selected = selectScheduledEmailProspects(list, 'c1', 2);
  assert.deepEqual(
    selected.map((p) => p.id),
    ['4', '5']
  );
});

test('filterWebOnlyEmailLeads excludes social channels and strips Instagram outreach fields', () => {
  assert.equal(isSocialPlatformWebsite('https://www.instagram.com/brand/'), true);
  assert.equal(isSocialPlatformWebsite('https://www.youtube.com/@creator'), true);
  assert.equal(isSocialPlatformWebsite('https://www.facebook.com/page'), true);
  assert.equal(isSocialPlatformWebsite('https://acmedental.com'), false);

  const sample: DiscoveredLead[] = [
    {
      companyName: 'IG Creator',
      contactName: 'Maya',
      contactRole: 'Instagram Creator',
      email: 'maya@example.com',
      website: 'https://www.instagram.com/maya/',
      location: 'LA',
      fitReason: 'Creator',
      sourceUrl: 'https://www.instagram.com/maya/',
      sourceEngine: 'instagram',
      emailSubject: 'Hi',
      emailBody: 'Body',
      instagramHandle: 'maya',
      instagramMessage: 'Hey on IG',
    },
    {
      companyName: 'FB Page Biz',
      contactName: 'Owner',
      contactRole: 'Facebook Page',
      email: '',
      website: 'https://www.facebook.com/fbpagebiz/',
      location: 'TX',
      fitReason: 'FB',
      sourceUrl: 'https://www.facebook.com/fbpagebiz/',
      sourceEngine: 'facebook',
      emailSubject: 'Hi',
      emailBody: 'Body',
    },
    {
      companyName: 'Acme Dental',
      contactName: 'Dr. Lee',
      contactRole: 'Founder',
      email: 'hello@acmedental.com',
      website: 'https://acmedental.com',
      location: 'Austin, TX',
      fitReason: 'Manual patient intake emails',
      sourceUrl: 'https://acmedental.com/contact',
      sourceEngine: 'exa',
      emailSubject: 'Automate patient follow-ups',
      emailBody: 'Email body',
      instagramHandle: 'acmedental',
      instagramMessage: 'IG DM text',
    },
  ];

  const filtered = filterWebOnlyEmailLeads(sample);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.companyName, 'Acme Dental');
  assert.equal(filtered[0]?.instagramHandle, '');
  assert.equal(filtered[0]?.instagramMessage, '');
  assert.equal(filtered[0]?.email, 'hello@acmedental.com');
});

test('sanitizeMixedKeywords filters coffee-anchored niches when excludeCoffee is enabled', () => {
  assert.equal(isCoffeeNicheKeyword('Independent coffee roasters'), true);
  assert.equal(isCoffeeNicheKeyword('Boutique Espresso Cafes'), true);
  assert.equal(isCoffeeNicheKeyword('Austin dental clinics'), false);

  const raw = [
    'Specialty coffee roasters',
    'Austin dental clinics',
    'Local espresso cafes',
    'Shopify skincare brands',
    'B2B logistics agencies',
    'Boutique accounting firms',
  ];

  const mixed = sanitizeMixedKeywords(raw, 4, undefined, { excludeCoffee: true });
  assert.deepEqual(mixed, [
    'Austin dental clinics',
    'Shopify skincare brands',
    'B2B logistics agencies',
    'Boutique accounting firms',
  ]);

  const explicitCoffee = sanitizeMixedKeywords(raw, 3, undefined, { excludeCoffee: false });
  assert.deepEqual(explicitCoffee, [
    'Specialty coffee roasters',
    'Austin dental clinics',
    'Local espresso cafes',
  ]);
});

test('filterAutopilotWebAndFacebookLeads retains web and Facebook leads while excluding IG/YT', () => {
  const sample: DiscoveredLead[] = [
    {
      companyName: 'IG Creator',
      contactName: 'Maya',
      contactRole: 'Instagram Creator',
      email: 'maya@example.com',
      website: 'https://www.instagram.com/maya/',
      location: 'LA',
      fitReason: 'Creator',
      sourceUrl: 'https://www.instagram.com/maya/',
      sourceEngine: 'instagram',
      emailSubject: 'Hi',
      emailBody: 'Body',
      instagramHandle: 'maya',
      instagramMessage: 'Hey on IG',
    },
    {
      companyName: 'FB Page Biz',
      contactName: 'Owner',
      contactRole: 'Facebook Page',
      email: '',
      website: 'https://www.facebook.com/fbpagebiz/',
      location: 'TX',
      fitReason: 'FB',
      sourceUrl: 'https://www.facebook.com/fbpagebiz/',
      sourceEngine: 'facebook',
      emailSubject: '',
      emailBody: '',
      facebookHandle: 'fbpagebiz',
      facebookMessage: 'Hi on Messenger!',
    },
    {
      companyName: 'Acme Dental',
      contactName: 'Dr. Lee',
      contactRole: 'Founder',
      email: 'hello@acmedental.com',
      website: 'https://acmedental.com',
      location: 'Austin, TX',
      fitReason: 'Manual patient intake emails',
      sourceUrl: 'https://acmedental.com/contact',
      sourceEngine: 'exa',
      emailSubject: 'Automate patient follow-ups',
      emailBody: 'Email body',
      instagramHandle: 'acmedental',
      instagramMessage: 'IG DM text',
      facebookHandle: 'https://facebook.com/AcmeDentalAustin',
      facebookMessage: 'FB DM text',
    },
  ];

  const filtered = filterAutopilotWebAndFacebookLeads(sample);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0]?.companyName, 'FB Page Biz');
  assert.equal(filtered[0]?.facebookHandle, 'fbpagebiz');
  assert.equal(filtered[0]?.facebookMessage, 'Hi on Messenger!');
  assert.equal(filtered[1]?.companyName, 'Acme Dental');
  assert.equal(filtered[1]?.instagramHandle, '');
  assert.equal(filtered[1]?.instagramMessage, '');
  assert.equal(filtered[1]?.facebookHandle, 'acmedentalaustin');
});

test('selectScheduledFacebookProspects prioritizes PSID-ready leads and skips already-sent', () => {
  const base: Omit<
    Prospect,
    'id' | 'campaignId' | 'facebookHandle' | 'facebookPsid' | 'facebookMessage' | 'facebookStatus'
  > = {
    ownerId: 'u1',
    companyName: 'Co',
    contactName: 'Alex',
    contactRole: 'Founder',
    email: '',
    website: 'https://example.com',
    location: 'US',
    fitReason: 'Fit',
    sourceUrl: 'https://example.com',
    sourceEngine: 'facebook',
    status: 'drafted',
    emailSubject: '',
    emailBody: '',
    gmailMessageId: '',
    gmailThreadId: '',
    sentAtIso: '',
    replySnippet: '',
    instagramHandle: '',
    instagramMessage: '',
    instagramStatus: 'none',
    instagramSentAtIso: '',
  };

  const list: Prospect[] = [
    { ...base, id: '1', campaignId: 'c1', facebookHandle: 'coldpage', facebookPsid: '', facebookMessage: 'Hello', facebookStatus: 'drafted' },
    { ...base, id: '2', campaignId: 'c1', facebookHandle: 'sentpage', facebookPsid: '9876543210', facebookMessage: 'Hello', facebookStatus: 'sent' },
    { ...base, id: '3', campaignId: 'c1', facebookHandle: 'apipage', facebookPsid: '1234567890', facebookMessage: 'Hello API', facebookStatus: 'drafted' },
    { ...base, id: '4', campaignId: 'c1', facebookHandle: 'nodraft', facebookPsid: '1122334455', facebookMessage: '', facebookStatus: 'none' },
  ];

  const allReady = selectScheduledFacebookProspects(list, 'c1', 5, false);
  assert.deepEqual(allReady.map((p) => p.id), ['3', '1']);

  const apiOnly = selectScheduledFacebookProspects(list, 'c1', 5, true);
  assert.deepEqual(apiOnly.map((p) => p.id), ['3']);
});

test('matchFacebookThreadToProspect matches unambiguous participant names', () => {
  const prospect: Prospect = {
    id: 'p1',
    ownerId: 'u1',
    campaignId: 'c1',
    companyName: 'Cascade Crest Roasters',
    contactName: 'Hannah Lin',
    contactRole: 'Wholesale',
    email: '',
    website: 'https://facebook.com/cascadecrestroast',
    location: 'OR',
    fitReason: 'Fit',
    sourceUrl: 'https://facebook.com/cascadecrestroast',
    sourceEngine: 'facebook',
    status: 'drafted',
    emailSubject: '',
    emailBody: '',
    gmailMessageId: '',
    gmailThreadId: '',
    sentAtIso: '',
    replySnippet: '',
    instagramHandle: '',
    instagramMessage: '',
    instagramStatus: 'none',
    instagramSentAtIso: '',
    facebookHandle: 'cascadecrestroast',
    facebookMessage: 'Hi',
    facebookStatus: 'drafted',
  };

  const matched = matchFacebookThreadToProspect(prospect, [
    { conversationId: 't1', psid: '9988776655', participantName: 'Cascade Crest Roasters', updatedTime: '', snippet: 'Hi' },
    { conversationId: 't2', psid: '1122334455', participantName: 'Other Cafe', updatedTime: '', snippet: 'Hey' },
  ]);
  assert.equal(matched?.psid, '9988776655');
});
