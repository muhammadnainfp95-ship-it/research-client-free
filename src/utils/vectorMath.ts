export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i += 1) {
    const va = Number(a[i]);
    const vb = Number(b[i]);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return 0;
    }
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA <= 0 || normB <= 0) {
    return 0;
  }

  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, raw));
}

export function similarityToPercent(score: number): number {
  if (!Number.isFinite(score)) return 0;
  // Normalize cosine similarity into an intuitive 0-100 match percentage
  const clamped = Math.max(0, Math.min(1, score));
  return Math.round(clamped * 100);
}

export interface VectorCandidate<T> {
  item: T;
  embedding: readonly number[];
}

export interface RankedMatch<T> {
  item: T;
  score: number;
  matchPercent: number;
}

export function rankByCosineSimilarity<T>(
  queryEmbedding: readonly number[],
  candidates: readonly VectorCandidate<T>[],
  topK = 10
): RankedMatch<T>[] {
  if (!Array.isArray(queryEmbedding) || queryEmbedding.length === 0) {
    return [];
  }

  const scored: RankedMatch<T>[] = [];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate.embedding) || candidate.embedding.length !== queryEmbedding.length) {
      continue;
    }
    const score = cosineSimilarity(queryEmbedding, candidate.embedding);
    scored.push({
      item: candidate.item,
      score,
      matchPercent: similarityToPercent(score),
    });
  }

  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, Math.max(1, topK));
}
