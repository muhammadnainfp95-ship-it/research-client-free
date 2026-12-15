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
  | 'facebook'
  | 'sample';

export type InstagramStatus = 'none' | 'drafted' | 'sent';

export type FacebookStatus = 'none' | 'drafted' | 'sent';

export interface FacebookPageSummary {
  id: string;
  name: string;
  category: string;
  link: string;
}

export interface FacebookThreadSummary {
  conversationId: string;
  psid: string;
  participantName: string;
  snippet: string;
  updatedTime: string;
}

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
    | 'instagram'
    | 'facebook';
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
  facebookHandle?: string;
  facebookMessage?: string;
  facebookStatus?: FacebookStatus;
  facebookSentAtIso?: string;
  facebookPsid?: string;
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
  eventType: 'sent' | 'replied' | 'failed' | 'ig_sent' | 'fb_sent';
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
  facebookHandle?: string;
  facebookMessage?: string;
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
  facebookFound?: number;
  facebookSent?: number;
}

export type ChatbotModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';

export type ChatbotRoleId = 'strategist' | 'copywriter' | 'pricing_coach';

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'model';
  text: string;
  model?: ChatbotModelId;
  createdAtIso: string;
}

export interface ChatSession {
  id: string;
  ownerId: string;
  title: string;
  roleId: ChatbotRoleId;
  model: ChatbotModelId;
  updatedAtIso: string;
  messages: ChatMessageItem[];
}

export type KnowledgeMediaType = 'text' | 'image' | 'audio';

export interface KnowledgeItem {
  id: string;
  ownerId: string;
  title: string;
  category: 'case_study' | 'offer' | 'play' | 'asset';
  content: string;
  mediaType: KnowledgeMediaType;
  mediaName?: string;
  mediaMimeType?: string;
  embedding: number[];
  createdAtIso: string;
}

