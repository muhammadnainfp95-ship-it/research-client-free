import type { FacebookPageSummary, FacebookThreadSummary } from '../types/agent.ts';

export interface FacebookAuthStatus {
  configured: boolean;
  connected: boolean;
  user: { id: string; name: string } | null;
  pages: FacebookPageSummary[];
  pagesError?: string;
  oauthCallbackUri?: string;
  expectedDomain?: string;
  appId?: string;
}

export interface FacebookOAuthDiagnostics {
  configured: boolean;
  appId: string;
  appName: string;
  expectedDomain: string;
  siteUrl: string;
  oauthCallbackUri: string;
  metaAppDomains: string[];
  metaWebsiteUrl: string;
  domainRegistered: boolean | null;
  graphCheckError: string;
  hasConfigId: boolean;
}

export async function fetchFacebookAuthStatus(): Promise<FacebookAuthStatus> {
  const res = await fetch('/api/auth/facebook/status', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error('Unable to check Facebook connection status.');
  }
  return (await res.json()) as FacebookAuthStatus;
}

export async function connectFacebookOAuthPopup(): Promise<FacebookAuthStatus> {
  const width = 620;
  const height = 720;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  // Open synchronously inside the click handler so browsers never block after async fetch
  const popup = window.open(
    'about:blank',
    'prospectflow_facebook_oauth',
    `width=${width},height=${height},left=${left},top=${top},popup=yes`
  );

  if (!popup) {
    throw new Error('Popup blocked by browser. Allow popups for this site and click Connect Facebook again.');
  }

  let authUrl = '';
  try {
    const urlRes = await fetch('/api/auth/facebook/url', {
      credentials: 'include',
    });
    const urlData = (await urlRes.json()) as { url?: string; message?: string; error?: string };
    if (!urlRes.ok || !urlData.url) {
      throw new Error(
        urlData.message ||
          'Configure FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET in Settings > Secrets first.'
      );
    }
    authUrl = urlData.url;
    popup.location.href = authUrl;
  } catch (err) {
    try {
      popup.close();
    } catch {
      // Ignore popup close errors
    }
    throw err;
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', handleMessage);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
    };

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== popup) {
        return;
      }
      const data = event.data as { type?: unknown; error?: unknown } | null;
      if (!data || typeof data.type !== 'string') return;
      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // Ignore popup close errors
        }
        resolve();
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // Ignore popup close errors
        }
        reject(
          new Error(
            typeof data.error === 'string' && data.error
              ? data.error
              : 'Facebook authorization failed.'
          )
        );
      }
    };

    const pollTimer = window.setInterval(() => {
      if (popup.closed && !settled) {
        settled = true;
        cleanup();
        // Verify status in case the user finished authorization right before closing
        void fetchFacebookAuthStatus()
          .then((status) => {
            if (status.connected) resolve();
            else reject(new Error('Facebook authorization window was closed before completing login.'));
          })
          .catch(() => {
            reject(new Error('Facebook authorization window was closed.'));
          });
      }
    }, 350);

    const timeoutTimer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Facebook authorization timed out.'));
      }
    }, 180_000);

    window.addEventListener('message', handleMessage);
  });

  return fetchFacebookAuthStatus();
}

export async function disconnectFacebookOAuth(): Promise<void> {
  const res = await fetch('/api/auth/facebook/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message || 'Unable to disconnect Facebook.');
  }
}

export async function fetchFacebookPageConversations(pageId: string): Promise<{
  pageId: string;
  pageName: string;
  threads: FacebookThreadSummary[];
}> {
  const params = new URLSearchParams();
  if (pageId) params.set('pageId', pageId);
  const res = await fetch(`/api/facebook/conversations?${params.toString()}`, {
    credentials: 'include',
  });
  const data = (await res.json()) as {
    pageId?: string;
    pageName?: string;
    threads?: FacebookThreadSummary[];
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || 'Failed to load Facebook Page conversations.');
  }
  return {
    pageId: data.pageId ?? pageId,
    pageName: data.pageName ?? 'Facebook Page',
    threads: data.threads ?? [],
  };
}

export async function sendFacebookPageMessage(params: {
  pageId: string;
  psid: string;
  message: string;
}): Promise<{
  messageId: string;
  recipientId: string;
  pageId: string;
  pageName: string;
}> {
  const res = await fetch('/api/facebook/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    messageId?: string;
    recipientId?: string;
    pageId?: string;
    pageName?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || 'Failed to send Facebook Messenger message.');
  }
  return {
    messageId: data.messageId ?? '',
    recipientId: data.recipientId ?? params.psid,
    pageId: data.pageId ?? params.pageId,
    pageName: data.pageName ?? 'Facebook Page',
  };
}

export async function fetchFacebookOAuthDiagnostics(): Promise<FacebookOAuthDiagnostics> {
  const res = await fetch('/api/auth/facebook/diagnostics', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error('Unable to inspect Meta OAuth app settings.');
  }
  return (await res.json()) as FacebookOAuthDiagnostics;
}

export async function syncFacebookAppDomain(): Promise<{
  ok: boolean;
  metaAppDomains: string[];
  domainRegistered: boolean;
}> {
  const res = await fetch('/api/auth/facebook/sync-domain', {
    method: 'POST',
    credentials: 'include',
  });
  const data = (await res.json()) as {
    ok?: boolean;
    metaAppDomains?: string[];
    domainRegistered?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Unable to sync App Domain to Meta.');
  }
  return {
    ok: true,
    metaAppDomains: data.metaAppDomains ?? [],
    domainRegistered: Boolean(data.domainRegistered),
  };
}

