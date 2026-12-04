import { Check, Clock, Flame, Plus, RotateCcw, ShoppingBasket, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { navigate } from '../lib/router';
import type { ActionPlan, Item, PlanKind } from '../lib/types';
import { scaleSupplyDetail } from '../lib/unpack';
import { addPlanEntry, clearPlan, removePlanEntry, resetPlanProgress, togglePlanEntry } from '../lib/unpackActions';
import { useToast } from './Toast';
import './ActionPlanCard.css';

const SCALES = [
  { label: '½×', value: 0.5 },
  { label: '1×', value: 1 },
  { label: '2×', value: 2 },
  { label: '3×', value: 3 },
];

const KIND_META: Record<PlanKind, { emoji: string; title: string; suppliesLabel: string; stepsLabel: string; focusLabel: string }> = {
  recipe: { emoji: '🍳', title: 'Recipe plan', suppliesLabel: 'Ingredients', stepsLabel: 'Steps', focusLabel: 'Cook mode' },
  workout: { emoji: '💪', title: 'Workout routine', suppliesLabel: 'Equipment', stepsLabel: 'Exercises', focusLabel: 'Workout mode' },
  checklist: { emoji: '✅', title: 'Action checklist', suppliesLabel: 'Supplies', stepsLabel: 'Steps', focusLabel: 'Focus mode' },
};

interface Props {
  item: Item;
  plan: ActionPlan;
  onReunpack: () => void;
  onMarkDone: () => void;
}

export function ActionPlanCard({ item, plan, onReunpack, onMarkDone }: Props) {
  const toast = useToast();
  const meta = KIND_META[plan.kind];
  const [scale, setScale] = useState(1);
  const [focus, setFocus] = useState(false);
  const [addingSupply, setAddingSupply] = useState(false);
  const [addingStep, setAddingStep] = useState(false);
  const [newSupply, setNewSupply] = useState('');
  const [newSupplyQty, setNewSupplyQty] = useState('');
  const [newStep, setNewStep] = useState('');

  // Keep the screen awake while Cook / Workout mode is active (best-effort, silent fallback).
  useEffect(() => {
    if (!focus || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let released = false;
    let sentinel: { release: () => Promise<void> } | undefined;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock
      ?.request('screen')
      .then((s) => {
        if (released) void s.release();
        else sentinel = s;
      })
      .catch(() => {
        /* browser refused or battery saver */
      });
    return () => {
      released = true;
      void sentinel?.release().catch(() => {});
    };
  }, [focus]);

  const totalCount = plan.supplies.length + plan.steps.length;
  const doneCount = plan.supplies.filter((s) => s.done).length + plan.steps.filter((s) => s.done).length;
  const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
  const allStepsDone = plan.steps.length > 0 && plan.steps.every((s) => s.done);
  const allDone = totalCount > 0 && doneCount === totalCount;
  const scaledServings = plan.servings ? Math.max(1, Math.round(plan.servings * scale * 10) / 10) : undefined;

  const submitSupply = async (e: FormEvent) => {
    e.preventDefault();
    if (!newSupply.trim()) return;
    await addPlanEntry(item.id, 'supplies', newSupply, newSupplyQty || undefined);
    setNewSupply('');
    setNewSupplyQty('');
    setAddingSupply(false);
  };

  const submitStep = async (e: FormEvent) => {
    e.preventDefault();
    if (!newStep.trim()) return;
    await addPlanEntry(item.id, 'steps', newStep);
    setNewStep('');
    setAddingStep(false);
  };

  const removePlan = async () => {
    await clearPlan(item.id);
    toast('Plan removed');
  };

  return (
    <section className={`plan-card${focus ? ' focus' : ''}`} aria-label={meta.title}>
      <div className="plan-head">
        <h2 className="plan-title">
          <span aria-hidden>{meta.emoji}</span> {meta.title}
        </h2>
        {plan.duration && (
          <span className="plan-meta-pill">
            <Clock size={12} aria-hidden /> {plan.duration}
          </span>
        )}
        {totalCount > 0 && (
          <span className={`plan-meta-pill${allDone ? ' done' : ''}`}>
            {doneCount}/{totalCount}
          </span>
        )}
        <span className="spacer" />
        <button
          type="button"
          className={`btn small ${focus ? 'primary' : 'outline'}`}
          aria-pressed={focus}
          onClick={() => setFocus((f) => !f)}
          title="Enlarge text and keep screen awake while you do this"
        >
          <Flame size={15} aria-hidden /> {meta.focusLabel}
        </button>
      </div>

      {totalCount > 0 && (
        <div className="plan-progress" aria-hidden="true">
          <div className={`plan-progress-bar${allDone ? ' complete' : ''}`} style={{ width: `${pct}%` }} />
        </div>
      )}

      {plan.kind === 'recipe' && plan.supplies.length > 0 && (
        <div className="plan-toolbar">
          <div className="scale-group" role="group" aria-label="Scale recipe quantities">
            {SCALES.map((s) => (
              <button
                key={s.value}
                type="button"
                className="scale-btn"
                aria-pressed={scale === s.value}
                onClick={() => setScale(s.value)}
              >
                {s.label}
              </button>
            ))}
          </div>
          {scaledServings !== undefined && <span className="plan-servings">Serves {scaledServings}</span>}
          <span className="spacer" />
          <button type="button" className="link-btn" style={{ fontSize: 13 }} onClick={() => navigate('/shopping')}>
            <ShoppingBasket size={14} aria-hidden /> Shopping list
          </button>
        </div>
      )}

      {(plan.supplies.length > 0 || addingSupply) && (
        <>
          <div className="plan-subhead">
            <h3>{meta.suppliesLabel}</h3>
            {!addingSupply && (
              <button type="button" className="link-btn" style={{ fontSize: 12 }} onClick={() => setAddingSupply(true)}>
                <Plus size={13} aria-hidden /> Add
              </button>
            )}
          </div>
          <ul className="plan-list">
            {plan.supplies.map((s) => {
              const qty = plan.kind === 'recipe' ? scaleSupplyDetail(s.detail, scale) : s.detail;
              return (
                <li key={s.id} className={`plan-row${s.done ? ' checked' : ''}`}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={s.done}
                    aria-label={s.text}
                    className="plan-check"
                    onClick={() => void togglePlanEntry(item.id, 'supplies', s.id)}
                  >
                    {s.done && <Check size={14} strokeWidth={3} aria-hidden />}
                  </button>
                  <div className="plan-row-body" onClick={() => void togglePlanEntry(item.id, 'supplies', s.id)}>
                    {qty && <span className="plan-detail">{qty}</span>}
                    <span className="plan-row-text">{s.text}</span>
                  </div>
                  {!focus && (
                    <button
                      type="button"
                      className="plan-row-del"
                      aria-label={`Remove ${s.text}`}
                      onClick={() => void removePlanEntry(item.id, 'supplies', s.id)}
                    >
                      <X size={15} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {addingSupply && (
            <form className="plan-add-row" onSubmit={submitSupply}>
              {plan.kind === 'recipe' && (
                <input
                  className="input qty"
                  placeholder="Qty (200g)"
                  value={newSupplyQty}
                  onChange={(e) => setNewSupplyQty(e.target.value)}
                />
              )}
              <input
                className="input"
                placeholder={plan.kind === 'recipe' ? 'Ingredient…' : 'Item…'}
                value={newSupply}
                onChange={(e) => setNewSupply(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn small primary">
                Add
              </button>
              <button type="button" className="btn small outline" onClick={() => setAddingSupply(false)}>
                Cancel
              </button>
            </form>
          )}
        </>
      )}

      {(plan.steps.length > 0 || addingStep) && (
        <>
          <div className="plan-subhead">
            <h3>{meta.stepsLabel}</h3>
            {!addingStep && (
              <button type="button" className="link-btn" style={{ fontSize: 12 }} onClick={() => setAddingStep(true)}>
                <Plus size={13} aria-hidden /> Add
              </button>
            )}
          </div>
          <ol className="plan-list">
            {plan.steps.map((s, idx) => (
              <li key={s.id} className={`plan-row${s.done ? ' checked' : ''}`}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={s.done}
                  aria-label={`Step ${idx + 1}: ${s.text}`}
                  className="plan-step-num"
                  onClick={() => void togglePlanEntry(item.id, 'steps', s.id)}
                >
                  {s.done ? <Check size={14} strokeWidth={3} aria-hidden /> : idx + 1}
                </button>
                <div className="plan-row-body" onClick={() => void togglePlanEntry(item.id, 'steps', s.id)}>
                  <span className="plan-row-text">{s.text}</span>
                  {s.detail && <span className="plan-detail">{s.detail}</span>}
                </div>
                {!focus && (
                  <button
                    type="button"
                    className="plan-row-del"
                    aria-label={`Remove step ${idx + 1}`}
                    onClick={() => void removePlanEntry(item.id, 'steps', s.id)}
                  >
                    <X size={15} />
                  </button>
                )}
              </li>
            ))}
          </ol>
          {addingStep && (
            <form className="plan-add-row" onSubmit={submitStep}>
              <input
                className="input"
                placeholder={plan.kind === 'workout' ? 'Exercise…' : 'Next step…'}
                value={newStep}
                onChange={(e) => setNewStep(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn small primary">
                Add
              </button>
              <button type="button" className="btn small outline" onClick={() => setAddingStep(false)}>
                Cancel
              </button>
            </form>
          )}
        </>
      )}

      {allStepsDone && item.status === 'todo' && (
        <div className="plan-complete-cta">
          <span>All steps checked off! Log it in your journal?</span>
          <button type="button" className="btn small done" onClick={onMarkDone}>
            <Check size={15} strokeWidth={3} /> Mark done
          </button>
        </div>
      )}

      <div className="plan-foot">
        <button type="button" className="btn small outline" onClick={onReunpack}>
          <Sparkles size={14} /> Re-unpack
        </button>
        {!plan.supplies.length && !addingSupply && plan.kind === 'recipe' && (
          <button type="button" className="btn small outline" onClick={() => setAddingSupply(true)}>
            <Plus size={14} /> Add ingredient
          </button>
        )}
        {!plan.steps.length && !addingStep && (
          <button type="button" className="btn small outline" onClick={() => setAddingStep(true)}>
            <Plus size={14} /> Add step
          </button>
        )}
        {doneCount > 0 && (
          <button type="button" className="btn small outline" onClick={() => void resetPlanProgress(item.id)}>
            <RotateCcw size={14} /> Reset
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="icon-btn ghost" aria-label="Remove plan" title="Remove plan" onClick={removePlan}>
          <Trash2 size={16} />
        </button>
      </div>
    </section>
  );
}
