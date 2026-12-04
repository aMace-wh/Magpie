import { ArrowLeft, Check, Copy, RotateCcw, ShoppingBasket } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useToast } from '../components/Toast';
import { db } from '../lib/db';
import { plural } from '../lib/format';
import { useLiveQuery } from '../lib/live';
import { goBack, navigate } from '../lib/router';
import { copyText } from '../lib/shareSheet';
import { buildShoppingList, formatShoppingListText } from '../lib/unpack';
import { setPlanEntriesDone } from '../lib/unpackActions';

export function ShoppingListScreen() {
  const toast = useToast();
  const items = useLiveQuery(() => db.items.orderBy('createdAt').reverse().toArray(), []);
  const [recipeFilter, setRecipeFilter] = useState<string>('all');

  const sourceItems = useMemo(
    () => (items ?? []).filter((i) => i.status === 'todo' && (i.plan?.supplies.length ?? 0) > 0),
    [items],
  );

  const filteredItems = useMemo(
    () => (recipeFilter === 'all' ? sourceItems : sourceItems.filter((i) => i.id === recipeFilter)),
    [sourceItems, recipeFilter],
  );

  const entries = useMemo(() => buildShoppingList(filteredItems), [filteredItems]);
  const remaining = entries.filter((e) => !e.done).length;
  const checked = entries.length - remaining;

  const copyList = async () => {
    const text = formatShoppingListText(entries);
    if (!text) return toast('Everything is already checked off!');
    const ok = await copyText(text);
    toast(ok ? `Copied ${plural(remaining, 'item')} to clipboard` : "Couldn't copy to clipboard");
  };

  const resetAll = async () => {
    const refs = entries.flatMap((e) => e.refs.map((r) => ({ itemId: r.itemId, stepId: r.stepId })));
    if (!refs.length) return;
    await setPlanEntriesDone(refs, false);
    toast('Shopping list reset');
  };

  return (
    <>
      <header className="page-header">
        <button className="icon-btn" aria-label="Back" onClick={() => goBack('/')}>
          <ArrowLeft size={20} />
        </button>
        <h1 className="page-title">Shopping list</h1>
        <span className="spacer" />
        {entries.length > 0 && (
          <button className="btn small outline" onClick={copyList}>
            <Copy size={15} /> Copy
          </button>
        )}
      </header>

      {items === undefined ? null : entries.length === 0 ? (
        <div className="empty">
          <div className="emoji">🧺</div>
          <h2>Nothing on your list yet</h2>
          <p>Open any saved recipe and tap <strong>Unpack</strong> to pull its ingredients into one checkable shopping list.</p>
          <button className="btn primary" onClick={() => navigate('/')}>
            Back to library
          </button>
        </div>
      ) : (
        <div className="shopping-wrap">
          {sourceItems.length > 1 && (
            <div className="chips" role="group" aria-label="Filter by save" style={{ marginBottom: 14 }}>
              <button
                type="button"
                className="chip"
                aria-pressed={recipeFilter === 'all'}
                onClick={() => setRecipeFilter('all')}
              >
                All ({sourceItems.length})
              </button>
              {sourceItems.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  className="chip"
                  aria-pressed={recipeFilter === it.id}
                  onClick={() => setRecipeFilter(it.id)}
                >
                  {it.title}
                </button>
              ))}
            </div>
          )}

          <div className="shopping-summary">
            <span>
              <ShoppingBasket size={16} aria-hidden />{' '}
              {remaining > 0 ? `${plural(remaining, 'item')} left to get` : 'All picked up!'}
            </span>
            {checked > 0 && (
              <button type="button" className="link-btn" style={{ fontSize: 13 }} onClick={resetAll}>
                <RotateCcw size={13} aria-hidden /> Uncheck all
              </button>
            )}
          </div>

          <ul className="plan-list">
            {entries.map((entry) => {
              const qtys = entry.refs.map((r) => r.detail).filter(Boolean);
              const toggle = () =>
                void setPlanEntriesDone(
                  entry.refs.map((r) => ({ itemId: r.itemId, stepId: r.stepId })),
                  !entry.done,
                );
              return (
                <li key={entry.key} className={`plan-row${entry.done ? ' checked' : ''}`}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={entry.done}
                    aria-label={entry.name}
                    className="plan-check"
                    onClick={toggle}
                  >
                    {entry.done && <Check size={14} strokeWidth={3} aria-hidden />}
                  </button>
                  <div className="shopping-row-main">
                    <div className="plan-row-body" onClick={toggle}>
                      {qtys.length > 0 && <span className="plan-detail">{qtys.join(' + ')}</span>}
                      <span className="plan-row-text">{entry.name}</span>
                    </div>
                    <div className="shopping-refs">
                      {entry.refs.map((r) => (
                        <button
                          key={`${r.itemId}:${r.stepId}`}
                          type="button"
                          className="shopping-ref-link"
                          onClick={() => navigate(`/item/${encodeURIComponent(r.itemId)}`)}
                        >
                          {r.itemTitle}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
