import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cosineSimilarity,
  rankByCosineSimilarity,
  similarityToPercent,
} from './vectorMath.ts';

test('cosineSimilarity handles identical, orthogonal, opposite, and mismatched vectors', () => {
  assert.equal(Math.round(cosineSimilarity([1, 0, 0], [1, 0, 0]) * 1000), 1000);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(Math.round(cosineSimilarity([1, 0], [-1, 0]) * 1000), -1000);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
});

test('similarityToPercent clamps into 0-100 integers', () => {
  assert.equal(similarityToPercent(0.876), 88);
  assert.equal(similarityToPercent(-0.25), 0);
  assert.equal(similarityToPercent(1.2), 100);
  assert.equal(similarityToPercent(Number.NaN), 0);
});

test('rankByCosineSimilarity sorts highest match first and respects topK', () => {
  const query = [1, 0, 0];
  const ranked = rankByCosineSimilarity(
    query,
    [
      { item: { id: 'low' }, embedding: [0.1, 0.9, 0] },
      { item: { id: 'best' }, embedding: [0.98, 0.1, 0] },
      { item: { id: 'mid' }, embedding: [0.6, 0.6, 0] },
      { item: { id: 'bad-dim' }, embedding: [1, 0] },
    ],
    2
  );

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].item.id, 'best');
  assert.equal(ranked[1].item.id, 'mid');
  assert.ok(ranked[0].matchPercent > ranked[1].matchPercent);
});
