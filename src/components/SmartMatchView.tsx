import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowRight,
  FileAudio,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { KnowledgeItem, KnowledgeMediaType, Prospect } from '../types/agent.ts';

export interface SmartMatchResult {
  id: string;
  sourceType: 'prospect' | 'knowledge';
  title: string;
  subtitle: string;
  snippet: string;
  matchPercent: number;
  prospect?: Prospect;
  knowledgeItem?: KnowledgeItem;
}

interface SmartMatchViewProps {
  prospects: Prospect[];
  knowledgeItems: KnowledgeItem[];
  onInspectProspect: (prospectId: string) => void;
  onAddKnowledgeItem: (item: {
    title: string;
    category: KnowledgeItem['category'];
    content: string;
    mediaType: KnowledgeMediaType;
    mediaName?: string;
    mediaMimeType?: string;
    mediaBase64?: string;
  }) => Promise<void>;
  onDeleteKnowledgeItem: (itemId: string) => Promise<void>;
  onCacheProspectEmbeddings: (updates: Array<{ id: string; embedding: number[] }>) => void;
  prospectEmbeddings: Record<string, number[]>;
}

const ACCEPTED_FILE_TYPES =
  'image/png,image/jpeg,image/webp,audio/mpeg,audio/mp3,audio/wav,audio/webm,audio/ogg';

function readFileAsBase64(
  file: File
): Promise<{ base64: string; mimeType: string; mediaType: KnowledgeMediaType }> {
  return new Promise((resolve, reject) => {
    if (file.size > 4 * 1024 * 1024) {
      reject(new Error('Please choose an image or audio file under 4 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      const mimeType = file.type || 'application/octet-stream';
      const mediaType: KnowledgeMediaType = mimeType.startsWith('audio/')
        ? 'audio'
        : mimeType.startsWith('image/')
        ? 'image'
        : 'text';
      resolve({ base64, mimeType, mediaType });
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export function SmartMatchView({
  prospects,
  knowledgeItems,
  onInspectProspect,
  onAddKnowledgeItem,
  onDeleteKnowledgeItem,
  onCacheProspectEmbeddings,
  prospectEmbeddings,
}: SmartMatchViewProps) {
  const [queryText, setQueryText] = useState('');
  const [queryMedia, setQueryMedia] = useState<{
    name: string;
    mimeType: string;
    mediaType: KnowledgeMediaType;
    base64: string;
  } | null>(null);

  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [results, setResults] = useState<SmartMatchResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const [itemTitle, setItemTitle] = useState('');
  const [itemCategory, setItemCategory] = useState<KnowledgeItem['category']>('case_study');
  const [itemContent, setItemContent] = useState('');
  const [itemMedia, setItemMedia] = useState<{
    name: string;
    mimeType: string;
    mediaType: KnowledgeMediaType;
    base64: string;
  } | null>(null);
  const [isIndexingItem, setIsIndexingItem] = useState(false);
  const [itemNotice, setItemNotice] = useState('');
  const [itemError, setItemError] = useState('');

  const handleQueryFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSearchError('');
    try {
      const parsed = await readFileAsBase64(file);
      if (parsed.mediaType === 'text') {
        setSearchError('Unsupported file format. Upload a PNG/JPG/WebP image or MP3/WAV/WebM audio.');
        return;
      }
      setQueryMedia({
        name: file.name,
        mimeType: parsed.mimeType,
        mediaType: parsed.mediaType,
        base64: parsed.base64,
      });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to attach file.');
    }
  };

  const handleItemFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setItemNotice('');
    setItemError('');
    try {
      const parsed = await readFileAsBase64(file);
      if (parsed.mediaType === 'text') {
        setItemError('Upload a PNG/JPG/WebP image or MP3/WAV/WebM audio file.');
        return;
      }
      setItemMedia({
        name: file.name,
        mimeType: parsed.mimeType,
        mediaType: parsed.mediaType,
        base64: parsed.base64,
      });
    } catch (err) {
      setItemError(err instanceof Error ? err.message : 'Unable to read attachment.');
    }
  };

  const handleRunSmartMatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!queryText.trim() && !queryMedia) {
      setSearchError('Enter a search phrase or attach an image/audio file to match.');
      return;
    }

    setIsSearching(true);
    setSearchError('');

    try {
      const prospectCandidates = prospects.slice(0, 12).map((p) => ({
        id: `prospect:${p.id}`,
        text: [
          p.companyName,
          p.contactName,
          p.contactRole,
          p.location,
          p.fitReason,
          p.website,
        ]
          .filter(Boolean)
          .join(' — '),
        embedding: prospectEmbeddings[p.id],
      }));

      const knowledgeCandidates = knowledgeItems.slice(0, 8).map((k) => ({
        id: `knowledge:${k.id}`,
        text: `${k.title}\n${k.content}`,
        embedding: k.embedding.length > 0 ? k.embedding : undefined,
      }));

      const allItems = [...prospectCandidates, ...knowledgeCandidates];
      if (allItems.length === 0) {
        setResults([]);
        setHasSearched(true);
        return;
      }

      const res = await fetch('/api/match/rank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queryText: queryText.trim(),
          queryMedia: queryMedia
            ? { data: queryMedia.base64, mimeType: queryMedia.mimeType }
            : undefined,
          items: allItems,
        }),
      });

      const data = (await res.json()) as {
        results?: Array<{ id: string; matchPercent: number; score: number; embedding: number[] }>;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.message || 'Smart Match failed.');
      }

      const cachedUpdates: Array<{ id: string; embedding: number[] }> = [];
      const mapped: SmartMatchResult[] = [];

      for (const hit of data.results ?? []) {
        if (hit.id.startsWith('prospect:')) {
          const pId = hit.id.slice('prospect:'.length);
          const prospect = prospects.find((p) => p.id === pId);
          if (!prospect) continue;
          if (!prospectEmbeddings[pId] && hit.embedding?.length) {
            cachedUpdates.push({ id: pId, embedding: hit.embedding });
          }
          mapped.push({
            id: hit.id,
            sourceType: 'prospect',
            title: prospect.companyName,
            subtitle:
              [prospect.contactRole, prospect.location].filter(Boolean).join(' · ') || 'Prospect',
            snippet: prospect.fitReason || prospect.website,
            matchPercent: hit.matchPercent,
            prospect,
          });
        } else if (hit.id.startsWith('knowledge:')) {
          const kId = hit.id.slice('knowledge:'.length);
          const item = knowledgeItems.find((k) => k.id === kId);
          if (!item) continue;
          mapped.push({
            id: hit.id,
            sourceType: 'knowledge',
            title: item.title,
            subtitle: item.category.replace('_', ' '),
            snippet: item.content,
            matchPercent: hit.matchPercent,
            knowledgeItem: item,
          });
        }
      }

      if (cachedUpdates.length > 0) {
        onCacheProspectEmbeddings(cachedUpdates);
      }
      setResults(mapped);
      setHasSearched(true);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Semantic matching failed.');
    } finally {
      setIsSearching(false);
    }
  };

  const handleAddItemSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!itemTitle.trim() || (!itemContent.trim() && !itemMedia)) {
      setItemNotice('');
      setItemError('Enter a title and text description (or attach an image/audio file).');
      return;
    }

    setIsIndexingItem(true);
    setItemNotice('');
    setItemError('');
    try {
      await onAddKnowledgeItem({
        title: itemTitle.trim(),
        category: itemCategory,
        content: itemContent.trim() || `${itemMedia?.name ?? 'Media asset'} reference`,
        mediaType: itemMedia?.mediaType ?? 'text',
        mediaName: itemMedia?.name ?? '',
        mediaMimeType: itemMedia?.mimeType ?? '',
        mediaBase64: itemMedia?.base64,
      });
      setItemTitle('');
      setItemContent('');
      setItemMedia(null);
      setItemNotice('Indexed with gemini-embedding-2.');
    } catch (err) {
      setItemError(err instanceof Error ? err.message : 'Could not index item.');
    } finally {
      setIsIndexingItem(false);
    }
  };

  const visibleResults = results
    .map((res) => {
      if (res.sourceType === 'prospect' && res.prospect) {
        const live = prospects.find((p) => p.id === res.prospect!.id);
        return live ? { ...res, prospect: live, title: live.companyName } : null;
      }
      if (res.sourceType === 'knowledge' && res.knowledgeItem) {
        const live = knowledgeItems.find((k) => k.id === res.knowledgeItem!.id);
        return live ? { ...res, knowledgeItem: live, title: live.title } : null;
      }
      return res;
    })
    .filter((r): r is SmartMatchResult => r !== null);

  return (
    <div className="space-y-6">
      <section className="bg-white border border-[#E2DFD7] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-[#141517]">
              Smart Search &amp; Multimodal Match
            </h2>
            <p className="text-xs text-zinc-600 mt-0.5">
              Rank prospects and case studies by semantic meaning using{' '}
              <span className="font-mono">gemini-embedding-2</span> across text, screenshots, or audio pitches.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleRunSmartMatch(e)} className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <label htmlFor="smart-match-query" className="sr-only">
                Semantic search query
              </label>
              <input
                id="smart-match-query"
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="e.g. creators needing multilingual comment automation or brands overwhelmed by DMs"
                maxLength={2000}
                className="w-full h-10 pl-9 pr-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
              />
            </div>

            <label className="h-10 px-3.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
              <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Attach Image / Audio</span>
              <input
                type="file"
                accept={ACCEPTED_FILE_TYPES}
                onChange={(e) => void handleQueryFileChange(e)}
                className="sr-only"
              />
            </label>

            <button
              type="submit"
              disabled={isSearching}
              className="h-10 px-5 text-xs sm:text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Matching...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                  <span>Run Smart Match</span>
                </>
              )}
            </button>
          </div>

          {queryMedia && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-teal-50 border border-teal-200 rounded-lg text-xs text-teal-900">
              {queryMedia.mediaType === 'audio' ? (
                <FileAudio className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="truncate max-w-[240px]">{queryMedia.name}</span>
              <button
                type="button"
                onClick={() => setQueryMedia(null)}
                aria-label="Remove attached query media"
                className="p-0.5 hover:text-[#0F766E]"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {searchError && (
            <p
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
            >
              {searchError}
            </p>
          )}
        </form>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section
          aria-label="Semantic match results"
          className="lg:col-span-7 bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-4 h-fit"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-[#141517]">
              Ranked Matches {hasSearched ? `(${visibleResults.length})` : ''}
            </h3>
            <span className="text-xs text-zinc-500">
              Cosine similarity · {prospects.length} prospects + {knowledgeItems.length} briefs
            </span>
          </div>

          {!hasSearched ? (
            <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-5 text-xs text-zinc-600 leading-relaxed">
              Enter what kind of client problem, industry, or automation offer you want to match—or attach a prospect screenshot or voice pitch audio—and click{' '}
              <span className="font-semibold text-[#141517]">Run Smart Match</span>.
            </div>
          ) : visibleResults.length === 0 ? (
            <div className="bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg p-5 text-xs text-zinc-600">
              No candidates available to rank yet. Add prospects or knowledge briefs first.
            </div>
          ) : (
            <div className="divide-y divide-[#E2DFD7]">
              {visibleResults.map((res) => (
                <div key={res.id} className="py-3.5 first:pt-0 last:pb-0 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-medium text-zinc-600 bg-[#F5F4EF] border border-[#E2DFD7] px-2 py-0.5 rounded capitalize">
                          {res.sourceType === 'prospect' ? 'Prospect' : res.subtitle}
                        </span>
                        <h4 className="text-sm font-semibold text-[#141517] truncate">
                          {res.title}
                        </h4>
                      </div>
                      {res.sourceType === 'prospect' && (
                        <p className="text-xs text-zinc-500 mt-0.5">{res.subtitle}</p>
                      )}
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#0F766E] tabular-nums shrink-0">
                      {res.matchPercent}% match
                    </span>
                  </div>

                  <div className="w-full h-1.5 bg-[#F5F4EF] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#0F766E] rounded-full transition-all"
                      style={{ width: `${Math.max(4, res.matchPercent)}%` }}
                    />
                  </div>

                  <p className="text-xs text-zinc-600 leading-relaxed line-clamp-3">
                    {res.snippet}
                  </p>

                  {res.prospect && (
                    <button
                      type="button"
                      onClick={() => onInspectProspect(res.prospect!.id)}
                      className="text-xs font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1"
                    >
                      <span>Inspect in Pipeline</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          aria-label="Indexed knowledge library"
          className="lg:col-span-5 bg-white border border-[#E2DFD7] rounded-xl p-5 space-y-4 h-fit"
        >
          <div>
            <h3 className="font-display text-sm font-semibold text-[#141517]">
              Automation Briefs &amp; Assets
            </h3>
            <p className="text-xs text-zinc-500 mt-0.5">
              Index text, images, or audio pitches for instant semantic matching.
            </p>
          </div>

          <form
            onSubmit={(e) => void handleAddItemSubmit(e)}
            className="space-y-3 pb-4 border-b border-[#E2DFD7]"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="kb-title" className="block text-xs font-medium text-zinc-700">
                  Title
                </label>
                <input
                  id="kb-title"
                  type="text"
                  value={itemTitle}
                  onChange={(e) => setItemTitle(e.target.value)}
                  placeholder="e.g. IG DM Lead Bot"
                  maxLength={140}
                  className="w-full h-9 px-3 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="kb-category" className="block text-xs font-medium text-zinc-700">
                  Category
                </label>
                <select
                  id="kb-category"
                  value={itemCategory}
                  onChange={(e) => setItemCategory(e.target.value as KnowledgeItem['category'])}
                  className="w-full h-9 px-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E]"
                >
                  <option value="case_study">Case Study</option>
                  <option value="offer">Offer Pitch</option>
                  <option value="play">Outreach Play</option>
                  <option value="asset">Media Asset</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="kb-content" className="block text-xs font-medium text-zinc-700">
                Description or notes
              </label>
              <textarea
                id="kb-content"
                rows={3}
                value={itemContent}
                onChange={(e) => setItemContent(e.target.value)}
                placeholder="Describe who this fits, what it automates, and outcomes..."
                maxLength={4000}
                className="w-full p-2.5 text-xs bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white resize-y"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="h-8 px-2.5 text-xs font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{itemMedia ? itemMedia.name : 'Optional Image / Audio'}</span>
                <input
                  type="file"
                  accept={ACCEPTED_FILE_TYPES}
                  onChange={(e) => void handleItemFileChange(e)}
                  className="sr-only"
                />
              </label>

              <button
                type="submit"
                disabled={isIndexingItem}
                className="h-8 px-3.5 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {isIndexingItem ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{isIndexingItem ? 'Indexing...' : 'Add & Index'}</span>
              </button>
            </div>

            {itemError && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                {itemError}
              </p>
            )}
            {itemNotice && <p className="text-xs text-[#0F766E]">{itemNotice}</p>}
          </form>

          <div className="space-y-2.5 max-h-[340px] overflow-y-auto">
            {knowledgeItems.map((item) => (
              <div
                key={item.id}
                className="p-3 bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg space-y-1"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#141517] truncate">{item.title}</p>
                    <p className="text-[11px] text-zinc-500 capitalize">
                      {item.category.replace('_', ' ')}
                      {item.mediaName ? ` · ${item.mediaName}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteKnowledgeItem(item.id)}
                    aria-label={`Delete ${item.title}`}
                    className="p-1 text-zinc-400 hover:text-red-600 rounded shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                <p className="text-xs text-zinc-600 line-clamp-2 leading-relaxed">
                  {item.content}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
