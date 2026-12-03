import {
  buildSkillMarketCatalog,
  normalizeSkillMarketLimit,
  normalizeSkillMarketQuery,
  parseSkillsShSearchResponse,
  SKILLS_SH_SEARCH_URL,
  type ParseSkillsShSearchResult,
  type SkillMarketCatalog,
} from '../skill-market/catalog.js';
import { json, type MindosServerResponse } from '../response.js';
import { collectSkillInfos, type MindosSkillRoot } from './skills.js';

const SKILLS_SH_TIMEOUT_MS = 8000;
export const SKILL_MARKET_CACHE_TTL_MS = 10 * 60 * 1000;

type SkillMarketCacheState = 'fresh' | 'refreshed' | 'stale';

type SkillMarketCacheEntry = {
  parsed: ParseSkillsShSearchResult;
  fetchedAt: number;
};

export type SkillMarketSearchServices = {
  /** Installed skills are overlaid from these roots (the same list `/api/skills` reads). */
  listSkills(): { disabledSkills?: string[]; skillRoots: MindosSkillRoot[] };
};

export type SkillMarketSearchPayload =
  | {
    ok: true;
    catalog: SkillMarketCatalog;
    skipped: ParseSkillsShSearchResult['skipped'];
    cache: { state: SkillMarketCacheState; fetchedAt: string; ttlMs: number };
    upstream: { query: string; searchType?: string; durationMs?: number };
  }
  | { error: string };

// One process-wide cache: both hosts serve the route from this module, so a
// warm search survives across requests and in-flight fetches are shared.
const skillMarketCache = new Map<string, SkillMarketCacheEntry>();
const skillMarketRequests = new Map<string, Promise<SkillMarketCacheEntry>>();

export function resetSkillMarketCacheForTests(): void {
  skillMarketCache.clear();
  skillMarketRequests.clear();
}

/** Upstream failures carry a message that is safe to show (no stack, no URL secrets). */
class SkillMarketUpstreamError extends Error {}

async function fetchSkillsShSearch(query: string, limit: number): Promise<SkillMarketCacheEntry> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SKILLS_SH_TIMEOUT_MS);
  const url = new URL(SKILLS_SH_SEARCH_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('offset', '0');

  try {
    const response = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new SkillMarketUpstreamError(`Failed to fetch skills.sh search index: ${response.status}`);
    }
    return { parsed: parseSkillsShSearchResponse(await response.json()), fetchedAt: Date.now() };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SkillMarketUpstreamError('Timed out fetching skills.sh search index.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function getSkillsShSearch(
  query: string,
  limit: number,
  forceRefresh: boolean,
): Promise<SkillMarketCacheEntry & { cacheState: SkillMarketCacheState }> {
  const cacheKey = `${query}:${limit}`;
  const cached = skillMarketCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < SKILL_MARKET_CACHE_TTL_MS) {
    return { ...cached, cacheState: 'fresh' };
  }

  let request = skillMarketRequests.get(cacheKey);
  if (!request) {
    request = fetchSkillsShSearch(query, limit)
      .then((entry) => {
        skillMarketCache.set(cacheKey, entry);
        return entry;
      })
      .finally(() => {
        skillMarketRequests.delete(cacheKey);
      });
    skillMarketRequests.set(cacheKey, request);
  }

  try {
    return { ...(await request), cacheState: 'refreshed' };
  } catch (error) {
    if (cached) return { ...cached, cacheState: 'stale' };
    throw error;
  }
}

/**
 * `GET /api/skill-market/search`: skills.sh search results with the local
 * installed state overlaid. Results are cached for ten minutes per
 * query/limit; `refresh=1` forces a refetch and falls back to the stale entry
 * when skills.sh is unreachable.
 */
export async function handleSkillMarketSearchGet(
  query: URLSearchParams,
  services: SkillMarketSearchServices,
): Promise<MindosServerResponse<SkillMarketSearchPayload>> {
  try {
    const normalized = normalizeSkillMarketQuery(query.get('q') ?? query.get('query'));
    const limit = normalizeSkillMarketLimit(query.get('limit'));
    const index = await getSkillsShSearch(normalized.query, limit, query.get('refresh') === '1');
    const { disabledSkills, skillRoots } = services.listSkills();
    const catalog = buildSkillMarketCatalog(index.parsed.skills, {
      query: normalized.query,
      defaultedQuery: normalized.defaulted,
      sourceCount: index.parsed.count,
      limit,
      installed: collectSkillInfos(skillRoots, new Set(disabledSkills ?? [])),
    });

    return json({
      ok: true,
      catalog,
      skipped: index.parsed.skipped,
      cache: {
        state: index.cacheState,
        fetchedAt: new Date(index.fetchedAt).toISOString(),
        ttlMs: SKILL_MARKET_CACHE_TTL_MS,
      },
      upstream: {
        query: index.parsed.query,
        searchType: index.parsed.searchType,
        durationMs: index.parsed.durationMs,
      },
    });
  } catch (error) {
    // Upstream failures are actionable and safe to show; anything else goes to the host error policy.
    if (error instanceof SkillMarketUpstreamError) return json({ error: error.message }, { status: 500 });
    throw error;
  }
}
