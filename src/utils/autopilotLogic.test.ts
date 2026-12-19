import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiscoveredLead, Prospect } from '../types/agent.ts';
import {
  AUTOPILOT_LIMITS,
  consumeNextKeyword,
  DISPATCH_SYNC_GRACE_MS,
  evaluateAutopilotTickPlan,
  filterAutopilotWebAndYouTubeLeads,
  filterWebOnlyEmailLeads,
  formatCombinedDispatchStatus,
  formatRemainingDuration,
  getNextRunRemainingMs,
  isCoffeeNicheKeyword,
  isScheduleDue,
  isSocialPlatformWebsite,
  mergeResearchedKeywords,
  normalizeAutopilotConfig,
  sanitizeMixedKeywords,
  selectScheduledEmailProspects,
  selectScheduledYouTubeProspects,
} from './autopilotLogic.ts';

test('normalizeAutopilotConfig clamps intervals and sanitizes keyword lists', () => {
  const cfg = normalizeAutopilotConfig({
    autopilotEnabled: true,
    keywordIntervalMinutes: 1,
    emailIntervalMinutes: 9999,
    emailsPerBatch: 250,
    keywordQueue: ['  Math Tutors  ', 'math tutors', 'x', 'SaaS Agencies'],
    usedKeywords: ['Coffee Roasters', 'coffee roasters'],
  });

  assert.equal(cfg.autopilotEnabled, true);
  assert.equal(cfg.keywordIntervalMinutes, AUTOPILOT_LIMITS.minIntervalMinutes);
  assert.equal(cfg.emailIntervalMinutes, AUTOPILOT_LIMITS.maxIntervalMinutes);
  assert.equal(cfg.emailsPerBatch, AUTOPILOT_LIMITS.maxBatchSize);
  assert.deepEqual(cfg.keywordQueue, ['Math Tutors', 'SaaS Agencies']);
  assert.deepEqual(cfg.usedKeywords, ['Coffee Roasters']);

  const defaults = normalizeAutopilotConfig({});
  assert.equal(defaults.keywordIntervalMinutes, 5);
  assert.equal(defaults.emailIntervalMinutes, 5);
  assert.equal(defaults.emailsPerBatch, AUTOPILOT_LIMITS.allAtOnceBatchSize);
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

test('filterAutopilotWebAndYouTubeLeads retains web and YouTube leads while excluding IG-only leads', () => {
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
      companyName: 'Math With Sam',
      contactName: 'Sam',
      contactRole: 'YouTube Educator',
      email: '',
      website: 'https://www.youtube.com/@MathWithSam',
      location: '120K subscribers',
      fitReason: 'Active comment section',
      sourceUrl: 'https://www.youtube.com/@MathWithSam',
      sourceEngine: 'youtube',
      youtubeChannelUrl: 'https://www.youtube.com/@MathWithSam',
      youtubeComment: 'Loved your calculus breakdown!',
    },
    {
      companyName: 'Acme Dental',
      contactName: 'Dr. Lee',
      contactRole: 'Founder',
      email: 'hello@acmedental.com',
      website: 'https://acmedental.com',
      location: 'Austin, TX',
      fitReason: 'Has official YouTube channel',
      sourceUrl: 'https://acmedental.com/contact',
      sourceEngine: 'exa',
      emailSubject: 'Automate patient follow-ups',
      emailBody: 'Email body',
      instagramHandle: 'acmedental',
      instagramMessage: 'IG DM text',
      youtubeChannelUrl: 'https://youtube.com/@AcmeDentalAustin',
      youtubeComment: 'Great patient tips video!',
    },
  ];

  const filtered = filterAutopilotWebAndYouTubeLeads(sample);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0]?.companyName, 'Math With Sam');
  assert.equal(filtered[0]?.youtubeHandle, '@MathWithSam');
  assert.equal(filtered[0]?.youtubeComment, 'Loved your calculus breakdown!');
  assert.equal(filtered[1]?.companyName, 'Acme Dental');
  assert.equal(filtered[1]?.instagramHandle, '');
  assert.equal(filtered[1]?.instagramMessage, '');
  assert.equal(filtered[1]?.youtubeChannelUrl, 'https://www.youtube.com/@AcmeDentalAustin');
});

test('selectScheduledYouTubeProspects selects active leads with YouTube channel and non-empty comment', () => {
  const base: Omit<
    Prospect,
    'id' | 'campaignId' | 'youtubeChannelUrl' | 'youtubeHandle' | 'youtubeComment' | 'youtubeStatus'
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
    sourceEngine: 'youtube',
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
    {
      ...base,
      id: '1',
      campaignId: 'c1',
      youtubeChannelUrl: 'https://www.youtube.com/@AlphaChannel',
      youtubeHandle: '@AlphaChannel',
      youtubeComment: 'Great breakdown!',
      youtubeStatus: 'drafted',
    },
    {
      ...base,
      id: '2',
      campaignId: 'c1',
      youtubeChannelUrl: 'https://www.youtube.com/@AlreadyDone',
      youtubeHandle: '@AlreadyDone',
      youtubeComment: 'Nice video',
      youtubeStatus: 'commented',
    },
    {
      ...base,
      id: '3',
      campaignId: 'c1',
      youtubeChannelUrl: 'https://www.youtube.com/@NoDraftYet',
      youtubeHandle: '@NoDraftYet',
      youtubeComment: '',
      youtubeStatus: 'none',
    },
    {
      ...base,
      id: '4',
      campaignId: 'c1',
      status: 'archived',
      youtubeChannelUrl: 'https://www.youtube.com/@ArchivedChannel',
      youtubeHandle: '@ArchivedChannel',
      youtubeComment: 'Archived',
      youtubeStatus: 'drafted',
    },
    {
      ...base,
      id: '5',
      campaignId: 'c1',
      youtubeChannelUrl: 'https://www.youtube.com/@TemplateChannel',
      youtubeHandle: '@TemplateChannel',
      youtubeComment: 'Hey {channel}, loved {video}!',
      youtubeStatus: 'drafted',
    },
  ];

  const ready = selectScheduledYouTubeProspects(list, 'c1', 5);
  assert.deepEqual(ready.map((p) => p.id), ['1']);

  const allReady = selectScheduledYouTubeProspects(list, 'c1', AUTOPILOT_LIMITS.allAtOnceBatchSize);
  assert.deepEqual(allReady.map((p) => p.id), ['1']);
});

test('evaluateAutopilotTickPlan syncs dispatch right after research when intervals match and prevents timestamp drift', () => {
  const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);
  // Prior cycle: keyword started at t0, dispatch finished 40s later at t0 + 40s.
  const lastKeywordAtIso = new Date(t0).toISOString();
  const lastEmailRunAtIso = new Date(t0 + 40_000).toISOString();

  // At t0 + 5m: keyword is due, email has 40s left (not due yet before research starts).
  const at5m = t0 + 5 * 60_000;
  const plan = evaluateAutopilotTickPlan({
    autopilotEnabled: true,
    lastKeywordAtIso,
    lastEmailRunAtIso,
    keywordIntervalMinutes: 5,
    emailIntervalMinutes: 5,
    nowMs: at5m,
  });
  assert.equal(plan.shouldRunKeyword, true);
  assert.equal(plan.shouldRunDispatch, false);

  // Research takes 25s and adds 4 leads (15s remaining on email timer <= DISPATCH_SYNC_GRACE_MS).
  assert.ok(DISPATCH_SYNC_GRACE_MS >= 60_000);
  assert.equal(plan.shouldDispatchAfterKeyword(at5m + 25_000, 4), true);

  // If 0 leads were added and email is still not due, skip post-keyword dispatch.
  assert.equal(plan.shouldDispatchAfterKeyword(at5m + 25_000, 0), false);

  // If email interval is strictly longer than keyword interval (15m vs 5m), wait until 15m elapses.
  const staggered = evaluateAutopilotTickPlan({
    autopilotEnabled: true,
    lastKeywordAtIso,
    lastEmailRunAtIso: new Date(t0 + 14 * 60_000 + 20_000).toISOString(),
    keywordIntervalMinutes: 5,
    emailIntervalMinutes: 15,
    nowMs: at5m,
  });
  assert.equal(staggered.shouldDispatchAfterKeyword(at5m + 25_000, 3), false);

  // When paused, nothing runs.
  const paused = evaluateAutopilotTickPlan({
    autopilotEnabled: false,
    lastKeywordAtIso: '',
    lastEmailRunAtIso: '',
    keywordIntervalMinutes: 5,
    emailIntervalMinutes: 5,
    nowMs: at5m,
  });
  assert.equal(paused.shouldRunKeyword, false);
  assert.equal(paused.shouldRunDispatch, false);
  assert.equal(paused.shouldDispatchAfterKeyword(at5m, 5), false);
});

test('formatCombinedDispatchStatus summarizes emails, YouTube comments, and errors clearly', () => {
  assert.equal(
    formatCombinedDispatchStatus({ sentCount: 3, commentedCount: 2 }),
    'Dispatched 3 emails and 2 YouTube comments automatically on schedule.'
  );
  assert.equal(
    formatCombinedDispatchStatus({ sentCount: 1, commentedCount: 0 }),
    'Dispatched 1 email automatically on schedule.'
  );
  assert.equal(
    formatCombinedDispatchStatus({ sentCount: 0, commentedCount: 1, firstError: '1 email failed' }),
    'Dispatched 1 YouTube comment automatically on schedule. (1 email failed)'
  );
  assert.equal(
    formatCombinedDispatchStatus({ sentCount: 0, commentedCount: 0, firstError: 'Auth required' }),
    'Auth required'
  );
});

