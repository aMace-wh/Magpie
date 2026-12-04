import { Cloud, ListChecks, MapPin, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../lib/db';
import { plural } from '../lib/format';
import { useLiveQuery } from '../lib/live';
import { navigate } from '../lib/router';
import type { ActionPlan, Item, PlanKind } from '../lib/types';
import { extractPlaceSpots, planKindForItem, unpackItem, type ExtractedSpot } from '../lib/unpack';
import { savePlan, splitSpotsToItems } from '../lib/unpackActions';
import { cloudUnpack, configuredCloudEndpoint, getCloudUnpackUsage } from '../lib/unpackCloud';
import { Sheet } from './Sheet';
import { useToast } from './Toast';
import './UnpackSheet.css';

interface Props {
  item: Item;
  open: boolean;
  onClose: () => void;
}

const PLAN_KINDS: { value: PlanKind; label: string }[] = [
  { value: 'recipe', label: '🍳 Recipe' },
  { value: 'workout', label: '💪 Workout' },
  { value: 'checklist', label: '✅ Checklist' },
];

export function UnpackSheet({ item, open, onClose }: Props) {
  const toast = useToast();
  const collections = useLiveQuery(() => db.collections.orderBy('name').toArray(), []) ?? [];
  const manualCols = useMemo(() => collections.filter((c) => c.kind === 'manual'), [collections]);

  const initialText = useMemo(
    () => [item.sharedText, item.note, item.description].filter(Boolean).join('\n\n'),
    [item.sharedText, item.note, item.description],
  );

  const [sourceText, setSourceText] = useState(initialText);
  const [showSource, setShowSource] = useState(!initialText.trim());
  const [kind, setKind] = useState<PlanKind>(() => item.plan?.kind ?? planKindForItem(item.type, initialText));
  const [mode, setMode] = useState<'plan' | 'spots'>('plan');
  const [cloudPlan, setCloudPlan] = useState<ActionPlan | undefined>(undefined);
  const [cloudSpots, setCloudSpots] = useState<ExtractedSpot[] | undefined>(undefined);
  const [droppedIds, setDroppedIds] = useState<Set<string>>(() => new Set());
  const [servingsOverride, setServingsOverride] = useState<string>('');
  const [selectedSpots, setSelectedSpots] = useState<Set<string>>(() => new Set());
  const [collectionTarget, setCollectionTarget] = useState<string>('__new__');
  const [newColName, setNewColName] = useState(item.title);
  const [saving, setSaving] = useState(false);
  const [cloudLoading, setCloudLoading] = useState(false);
  const cloudCtrl = useRef<AbortController | undefined>(undefined);

  const cloudEndpoint = configuredCloudEndpoint();
  const [usage, setUsage] = useState(() => getCloudUnpackUsage());
  const itemRef = useRef(item);
  itemRef.current = item;

  // Reset sheet state only when opened (or switching to a different save), not on background updates to the same save.
  useEffect(() => {
    if (!open) return;
    const current = itemRef.current;
    const draft = unpackItem(current);
    setSourceText(draft.sourceText);
    setShowSource(!draft.sourceText.trim());
    setKind(current.plan?.kind ?? draft.plan?.kind ?? planKindForItem(current.type, draft.sourceText));
    setMode(draft.recommended);
    setCloudPlan(undefined);
    setCloudSpots(undefined);
    setDroppedIds(new Set());
    setServingsOverride(draft.plan?.servings ? String(draft.plan.servings) : '');
    setSelectedSpots(new Set(draft.spots.map((s) => s.id)));
    setCollectionTarget('__new__');
    setNewColName(current.title);
    setUsage(getCloudUnpackUsage());
  }, [open, item.id]);

  useEffect(() => () => cloudCtrl.current?.abort(), []);

  const parsedDraft = useMemo(() => {
    const draft = unpackItem(item, { text: sourceText, forceKind: kind });
    const spots = extractPlaceSpots(item.title, sourceText, item.tags, item.type, {
      lenient: mode === 'spots' || sourceText !== initialText,
    });
    return { ...draft, spots };
  }, [item, sourceText, kind, mode, initialText]);

  const activePlan = useMemo(() => {
    const base = cloudPlan ?? parsedDraft.plan;
    if (!base) return undefined;
    const supplies = base.supplies.filter((s) => !droppedIds.has(s.id));
    const steps = base.steps.filter((s) => !droppedIds.has(s.id));
    const parsedServings = Number(servingsOverride);
    const servings =
      kind === 'recipe' && Number.isFinite(parsedServings) && parsedServings >= 1 && parsedServings <= 24
        ? Math.round(parsedServings)
        : base.servings;
    return { ...base, kind, servings, supplies, steps };
  }, [cloudPlan, parsedDraft.plan, droppedIds, servingsOverride, kind]);

  const activeSpots = cloudSpots ?? parsedDraft.spots;

  // Keep spot selection aligned when source text is edited.
  useEffect(() => {
    setSelectedSpots(new Set(activeSpots.map((s) => s.id)));
  }, [activeSpots]);

  const chosenSpots = activeSpots.filter((s) => selectedSpots.has(s.id));

  const runCloudUnpack = async () => {
    cloudCtrl.current?.abort();
    const ctrl = new AbortController();
    cloudCtrl.current = ctrl;
    setCloudLoading(true);
    try {
      const res = await cloudUnpack(item, sourceText || undefined, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (res.plan) {
        setCloudPlan(res.plan);
        setKind(res.plan.kind);
        setServingsOverride(res.plan.servings ? String(res.plan.servings) : '');
      }
      if (res.spots.length) setCloudSpots(res.spots);
      setMode(res.recommended);
      setDroppedIds(new Set());
      setUsage(getCloudUnpackUsage());
      toast('Unpacked with Cloud');
    } catch (e) {
      if (!ctrl.signal.aborted) toast((e as Error).message || 'Cloud Unpack failed');
    } finally {
      if (cloudCtrl.current === ctrl) setCloudLoading(false);
    }
  };

  const handleSavePlan = async () => {
    if (!activePlan || (!activePlan.supplies.length && !activePlan.steps.length)) return;
    setSaving(true);
    try {
      await savePlan(item.id, { ...activePlan, unpackedAt: Date.now() });
      const parts = [
        activePlan.supplies.length ? plural(activePlan.supplies.length, kind === 'recipe' ? 'ingredient' : 'item') : '',
        activePlan.steps.length ? plural(activePlan.steps.length, kind === 'workout' ? 'exercise' : 'step') : '',
      ].filter(Boolean);
      toast(`Unpacked ${parts.join(' & ')}`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleSplitSpots = async () => {
    if (!chosenSpots.length) return;
    setSaving(true);
    try {
      const res = await splitSpotsToItems(item, chosenSpots, {
        newCollectionName: collectionTarget === '__new__' ? newColName : undefined,
        collectionId: collectionTarget !== '__new__' && collectionTarget !== '__none__' ? collectionTarget : undefined,
      });
      onClose();
      if (res.created.length) {
        toast(`Created ${plural(res.created.length, 'place save')} — pinning on map…`, {
          label: res.collectionId ? 'Open collection' : 'View map',
          onClick: () => navigate(res.collectionId ? `/collections/${encodeURIComponent(res.collectionId)}` : '/map'),
        });
      } else {
        toast('Those places are already unpacked from this save.');
      }
    } finally {
      setSaving(false);
    }
  };

  const canSavePlan = !!activePlan && (activePlan.supplies.length > 0 || activePlan.steps.length > 0);

  const footer =
    mode === 'plan' ? (
      <>
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!canSavePlan || saving} onClick={handleSavePlan}>
          <Sparkles size={16} /> {saving ? 'Saving…' : 'Save plan'}
        </button>
      </>
    ) : (
      <>
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!chosenSpots.length || saving} onClick={handleSplitSpots}>
          <MapPin size={16} /> {saving ? 'Creating…' : `Create ${plural(chosenSpots.length, 'place')}`}
        </button>
      </>
    );

  return (
    <Sheet open={open} title="Unpack save" onClose={onClose} footer={footer}>
      <div className="unpack-tabs" role="tablist" aria-label="Unpack mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'plan'}
          className="unpack-tab"
          onClick={() => setMode('plan')}
        >
          <ListChecks size={16} aria-hidden /> Action plan
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'spots'}
          className="unpack-tab"
          onClick={() => setMode('spots')}
        >
          <MapPin size={16} aria-hidden /> Split places
          {activeSpots.length > 0 && <span className="unpack-tab-count">{activeSpots.length}</span>}
        </button>
      </div>

      {cloudEndpoint && (
        <div className="unpack-cloud-bar">
          <span>
            <strong>Cloud Unpack</strong> · {usage.remaining}/{usage.limit} free this month
          </span>
          <button type="button" className="btn small primary" disabled={cloudLoading} onClick={runCloudUnpack}>
            {cloudLoading ? <span className="spinner" /> : <Cloud size={15} />} {cloudLoading ? 'Unpacking…' : 'Fetch via Cloud'}
          </button>
        </div>
      )}

      <div className="unpack-source-head">
        <label htmlFor="unpack-source-text">Source text (parsed offline)</label>
        {sourceText.trim() && (
          <button type="button" className="link-btn" style={{ fontSize: 12 }} onClick={() => setShowSource((s) => !s)}>
            {showSource ? 'Hide text' : 'Edit / paste text'}
          </button>
        )}
      </div>

      {showSource && (
        <textarea
          id="unpack-source-text"
          className="unpack-textarea"
          data-autofocus={!initialText.trim() || undefined}
          placeholder="Paste a recipe, workout routine, caption, or numbered list of places (e.g. 1. Spot A — tip)…"
          value={sourceText}
          onChange={(e) => {
            setSourceText(e.target.value);
            setCloudPlan(undefined);
            setCloudSpots(undefined);
            setDroppedIds(new Set());
          }}
        />
      )}

      {mode === 'plan' ? (
        <>
          <div className="chips wrap" role="group" aria-label="Plan type">
            {PLAN_KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                className="chip"
                aria-pressed={kind === k.value}
                onClick={() => {
                  setKind(k.value);
                  setCloudPlan(undefined);
                  setDroppedIds(new Set());
                }}
              >
                {k.label}
              </button>
            ))}
          </div>

          {canSavePlan ? (
            <div className="unpack-preview-box">
              <div className="unpack-preview-meta">
                {kind === 'recipe' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    Servings
                    <input
                      type="number"
                      min={1}
                      max={24}
                      placeholder={String(activePlan.servings ?? 2)}
                      value={servingsOverride}
                      onChange={(e) => setServingsOverride(e.target.value)}
                    />
                  </label>
                )}
                {activePlan.duration && <span>⏱ {activePlan.duration}</span>}
                <span>
                  {activePlan.supplies.length > 0 && plural(activePlan.supplies.length, kind === 'recipe' ? 'ingredient' : 'item')}
                  {activePlan.supplies.length > 0 && activePlan.steps.length > 0 && ' · '}
                  {activePlan.steps.length > 0 && plural(activePlan.steps.length, kind === 'workout' ? 'exercise' : 'step')}
                </span>
              </div>

              {activePlan.supplies.length > 0 && (
                <>
                  <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--muted)' }}>
                    {kind === 'recipe' ? 'Ingredients' : 'Equipment'}
                  </strong>
                  <ul className="unpack-preview-list" style={{ marginBottom: activePlan.steps.length ? 12 : 0 }}>
                    {activePlan.supplies.map((s) => (
                      <li key={s.id} className="unpack-preview-row">
                        {s.detail && <span className="qty">{s.detail}</span>}
                        <span className="body">{s.text}</span>
                        <button
                          type="button"
                          className="plan-row-del"
                          aria-label={`Remove ${s.text}`}
                          onClick={() => setDroppedIds((prev) => new Set(prev).add(s.id))}
                        >
                          <X size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {activePlan.steps.length > 0 && (
                <>
                  <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--muted)' }}>
                    {kind === 'workout' ? 'Exercises' : 'Steps'}
                  </strong>
                  <ol className="unpack-preview-list">
                    {activePlan.steps.map((s, i) => (
                      <li key={s.id} className="unpack-preview-row">
                        <span className="qty">{i + 1}.</span>
                        <span className="body">
                          {s.text}
                          {s.detail && <span className="sub">{s.detail}</span>}
                        </span>
                        <button
                          type="button"
                          className="plan-row-del"
                          aria-label={`Remove step ${i + 1}`}
                          onClick={() => setDroppedIds((prev) => new Set(prev).add(s.id))}
                        >
                          <X size={14} />
                        </button>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </div>
          ) : (
            <div className="unpack-empty">
              No steps or ingredients spotted yet. Paste the post's caption, recipe, or checklist above and Magpie will unpack it
              instantly offline.
            </div>
          )}
        </>
      ) : (
        <>
          {activeSpots.length > 0 ? (
            <>
              <div className="unpack-preview-box">
                <div className="unpack-preview-meta">
                  <span>
                    Found <strong>{plural(activeSpots.length, 'place')}</strong> — each becomes a pinned save on your map.
                  </span>
                </div>
                <ul className="unpack-preview-list">
                  {activeSpots.map((spot) => {
                    const checked = selectedSpots.has(spot.id);
                    return (
                      <li key={spot.id}>
                        <label className="unpack-spot-row">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedSpots((prev) => {
                                const next = new Set(prev);
                                if (next.has(spot.id)) next.delete(spot.id);
                                else next.add(spot.id);
                                return next;
                              })
                            }
                          />
                          <span className="body">
                            <strong>{spot.name}</strong>
                            {spot.cityHint && <span className="sub">📍 {spot.cityHint}</span>}
                            {spot.note && <span className="sub">{spot.note}</span>}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="unpack-col-box">
                <label htmlFor="unpack-col-select">Group these places into a collection</label>
                <select
                  id="unpack-col-select"
                  className="select"
                  value={collectionTarget}
                  onChange={(e) => setCollectionTarget(e.target.value)}
                >
                  <option value="__new__">✨ New collection</option>
                  <option value="__none__">Don't add to a collection</option>
                  {manualCols.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.emoji} {c.name}
                    </option>
                  ))}
                </select>
                {collectionTarget === '__new__' && (
                  <input
                    className="input"
                    aria-label="New collection name"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="Collection name"
                  />
                )}
              </div>
            </>
          ) : (
            <div className="unpack-empty">
              No multi-place list spotted yet. Paste a numbered or 📍-pinned list of spots above (like{' '}
              <em>“1. Café A — great latte”</em>) to split them into map pins in one tap.
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
