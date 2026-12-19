export type SearchProvider =
  | 'all'
  | 'web_only'
  | 'tavily'
  | 'exa'
  | 'firecrawl'
  | 'gemini_search'
  | 'both'
  | 'youtube'
  | 'instagram';

export type ProspectStatus =
  | 'discovered'
  | 'drafted'
  | 'queued'
  | 'sent'
  | 'replied'
  | 'bounced'
  | 'archived';

export type SourceEngine =
  | 'tavily'
  | 'exa'
  | 'firecrawl'
  | 'gemini_search'
  | 'gemini_tavily'
  | 'youtube'
  | 'instagram'
  | 'sample';

export type InstagramStatus = 'none' | 'drafted' | 'sent';

export type YouTubeCommentStatus = 'none' | 'drafted' | 'commented';

export interface DiscoverySource {
  title: string;
  uri: string;
  engine:
    | 'tavily'
    | 'exa'
    | 'firecrawl'
    | 'gemini_search'
    | 'gemini_url_context'
    | 'youtube'
    | 'instagram';
}

export interface Campaign {
  id: string;
  ownerId: string;
  name: string;
  targetAudience: string;
  offerSummary: string;
  senderName: string;
  searchProvider: SearchProvider;
  autoDraft: boolean;
  youtubeCommentStyle?: string;
  autopilotEnabled?: boolean;
  keywordIntervalMinutes?: number;
  emailIntervalMinutes?: number;
  emailsPerBatch?: number;
  keywordQueue?: string[];
  usedKeywords?: string[];
  lastKeywordAtIso?: string;
  lastEmailRunAtIso?: string;
  createdAtIso?: string;
  updatedAtIso?: string;
}

export interface Prospect {
  id: string;
  ownerId: string;
  campaignId: string;
  companyName: string;
  contactName: string;
  contactRole: string;
  email: string;
  website: string;
  location: string;
  fitReason: string;
  sourceUrl: string;
  sourceEngine: SourceEngine;
  status: ProspectStatus;
  emailSubject: string;
  emailBody: string;
  gmailMessageId: string;
  gmailThreadId: string;
  sentAtIso: string;
  replySnippet: string;
  instagramHandle: string;
  instagramMessage: string;
  instagramStatus: InstagramStatus;
  instagramSentAtIso: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  youtubeComment?: string;
  youtubeStatus?: YouTubeCommentStatus;
  youtubeCommentedAtIso?: string;
  youtubeVideoId?: string;
  youtubeCommentId?: string;
}

export interface OutreachLog {
  id: string;
  ownerId: string;
  campaignId: string;
  prospectId: string;
  companyName: string;
  recipientEmail: string;
  subject: string;
  gmailMessageId: string;
  gmailThreadId: string;
  eventType: 'sent' | 'replied' | 'failed' | 'ig_sent' | 'yt_commented';
  note: string;
  createdAtIso?: string;
}

export interface DiscoveredLead {
  companyName: string;
  contactName: string;
  contactRole: string;
  email: string;
  website: string;
  location: string;
  fitReason: string;
  sourceUrl: string;
  sourceEngine: SourceEngine;
  emailSubject?: string;
  emailBody?: string;
  instagramHandle?: string;
  instagramMessage?: string;
  youtubeChannelUrl?: string;
  youtubeHandle?: string;
  youtubeComment?: string;
  youtubeVideoId?: string;
}

export interface PipelineMetrics {
  total: number;
  readyToDraft: number;
  readyToSend: number;
  sent: number;
  replied: number;
  replyRatePct: number;
  instagramFound: number;
  instagramSent: number;
  youtubeFound: number;
  youtubeCommented: number;
}
