import { safeUrl } from './classify';
import { uid } from './id';
import { getSettings } from './settings';
import type { ActionPlan, Item, PlanKind, PlanStep } from './types';
import type { ExtractedSpot, UnpackDraft } from './unpack';

/**
 * Optional Cloud Unpack adapter (Magpie Plus / self-hosted worker).
 *
 * Offline Unpack in unpack.ts is always free and unlimited. When a Cloud Unpack
 * endpoint is configured (via Settings or VITE_UNPACK_API_URL), Magpie can send
 * a link/text to a server-side fetcher/LLM worker to extract recipes, workouts,
 * or multi-spot travel itineraries even from login-walled videos.
 */

export const FREE_CLOUD_UNPACKS_PER_MONTH = 5;
const USAGE_KEY = 'magpie:unpack-usage';
const CLOUD_TIMEOUT_MS = 20_000;

interface UsageRecord {
  month: string;
  count: number;
}

function monthKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function getCloudUnpackUsage(now = new Date()): { used: number; limit: number; remaining: number } {
  const month = monthKey(now);
  let used = 0;
  try {
    const raw = localStorage.getItem(USAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UsageRecord>;
      if (parsed.month === month && typeof parsed.count === 'number' && Number.isFinite(parsed.count)) {
        used = Math.max(0, Math.floor(parsed.count));
      }
    }
  } catch {
    /* ignore storage errors */
  }
  return { used, limit: FREE_CLOUD_UNPACKS_PER_MONTH, remaining: Math.max(0, FREE_CLOUD_UNPACKS_PER_MONTH - used) };
}

export function recordCloudUnpack(now = new Date()): number {
  const month = monthKey(now);
  const next = getCloudUnpackUsage(now).used + 1;
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify({ month, count: next }));
  } catch {
    /* ignore */
  }
  return next;
}

export function configuredCloudEndpoint(): string | undefined {
  const fromSettings = getSettings().unpackApiUrl?.trim();
  const fromEnv = (import.meta.env?.VITE_UNPACK_API_URL as string | undefined)?.trim();
  return safeUrl(fromSettings || fromEnv);
}

const VALID_KINDS: readonly PlanKind[] = ['recipe', 'workout', 'checklist'];

function sanitizeSteps(raw: unknown): PlanStep[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanStep[] = [];
  for (const row of raw.slice(0, 80)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const text = typeof r.text === 'string' ? r.text.trim().slice(0, 300) : '';
    if (!text) continue;
    const detail = typeof r.detail === 'string' && r.detail.trim() ? r.detail.trim().slice(0, 60) : undefined;
    out.push({ id: uid(), text, done: false, ...(detail && { detail }) });
  }
  return out;
}

function sanitizeSpots(raw: unknown): ExtractedSpot[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractedSpot[] = [];
  for (const row of raw.slice(0, 30)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
    if (!name) continue;
    const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, 240) : undefined;
    const cityHint = typeof r.cityHint === 'string' && r.cityHint.trim() ? r.cityHint.trim().slice(0, 80) : undefined;
    out.push({ id: uid(), name, ...(note && { note }), ...(cityHint && { cityHint }) });
  }
  return out;
}

/** Calls the configured Cloud Unpack endpoint and validates its response into an UnpackDraft. */
export async function cloudUnpack(
  item: Pick<Item, 'url' | 'title' | 'type' | 'sharedText' | 'note' | 'description' | 'tags'>,
  overrideText?: string,
  signal?: AbortSignal,
): Promise<UnpackDraft> {
  const endpoint = configuredCloudEndpoint();
  if (!endpoint) throw new Error('Cloud Unpack endpoint is not configured.');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CLOUD_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        url: item.url,
        title: item.title,
        type: item.type,
        text: overrideText ?? [item.sharedText, item.note, item.description].filter(Boolean).join('\n\n'),
        tags: item.tags,
      }),
      signal: ctrl.signal,
    });
    if (res.status === 402 || res.status === 429) {
      throw new Error('Monthly Cloud Unpack allowance reached — upgrade to Magpie Plus or use offline Unpack.');
    }
    if (!res.ok) throw new Error(`Cloud Unpack failed (HTTP ${res.status}).`);

    const data = (await res.json()) as Record<string, unknown>;
    const rawPlan = data.plan as Record<string, unknown> | undefined;
    let plan: ActionPlan | undefined;
    if (rawPlan && typeof rawPlan === 'object') {
      const kind = VALID_KINDS.includes(rawPlan.kind as PlanKind) ? (rawPlan.kind as PlanKind) : 'checklist';
      const supplies = sanitizeSteps(rawPlan.supplies);
      const steps = sanitizeSteps(rawPlan.steps);
      if (supplies.length || steps.length) {
        const servings =
          typeof rawPlan.servings === 'number' && Number.isFinite(rawPlan.servings) && rawPlan.servings >= 1 && rawPlan.servings <= 24
            ? Math.round(rawPlan.servings)
            : undefined;
        const duration = typeof rawPlan.duration === 'string' && rawPlan.duration.trim() ? rawPlan.duration.trim().slice(0, 40) : undefined;
        plan = { kind, ...(servings && { servings }), ...(duration && { duration }), supplies, steps, unpackedAt: Date.now() };
      }
    }
    const spots = sanitizeSpots(data.spots);
    if (!plan && !spots.length) throw new Error('Cloud Unpack did not find any steps or places in this save.');

    recordCloudUnpack();
    return {
      plan,
      spots,
      recommended: spots.length >= 2 && !plan ? 'spots' : 'plan',
      sourceText: overrideText ?? item.sharedText ?? '',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
