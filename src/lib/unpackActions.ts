import { addCollection, buildItem, db } from './db';
import { searchPlaces } from './geo';
import { uid } from './id';
import { getSettings } from './settings';
import { COLLECTION_COLORS, type ActionPlan, type Item, type PlanStep } from './types';
import type { ExtractedSpot } from './unpack';

/**
 * Persistence helpers for Unpack plans and multi-spot place splitting.
 */

export async function savePlan(itemId: string, plan: ActionPlan): Promise<void> {
  await db.items.update(itemId, { plan: { ...plan, unpackedAt: plan.unpackedAt || Date.now() }, updatedAt: Date.now() });
}

export async function clearPlan(itemId: string): Promise<void> {
  await db.items.update(itemId, (item) => {
    delete item.plan;
    item.updatedAt = Date.now();
  });
}

export async function togglePlanEntry(itemId: string, section: 'supplies' | 'steps', entryId: string): Promise<boolean> {
  let nextDone = false;
  await db.items.update(itemId, (item) => {
    const list = item.plan?.[section];
    if (!list) return;
    const hit = list.find((s) => s.id === entryId);
    if (!hit) return;
    hit.done = !hit.done;
    nextDone = hit.done;
    item.updatedAt = Date.now();
  });
  return nextDone;
}

export async function setPlanEntriesDone(refs: { itemId: string; stepId: string }[], done: boolean): Promise<void> {
  const byItem = new Map<string, Set<string>>();
  for (const r of refs) {
    const set = byItem.get(r.itemId) ?? new Set<string>();
    set.add(r.stepId);
    byItem.set(r.itemId, set);
  }
  await db.transaction('rw', db.items, async () => {
    const now = Date.now();
    for (const [itemId, ids] of byItem) {
      await db.items.update(itemId, (item) => {
        if (!item.plan) return;
        let touched = false;
        for (const s of item.plan.supplies) {
          if (ids.has(s.id) && s.done !== done) {
            s.done = done;
            touched = true;
          }
        }
        if (touched) item.updatedAt = now;
      });
    }
  });
}

export async function addPlanEntry(itemId: string, section: 'supplies' | 'steps', text: string, detail?: string): Promise<PlanStep | undefined> {
  const clean = text.trim();
  if (!clean) return undefined;
  const entry: PlanStep = { id: uid(), text: clean, done: false, ...(detail?.trim() && { detail: detail.trim() }) };
  await db.items.update(itemId, (item) => {
    if (!item.plan) {
      item.plan = {
        kind: item.type === 'recipe' ? 'recipe' : item.type === 'workout' ? 'workout' : 'checklist',
        supplies: [],
        steps: [],
        unpackedAt: Date.now(),
      };
    }
    item.plan[section] = [...item.plan[section], entry];
    item.updatedAt = Date.now();
  });
  return entry;
}

export async function removePlanEntry(itemId: string, section: 'supplies' | 'steps', entryId: string): Promise<void> {
  await db.items.update(itemId, (item) => {
    if (!item.plan) return;
    item.plan[section] = item.plan[section].filter((s) => s.id !== entryId);
    item.updatedAt = Date.now();
  });
}

export async function resetPlanProgress(itemId: string): Promise<void> {
  await db.items.update(itemId, (item) => {
    if (!item.plan) return;
    item.plan.supplies = item.plan.supplies.map((s) => ({ ...s, done: false }));
    item.plan.steps = item.plan.steps.map((s) => ({ ...s, done: false }));
    item.updatedAt = Date.now();
  });
}

export interface SplitSpotsOptions {
  /** Create a brand-new manual collection with this name and put every new place inside it. */
  newCollectionName?: string;
  /** Or add every new place to an existing manual collection. */
  collectionId?: string;
  /** Run polite Nominatim geocoding for the created places (defaults to online + settings.previews). */
  geocode?: boolean;
}

export interface SplitSpotsResult {
  created: Item[];
  skipped: number;
  collectionId?: string;
}

/**
 * Splits a multi-spot guide/post into individual `place` saves linked via `parentId`.
 * Avoids duplicating spots already split from the same parent, optionally groups them
 * into a collection, and kicks off polite geocoding so pins appear on the Map.
 */
export async function splitSpotsToItems(
  parent: Item,
  spots: ExtractedSpot[],
  opts: SplitSpotsOptions = {},
): Promise<SplitSpotsResult> {
  const existingChildren = await db.items.filter((i) => i.parentId === parent.id).toArray();
  const existingNames = new Set(existingChildren.map((i) => i.title.trim().toLowerCase()));

  let targetCollectionId = opts.collectionId;
  if (!targetCollectionId && opts.newCollectionName?.trim()) {
    const col = await addCollection({
      name: opts.newCollectionName.trim().slice(0, 80),
      emoji: '📍',
      color: COLLECTION_COLORS[Math.floor(Math.random() * COLLECTION_COLORS.length)],
      kind: 'manual',
    });
    targetCollectionId = col.id;
  }

  const baseCols = [...new Set([...parent.collectionIds, ...(targetCollectionId ? [targetCollectionId] : [])])];
  const now = Date.now();
  const created: Item[] = [];
  let skipped = 0;

  for (let idx = 0; idx < spots.length; idx++) {
    const spot = spots[idx];
    const cleanName = spot.name.trim();
    if (!cleanName || existingNames.has(cleanName.toLowerCase())) {
      skipped++;
      continue;
    }
    existingNames.add(cleanName.toLowerCase());
    const noteParts = [spot.note?.trim(), spot.cityHint && !cleanName.includes(spot.cityHint) ? spot.cityHint : undefined].filter(Boolean);
    const item = buildItem(
      {
        type: 'place',
        title: cleanName,
        url: parent.url,
        source: parent.source,
        siteName: parent.siteName,
        note: noteParts.length ? noteParts.join(' · ') : undefined,
        tags: [...parent.tags],
        collectionIds: baseCols,
        parentId: parent.id,
        locatePending: true,
      },
      now - idx,
    );
    created.push(item);
  }

  if (created.length) {
    await db.transaction('rw', db.items, async () => {
      await db.items.bulkAdd(created);
      if (targetCollectionId && !parent.collectionIds.includes(targetCollectionId)) {
        await db.items.update(parent.id, {
          collectionIds: [...parent.collectionIds, targetCollectionId],
          updatedAt: Date.now(),
        });
      }
    });
  }

  const shouldGeocode = opts.geocode ?? (getSettings().previews && (typeof navigator === 'undefined' || navigator.onLine !== false));
  if (shouldGeocode && created.length) {
    void geocodeSplitSpots(created, spots);
  }

  return { created, skipped, collectionId: targetCollectionId };
}

/** Politely geocodes newly split spots in the background using the shared Nominatim queue. */
async function geocodeSplitSpots(items: Item[], spots: ExtractedSpot[]): Promise<void> {
  const hintByTitle = new Map(spots.map((s) => [s.name.trim().toLowerCase(), s.cityHint]));
  for (const item of items) {
    const hint = hintByTitle.get(item.title.trim().toLowerCase());
    const query = hint && !item.title.toLowerCase().includes(hint.toLowerCase()) ? `${item.title}, ${hint}` : item.title;
    try {
      const results = await searchPlaces(query, undefined, { priority: 'background' });
      const best = results[0];
      if (!best) {
        // Nominatim answered cleanly with no match: clear locatePending so the UI doesn't spin on "Locating…" forever.
        await db.items.update(item.id, (row) => {
          if (row.locatePending) {
            delete row.locatePending;
            row.updatedAt = Date.now();
          }
        });
        continue;
      }
      await db.items.update(item.id, (row) => {
        // Never overwrite if the user already set a place manually.
        if (row.place || row.edited?.includes('place')) return;
        row.place = {
          lat: best.lat,
          lng: best.lng,
          name: best.name || row.title,
          ...(best.address && { address: best.address }),
          ...(best.city && { city: best.city }),
          ...(best.country && { country: best.country }),
          ...(best.countryCode && { countryCode: best.countryCode }),
        };
        delete row.locatePending;
        row.updatedAt = Date.now();
      });
    } catch {
      /* offline or cancelled — locatePending stays set */
    }
  }
}
