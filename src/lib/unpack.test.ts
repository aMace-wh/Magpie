import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addItem, clearAll, db } from './db';
import { addSampleData } from './samples';
import { exportBackup, importBackup } from './transfer';
import { buildShoppingList, extractPlaceSpots, formatShoppingListText, scaleSupplyDetail, unpackItem } from './unpack';
import { addPlanEntry, clearPlan, removePlanEntry, resetPlanProgress, savePlan, setPlanEntriesDone, splitSpotsToItems, togglePlanEntry } from './unpackActions';
import { FREE_CLOUD_UNPACKS_PER_MONTH, getCloudUnpackUsage, recordCloudUnpack } from './unpackCloud';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  await clearAll();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('scaleSupplyDetail', () => {
  it('scales metric quantities, fractions, mixed numbers and ranges cleanly', () => {
    expect(scaleSupplyDetail('200g', 2)).toBe('400g');
    expect(scaleSupplyDetail('200g', 0.5)).toBe('100g');
    expect(scaleSupplyDetail('1/2 cup', 2)).toBe('1 cup');
    expect(scaleSupplyDetail('1/2 cup', 0.5)).toBe('¼ cup');
    expect(scaleSupplyDetail('1½ tbsp', 2)).toBe('3 tbsp');
    expect(scaleSupplyDetail('2-3 cloves', 2)).toBe('4–6 cloves');
    expect(scaleSupplyDetail('a pinch of', 2)).toBe('a pinch of');
  });
});

describe('unpackItem', () => {
  it('unpacks a TikTok-style recipe caption into ingredients, steps, servings and duration', () => {
    const draft = unpackItem({
      type: 'recipe',
      title: 'Creamy one-pot lemon orzo',
      tags: ['pasta', 'orzo'],
      sharedText: [
        'Creamy one-pot lemon orzo 🍋 20 min, serves 2.',
        'Ingredients:',
        '- 200g orzo pasta',
        '- 2 tbsp olive oil',
        '- 3 cloves garlic, minced',
        '- ½ lemon (zest and juice)',
        'Steps:',
        '1. Heat olive oil and sauté garlic for 1 minute.',
        '2. Add orzo and stock, simmer for 10 minutes.',
        '3. Fold in lemon zest and serve warm.',
        '#pasta #quickrecipes',
      ].join('\n'),
    });

    expect(draft.recommended).toBe('plan');
    expect(draft.plan?.kind).toBe('recipe');
    expect(draft.plan?.servings).toBe(2);
    expect(draft.plan?.duration).toBe('20 min');
    expect(draft.plan?.supplies).toHaveLength(4);
    expect(draft.plan?.supplies[0]).toMatchObject({ detail: '200g', text: 'orzo pasta', done: false });
    expect(draft.plan?.supplies[1]).toMatchObject({ detail: '2 tbsp', text: 'olive oil' });
    expect(draft.plan?.supplies[3]).toMatchObject({ detail: '1/2', text: 'lemon (zest and juice)' });
    expect(draft.plan?.steps).toHaveLength(3);
    expect(draft.plan?.steps[0].text).toMatch(/^Heat olive oil/);
  });

  it('unpacks a workout routine with equipment and sets/reps details', () => {
    const draft = unpackItem({
      type: 'workout',
      title: '30 min full body dumbbell workout',
      tags: ['workout'],
      sharedText: [
        '30 min full body routine 💪',
        'Equipment: Dumbbells, Yoga mat',
        '1. Goblet squats — 3x12',
        '2. Romanian deadlifts — 3x10',
        '3. Forearm plank — 3x45s',
      ].join('\n'),
    });

    expect(draft.plan?.kind).toBe('workout');
    expect(draft.plan?.duration).toBe('30 min');
    expect(draft.plan?.supplies.map((s) => s.text)).toEqual(['Dumbbells', 'Yoga mat']);
    expect(draft.plan?.steps).toHaveLength(3);
    expect(draft.plan?.steps[0]).toMatchObject({ text: 'Goblet squats', detail: '3 × 12' });
    expect(draft.plan?.steps[2]).toMatchObject({ text: 'Forearm plank', detail: '3 × 45s' });
  });

  it('unpacks comma-separated note ideas into a checklist', () => {
    const draft = unpackItem({
      type: 'note',
      title: 'Gift ideas for Sam',
      tags: [],
      note: 'Ceramics class voucher, the green Moleskine, film camera',
    });

    expect(draft.plan?.kind).toBe('checklist');
    expect(draft.plan?.steps.map((s) => s.text)).toEqual(['Ceramics class voucher', 'the green Moleskine', 'film camera']);
  });

  it('detects multi-place travel reels and recommends splitting into places with city hint', () => {
    const draft = unpackItem({
      type: 'video',
      title: '4 hidden coffee spots in Kyoto',
      tags: ['kyoto', 'japan', 'coffee'],
      sharedText: [
        'Save this for your next trip to Kyoto ☕',
        '1. % Arabica Higashiyama — iconic latte near Yasaka Pagoda',
        '2. Weekenders Coffee Tominokoji — best pour-over in town',
        '3. Kurasu Kyoto Stand — minimalist matcha espresso',
        '4. Walden Woods Kyoto — minimalist roastery with chai',
      ].join('\n'),
    });

    expect(draft.recommended).toBe('spots');
    expect(draft.spots).toHaveLength(4);
    expect(draft.spots[0]).toMatchObject({
      name: '% Arabica Higashiyama',
      note: 'iconic latte near Yasaka Pagoda',
      cityHint: 'Kyoto',
    });
  });

  it('does not mistake recipe measurements for places', () => {
    const spots = extractPlaceSpots(
      'Pasta recipe',
      '1. 200g pasta\n2. Boil water and cook pasta for 10 minutes\n3. Serve with parmesan',
      ['pasta'],
      'recipe',
    );
    expect(spots).toEqual([]);
  });
});

describe('shopping list aggregation', () => {
  it('merges matching ingredients across active recipes and formats clipboard checklist', async () => {
    const orzo = await addItem({
      type: 'recipe',
      title: 'Lemon Orzo',
      plan: {
        kind: 'recipe',
        supplies: [
          { id: 's1', text: 'olive oil', detail: '2 tbsp', done: false },
          { id: 's2', text: 'orzo pasta', detail: '200g', done: false },
          { id: 's3', text: 'garlic, minced', detail: '3 cloves', done: true },
        ],
        steps: [],
        unpackedAt: Date.now(),
      },
    });
    const soup = await addItem({
      type: 'recipe',
      title: 'Tomato Soup',
      plan: {
        kind: 'recipe',
        supplies: [{ id: 's4', text: 'olive oil', detail: '1 tbsp', done: false }],
        steps: [],
        unpackedAt: Date.now(),
      },
    });
    await addItem({
      type: 'recipe',
      title: 'Already Cooked',
      status: 'done',
      plan: {
        kind: 'recipe',
        supplies: [{ id: 's5', text: 'butter', detail: '50g', done: false }],
        steps: [],
        unpackedAt: Date.now(),
      },
    });

    const list = buildShoppingList(await db.items.toArray());
    // Done recipe's butter is excluded.
    expect(list.map((e) => e.name)).not.toContain('butter');
    const oil = list.find((e) => e.name === 'olive oil')!;
    expect(oil.refs).toHaveLength(2);
    expect(oil.done).toBe(false);

    // Toggling from shopping list marks both underlying recipes' supply rows done.
    await setPlanEntriesDone(
      oil.refs.map((r) => ({ itemId: r.itemId, stepId: r.stepId })),
      true,
    );
    expect((await db.items.get(orzo.id))?.plan?.supplies[0].done).toBe(true);
    expect((await db.items.get(soup.id))?.plan?.supplies[0].done).toBe(true);

    const text = formatShoppingListText(buildShoppingList(await db.items.toArray()));
    expect(text).toBe('☐ 200g orzo pasta');
  });
});

describe('unpack persistence, multi-spot split and backups', () => {
  it('saves, toggles, adds, removes, resets and clears a plan', async () => {
    const item = await addItem({ type: 'recipe', title: 'Test Soup' });
    await savePlan(item.id, {
      kind: 'recipe',
      servings: 2,
      supplies: [{ id: 'a', text: 'carrots', detail: '3', done: false }],
      steps: [{ id: 'b', text: 'Simmer 20 min', done: false }],
      unpackedAt: Date.now(),
    });

    expect(await togglePlanEntry(item.id, 'supplies', 'a')).toBe(true);
    const added = await addPlanEntry(item.id, 'steps', 'Blend smooth');
    expect(added).toBeDefined();
    expect((await db.items.get(item.id))?.plan?.steps).toHaveLength(2);

    await resetPlanProgress(item.id);
    expect((await db.items.get(item.id))?.plan?.supplies[0].done).toBe(false);

    await removePlanEntry(item.id, 'steps', added!.id);
    expect((await db.items.get(item.id))?.plan?.steps).toHaveLength(1);

    await clearPlan(item.id);
    expect((await db.items.get(item.id))?.plan).toBeUndefined();
  });

  it('splits spots into deduplicated place saves linked to a new collection and parent', async () => {
    const reel = await addItem({
      type: 'video',
      title: '4 hidden coffee spots in Kyoto',
      url: 'https://instagram.com/reel/abc',
      source: 'instagram',
      tags: ['kyoto'],
    });
    const spots = [
      { id: '1', name: 'Weekenders Coffee', note: 'great pour-over', cityHint: 'Kyoto' },
      { id: '2', name: 'Kurasu Kyoto Stand', cityHint: 'Kyoto' },
    ];

    const first = await splitSpotsToItems(reel, spots, { newCollectionName: 'Kyoto Coffee', geocode: false });
    expect(first.created).toHaveLength(2);
    expect(first.collectionId).toBeDefined();
    expect(first.created[0]).toMatchObject({ type: 'place', parentId: reel.id, locatePending: true });
    expect(first.created[0].collectionIds).toContain(first.collectionId!);
    expect((await db.items.get(reel.id))?.collectionIds).toContain(first.collectionId!);

    // Running again does not duplicate existing child spots.
    const second = await splitSpotsToItems(reel, spots, { collectionId: first.collectionId, geocode: false });
    expect(second.created).toHaveLength(0);
    expect(second.skipped).toBe(2);
  });

  it('preserves unpacked plans and parentId through backup export/import', async () => {
    const parent = await addItem({
      type: 'recipe',
      title: 'Backup Recipe',
      plan: {
        kind: 'recipe',
        servings: 4,
        duration: '15 min',
        supplies: [{ id: 'ing1', text: 'butter', detail: '50g', done: true }],
        steps: [{ id: 'st1', text: 'Melt butter', done: false }],
        unpackedAt: 12345,
      },
    });
    const child = await addItem({ type: 'place', title: 'Child Spot', parentId: parent.id });

    const backup = await exportBackup();
    await clearAll();
    await importBackup(JSON.parse(JSON.stringify(backup)));

    const restoredParent = await db.items.get(parent.id);
    expect(restoredParent?.plan).toMatchObject({
      kind: 'recipe',
      servings: 4,
      duration: '15 min',
      supplies: [{ id: 'ing1', text: 'butter', detail: '50g', done: true }],
      steps: [{ id: 'st1', text: 'Melt butter', done: false }],
    });
    expect((await db.items.get(child.id))?.parentId).toBe(parent.id);
  });

  it('tracks monthly Cloud Unpack allowance cleanly', () => {
    const d = new Date('2026-12-04T12:00:00Z');
    expect(getCloudUnpackUsage(d)).toEqual({ used: 0, limit: FREE_CLOUD_UNPACKS_PER_MONTH, remaining: FREE_CLOUD_UNPACKS_PER_MONTH });
    recordCloudUnpack(d);
    recordCloudUnpack(d);
    expect(getCloudUnpackUsage(d)).toEqual({ used: 2, limit: FREE_CLOUD_UNPACKS_PER_MONTH, remaining: FREE_CLOUD_UNPACKS_PER_MONTH - 2 });
    // Next month resets automatically.
    const nextMonth = new Date('2027-01-02T12:00:00Z');
    expect(getCloudUnpackUsage(nextMonth).used).toBe(0);
  });

  it('sample library items unpack cleanly through every advertised test flow', async () => {
    await addSampleData();
    const items = await db.items.toArray();

    const orzo = items.find((i) => i.title === 'Creamy one-pot lemon orzo')!;
    expect(orzo).toBeDefined();
    const orzoDraft = unpackItem(orzo);
    expect(orzoDraft.recommended).toBe('plan');
    expect(orzoDraft.plan?.kind).toBe('recipe');
    expect(orzoDraft.plan?.servings).toBe(2);
    expect(orzoDraft.plan?.duration).toBe('20 min');
    expect(orzoDraft.plan?.supplies).toHaveLength(7);
    expect(orzoDraft.plan?.steps).toHaveLength(4);

    const kyoto = items.find((i) => i.title === '4 hidden coffee spots in Kyoto')!;
    expect(kyoto).toBeDefined();
    const kyotoDraft = unpackItem(kyoto);
    expect(kyotoDraft.recommended).toBe('spots');
    expect(kyotoDraft.spots).toHaveLength(4);
    expect(kyotoDraft.spots.every((s) => s.cityHint === 'Kyoto')).toBe(true);

    const workout = items.find((i) => i.title === '30 min full body dumbbell workout')!;
    expect(workout).toBeDefined();
    const workoutDraft = unpackItem(workout);
    expect(workoutDraft.recommended).toBe('plan');
    expect(workoutDraft.plan?.kind).toBe('workout');
    expect(workoutDraft.plan?.supplies.map((s) => s.text)).toEqual(['Dumbbells', 'Yoga mat']);
    expect(workoutDraft.plan?.steps).toHaveLength(5);

    const gifts = items.find((i) => i.title === 'Gift ideas for Sam')!;
    expect(gifts).toBeDefined();
    const giftsDraft = unpackItem(gifts);
    expect(giftsDraft.recommended).toBe('plan');
    expect(giftsDraft.plan?.kind).toBe('checklist');
    expect(giftsDraft.plan?.steps).toHaveLength(3);

    // Lenient paste-to-unpack on a bare/untitled save works with numbered places.
    const pastedSpots = extractPlaceSpots(
      'Untitled',
      '1. Dishoom — great breakfast\n2. Borough Market — Saturday lunch',
      [],
      'link',
      { lenient: true },
    );
    expect(pastedSpots.map((s) => s.name)).toEqual(['Dishoom', 'Borough Market']);
  });
});
