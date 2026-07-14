export function normalizeConfidenceScore(value) {
  const score = Number(value || 0);
  if (!Number.isFinite(score)) return 0;
  const normalized = score > 0 && score <= 1 ? score * 100 : score;
  return Math.max(0, Math.min(100, normalized));
}
