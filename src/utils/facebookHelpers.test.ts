import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFacebookDmUrl,
  buildFacebookPageUrl,
  extractFacebookHandleFromHtml,
  extractFacebookHandleFromProspect,
  extractHostnameFromUrl,
  isDomainCoveredByMetaAppDomains,
  isValidPsid,
  normalizeFacebookHandle,
} from './facebookHelpers.ts';
import {
  consumeOAuthState,
  createOAuthSession,
  createOAuthState,
  deleteOAuthSession,
  getAppUrl,
  getOAuthSession,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
} from '../../server/oauthHelpers.ts';

test('normalizeFacebookHandle extracts slugs, profile IDs, m.me slugs, and rejects reserved paths', () => {
  assert.equal(normalizeFacebookHandle('https://www.facebook.com/CascadeCrestRoasters/'), 'cascadecrestroasters');
  assert.equal(normalizeFacebookHandle('https://fb.com/pg/NorthstarCafe/about'), 'northstarcafe');
  assert.equal(normalizeFacebookHandle('https://www.facebook.com/profile.php?id=1000834928172'), '1000834928172');
  assert.equal(normalizeFacebookHandle('https://www.facebook.com/people/Acme-Studio/10009911223344/'), '10009911223344');
  assert.equal(normalizeFacebookHandle('https://m.me/AcmeBakery'), 'acmebakery');
  assert.equal(normalizeFacebookHandle('@MyBrandPage'), 'mybrandpage');
  assert.equal(normalizeFacebookHandle('https://www.facebook.com/groups/coffee'), '');
  assert.equal(normalizeFacebookHandle('https://www.facebook.com/reel/123456'), '');
  assert.equal(normalizeFacebookHandle('https://instagram.com/notfacebook'), '');
});

test('buildFacebookDmUrl and buildFacebookPageUrl generate safe canonical URLs', () => {
  assert.equal(buildFacebookDmUrl('https://www.facebook.com/CascadeCrest/'), 'https://m.me/cascadecrest');
  assert.equal(buildFacebookPageUrl('cascadecrest'), 'https://www.facebook.com/cascadecrest/');
  assert.equal(buildFacebookPageUrl('1000834928172'), 'https://www.facebook.com/profile.php?id=1000834928172');
  assert.equal(buildFacebookDmUrl('1000834928172'), 'https://m.me/1000834928172');
  assert.equal(
    extractFacebookHandleFromProspect({
      facebookHandle: '',
      website: 'https://www.facebook.com/SoundBeansCoffee/',
      sourceUrl: '',
    }),
    'soundbeanscoffee'
  );
  assert.equal(isValidPsid('849201938471234'), true);
  assert.equal(isValidPsid('abc'), false);
  assert.equal(isValidPsid('123'), false);
});

test('OAuth state binding prevents CSRF, wrong nonce, and replay attacks', () => {
  const { state, rawNonce } = createOAuthState();
  assert.equal(consumeOAuthState(state, 'wrong-nonce'), false);
  // Single-use: even with valid nonce, replay after consumption must fail
  assert.equal(consumeOAuthState(state, rawNonce), false);

  const fresh = createOAuthState();
  assert.equal(consumeOAuthState(fresh.state, fresh.rawNonce), true);
  assert.equal(consumeOAuthState(fresh.state, fresh.rawNonce), false);

  const expired = createOAuthState();
  assert.equal(consumeOAuthState(expired.state, expired.rawNonce, Date.now() + 20 * 60_000), false);
});

test('isAllowedRequestOrigin enforces exact APP_URL origin check', () => {
  const appUrl = getAppUrl('https://ais-dev-example.asia-east1.run.app/');
  assert.equal(appUrl, 'https://ais-dev-example.asia-east1.run.app');
  assert.equal(isAllowedRequestOrigin('https://ais-dev-example.asia-east1.run.app', appUrl), true);
  assert.equal(isAllowedRequestOrigin('https://evil.example.com', appUrl), false);
  assert.equal(isAllowedRequestOrigin(undefined, appUrl), false);
});

test('server-side OAuth session store handles TTL and deletion cleanly', () => {
  const session = createOAuthSession({
    userId: 'fb_user_1',
    userName: 'Test User',
    userAccessToken: 'secret_user_token',
    pages: [
      {
        id: '1122334455',
        name: 'My Agency Page',
        category: 'Software',
        link: 'https://www.facebook.com/myagency/',
        accessToken: 'secret_page_token',
      },
    ],
    ttlMs: 5000,
  });

  const active = getOAuthSession(session.sessionId);
  assert.ok(active);
  assert.equal(active.pages[0]?.id, '1122334455');
  assert.equal(getOAuthSession(session.sessionId, Date.now() + 6000), null);

  const session2 = createOAuthSession({
    userId: 'fb_user_2',
    userName: 'User 2',
    userAccessToken: 'tok2',
    pages: [],
  });
  deleteOAuthSession(session2.sessionId);
  assert.equal(getOAuthSession(session2.sessionId), null);
});

test('renderOAuthCallbackHtml safely serializes payload and targets window.location.origin', () => {
  const html = renderOAuthCallbackHtml({
    type: 'OAUTH_AUTH_ERROR',
    error: '</script><script>alert(1)</script>',
  });
  assert.equal(html.includes('window.location.origin'), true);
  assert.equal(html.includes('</script><script>'), false);
});

test('extractFacebookHandleFromHtml ignores pixel/sharer links and extracts Page handle', () => {
  const html = `
    <img src="https://www.facebook.com/tr?id=123456789&ev=PageView" />
    <a href="https://www.facebook.com/sharer/sharer.php?u=https://example.com">Share</a>
    <a href="https://www.facebook.com/CascadeCrestRoasters/">Follow on Facebook</a>
  `;
  assert.equal(extractFacebookHandleFromHtml(html), 'cascadecrestroasters');
});

test('isDomainCoveredByMetaAppDomains matches exact hostnames and parent domains', () => {
  const expected = extractHostnameFromUrl('https://ais-dev-ior7ueckizorexdqyqhiad-177061741328.asia-east1.run.app');
  assert.equal(expected, 'ais-dev-ior7ueckizorexdqyqhiad-177061741328.asia-east1.run.app');
  assert.equal(isDomainCoveredByMetaAppDomains(expected, []), false);
  assert.equal(isDomainCoveredByMetaAppDomains(expected, ['other.example.com']), false);
  assert.equal(
    isDomainCoveredByMetaAppDomains(expected, [
      'ais-dev-ior7ueckizorexdqyqhiad-177061741328.asia-east1.run.app',
    ]),
    true
  );
  assert.equal(isDomainCoveredByMetaAppDomains(expected, ['asia-east1.run.app']), true);
  assert.equal(
    isDomainCoveredByMetaAppDomains(expected, [
      'https://ais-dev-ior7ueckizorexdqyqhiad-177061741328.asia-east1.run.app/',
    ]),
    true
  );
});
