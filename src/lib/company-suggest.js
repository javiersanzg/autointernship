// «Buscar empresa» suggestions. Pure: the page passes the companies it knows (the catalogue, his earlier searches,
// the target list) and what he typed.
export const foldName = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

// Names that start with what he typed first, then a word inside the name that starts with it, then any other match;
// alphabetical inside each group. One entry per name whatever its case or accents, the first one given wins.
export function suggestCompanies(pool, typed, max = 8) {
  const q = foldName(typed);
  if (!q) return [];
  const seen = new Set(); const out = [];
  for (const c of pool) {
    const k = foldName(c?.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const rank = k.startsWith(q) ? 0 : k.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q)) ? 1 : k.includes(q) ? 2 : -1;
    if (rank >= 0) out.push({ ...c, rank, key: k });
  }
  return out.sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key, 'es')).slice(0, max);
}