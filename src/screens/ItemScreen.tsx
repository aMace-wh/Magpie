import {
  ArrowLeft,
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronRight,
  Download,
  ExternalLink,
  MapPin,
  Navigation,
  Pencil,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
  Users,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionPlanCard } from '../components/ActionPlanCard';
import { Ago } from '../components/Ago';
import { EditableText } from '../components/EditableText';
import { MiniMap } from '../components/LazyMiniMap';
import { OriginalPreview } from '../components/OriginalPreview';
import { PlacePicker } from '../components/PlacePicker';
import { ReviewSheet } from '../components/ReviewSheet';
import { ShareSheet } from '../components/ShareSheet';
import { SourceIcon } from '../components/SourceIcon';
import { Stars } from '../components/Stars';
import { TagInput } from '../components/TagInput';
import { Thumb } from '../components/Thumb';
import { useToast } from '../components/Toast';
import { UnpackSheet } from '../components/UnpackSheet';
import { WhenBadge } from '../components/WhenBadge';
import { WhenEditor } from '../components/WhenEditor';
import { calendarEventFromItem, downloadIcs, googleCalendarUrl, icsFileName, toIcs } from '../lib/calendar';
import { hostOf, normalizeUrl, sourceLabel } from '../lib/classify';
import { allTags, db, deleteItem, markTodo, toggleItemInCollection, updateItem } from '../lib/db';
import { authorOf, embedFor, originalTextOf } from '../lib/embed';
import { analyzeNote, enrichItem, REFRESH_OPTIONS } from '../lib/enrich';
import { useClock } from '../lib/clock';
import { dayLabel, plural } from '../lib/format';
import { directionsLink } from '../lib/geo';
import { useLiveQuery } from '../lib/live';
import { flagEmoji, placeCountryCode, placeLabel } from '../lib/location';
import { showOnMap } from '../lib/mapFocus';
import { goBack, navigate } from '../lib/router';
import { useSettings } from '../lib/settings';
import { matchesRules } from '../lib/smart';
import { ITEM_TYPES, TYPE_INFO, type Item, type ItemType, type When } from '../lib/types';
import { unpackItem } from '../lib/unpack';
import { findWhen, formatWhen, relativeWhen } from '../lib/when';

/** "tomorrow", "on now", "ended": where a dated save stands, kept current by the shared clock. */
function WhenFromNow({ when }: { when: When }) {
  const relative = useClock((now) => relativeWhen(when, new Date(now)));
  return relative ? (
    <span className="item-meta-when dot">
      <CalendarDays size={14} aria-hidden /> {relative}
    </span>
  ) : null;
}

/** True once `active` has lasted `ms` — time to say "Still…" or show a loading state. */
function useSlow(active: boolean, ms = 4000): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!active) return;
    const timer = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && slow;
}

export function ItemScreen({ id }: { id: string }) {
  const toast = useToast();
  const settings = useSettings();
  // null = not found, undefined = still loading.
  const item = useLiveQuery(async () => (await db.items.get(id)) ?? null, [id]);
  const collections = useLiveQuery(() => db.collections.orderBy('createdAt').toArray(), []) ?? [];
  const tags = useLiveQuery(() => allTags(), []) ?? [];
  const splitChildren = useLiveQuery(() => db.items.filter((i) => i.parentId === id).toArray(), [id]) ?? [];
  const parentItem = useLiveQuery(async () => (item?.parentId ? (await db.items.get(item.parentId)) ?? null : null), [item?.parentId]);
  const [reviewing, setReviewing] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [dating, setDating] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [unpacking, setUnpacking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const slowRefresh = useSlow(refreshing);
  // The last refresh: leaving the save cancels whatever it's still fetching.
  const refreshCtrl = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => refreshCtrl.current?.abort(), [id]);
  // A quiet loading state, only when opening takes a moment.
  const slowLoad = useSlow(item === undefined, 400);

  // A date mentioned in the post, offered in the date editor.
  const suggestion = useMemo(() => {
    const text = [item?.title, item?.note, item?.sharedText, item?.description].filter(Boolean).join('\n');
    return text ? findWhen(text)?.when : undefined;
  }, [item?.title, item?.note, item?.sharedText, item?.description]);

  // Quick offline preview of what Unpack can extract from this save, for the CTA label.
  const unpackHint = useMemo(() => {
    if (!item || item.plan) return undefined;
    const draft = unpackItem(item);
    if (draft.recommended === 'spots' && draft.spots.length >= 2) {
      return `Split into ${plural(draft.spots.length, 'map place')}`;
    }
    if (draft.plan) {
      if (draft.plan.kind === 'recipe' && (draft.plan.supplies.length || draft.plan.steps.length)) {
        const parts = [
          draft.plan.supplies.length ? plural(draft.plan.supplies.length, 'ingredient') : '',
          draft.plan.steps.length ? plural(draft.plan.steps.length, 'step') : '',
        ].filter(Boolean);
        return `Unpack recipe (${parts.join(' · ')})`;
      }
      if (draft.plan.kind === 'workout' && draft.plan.steps.length) {
        return `Unpack workout (${plural(draft.plan.steps.length, 'exercise')})`;
      }
      if (draft.plan.steps.length >= 2) {
        return `Unpack checklist (${plural(draft.plan.steps.length, 'step')})`;
      }
    }
    return 'Unpack into checklist or places';
  }, [item]);

  if (item === undefined) {
    return slowLoad ? (
      <div className="empty" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>Opening this save…</p>
      </div>
    ) : null;
  }
  if (item === null) {
    return (
      <div className="empty">
        <div className="emoji">🪶</div>
        <h2>This save is gone</h2>
        <p>It may have been deleted.</p>
        <button className="btn primary" onClick={() => navigate('/', { replace: true })}>
          Back to library
        </button>
      </div>
    );
  }

  const info = TYPE_INFO[item.type];
  const from = sourceLabel(item.source) ?? item.siteName ?? hostOf(item.url);
  // Only web and map links are ever opened.
  const href = normalizeUrl(item.url);
  const openLabel = from ? `in ${from}` : href?.startsWith('geo:') ? 'in Maps' : 'link';
  const manual = collections.filter((c) => c.kind === 'manual');
  const smart = collections.filter((c) => c.kind === 'smart' && c.rules && matchesRules(item, c.rules));
  const calEvent = calendarEventFromItem(item);
  const friend = item.from ? item.from.name?.trim() || 'a friend' : undefined;
  const place = item.place;
  const placeText = place ? placeLabel(place) : '';
  const placeName = place?.name?.trim() || placeText || 'Pinned spot';
  const description = item.description?.trim();
  // OriginalPreview already shows the description when there's no shared text.
  const showDescription = !!description && !authorOf(item) && originalTextOf(item) !== description;

  const remove = async () => {
    const copy = { ...item };
    await deleteItem(item.id);
    goBack('/');
    toast('Deleted', { label: 'Undo', onClick: () => void db.items.put(copy) });
  };

  const refresh = async () => {
    refreshCtrl.current?.abort();
    const ctrl = new AbortController();
    refreshCtrl.current = ctrl;
    setRefreshing(true);
    try {
      // Someone's waiting: its place lookup goes ahead of background ones, and the spinner stops once
      // the preview is in (city / country fill in after).
      let problem: string | undefined;
      const fetched = await enrichItem(item.id, {
        ...REFRESH_OPTIONS,
        priority: 'user',
        signal: ctrl.signal,
        waitForPlace: false,
        onProblem: (p) => (problem = p),
      });
      if (ctrl.signal.aborted) return;
      if (fetched) toast('Preview updated');
      else if (navigator.onLine === false) toast("You're offline — try again when you're back online.");
      else if (problem === 'limited') toast('The preview service has run out of requests for today — try again tomorrow.');
      else if (problem === 'unavailable') toast(`${sourceLabel(item.source) ?? 'The site'} isn't showing this post publicly — open it there to see it.`);
      else if (problem === 'timeout') toast('The preview service is taking too long — try again in a bit.');
      else toast("Couldn't fetch a preview right now.");
    } catch {
      if (!ctrl.signal.aborted) toast("Couldn't fetch a preview");
    } finally {
      if (refreshCtrl.current === ctrl) setRefreshing(false);
    }
  };

  const addToCalendar = () => {
    if (calEvent && !downloadIcs(icsFileName(item.title), toIcs([calEvent]))) toast("Couldn't create the calendar file");
  };

  return (
    <div className="item-wrap">
      <div className="item-hero">
        <Thumb item={item} label={false} />
        <div className="item-hero-bar">
          <button className="icon-btn on-image" aria-label="Back" onClick={() => goBack('/')}>
            <ArrowLeft size={20} />
          </button>
          <span className="spacer" />
          <button className="icon-btn on-image" aria-label="Share" onClick={() => setSharing(true)}>
            <Share2 size={18} />
          </button>
          <button className="icon-btn on-image" aria-label="Delete" onClick={remove}>
            <Trash2 size={18} />
          </button>
        </div>
      </div>

      <EditableText className="item-title" label="Title" value={item.title} onSave={(title) => updateItem(item.id, { title: title.trim() || 'Untitled' })} />

      <div className="item-meta">
        <select className="select" aria-label="Kind" value={item.type} onChange={(e) => updateItem(item.id, { type: e.target.value as ItemType })}>
          {ITEM_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_INFO[t].emoji} {TYPE_INFO[t].label}
            </option>
          ))}
        </select>
        {/* Dots separate these; one that would start a wrapped line is clipped (see .dots). */}
        <span className="item-meta-facts dots">
          {from && (
            <span className="item-meta-source dot">
              <SourceIcon source={item.source} size={18} />
              <span>{from}</span>
            </span>
          )}
          <span className="dot">
            saved <Ago at={item.createdAt} />
          </span>
          {calEvent && <WhenFromNow when={calEvent.when} />}
        </span>
        {friend && (
          <span className="pill item-from" title={item.from && Number.isFinite(item.from.at) ? `Added ${dayLabel(item.from.at)}` : undefined}>
            <Users size={13} aria-hidden />
            <span>Shared by {friend}</span>
          </span>
        )}
        {parentItem && (
          <button
            type="button"
            className="pill item-parent"
            onClick={() => navigate(`/item/${encodeURIComponent(parentItem.id)}`)}
          >
            <Sparkles size={12} aria-hidden />
            <span>From {parentItem.title}</span>
          </button>
        )}
      </div>

      {href && (
        <a className="btn block primary" href={href} target="_blank" rel="noreferrer" style={{ marginBottom: 12 }}>
          <ExternalLink size={18} /> Open {openLabel}
        </a>
      )}

      {item.status === 'todo' ? (
        <button className="btn block done" onClick={() => setReviewing(true)}>
          <Check size={18} strokeWidth={3} /> {info.doneAction}
        </button>
      ) : (
        <div className="panel done-panel">
          <div className="head">
            <Check size={18} strokeWidth={3} /> {info.done} · {dayLabel(item.doneAt ?? item.updatedAt)}
            <span className="spacer" />
            <button className="btn small outline" onClick={() => setReviewing(true)}>
              <Pencil size={14} /> Edit
            </button>
            <button className="icon-btn ghost" aria-label="Mark as not done" title="Mark as not done" onClick={() => markTodo(item.id)}>
              <Undo2 size={18} />
            </button>
          </div>
          {item.rating ? (
            <div style={{ marginTop: 8 }}>
              <Stars value={item.rating} size={18} />
            </div>
          ) : null}
          {item.review && <blockquote>{item.review}</blockquote>}
        </div>
      )}

      <OriginalPreview item={item} />
      <WalledNote item={item} />

      {item.plan ? (
        <ActionPlanCard item={item} plan={item.plan} onReunpack={() => setUnpacking(true)} onMarkDone={() => setReviewing(true)} />
      ) : (
        <button type="button" className="btn block outline unpack-cta" onClick={() => setUnpacking(true)}>
          <Sparkles size={17} aria-hidden /> {unpackHint ?? 'Unpack'}
        </button>
      )}

      {splitChildren.length > 0 && (
        <section className="panel unpacked-spots" aria-label="Unpacked places">
          <div className="unpacked-spots-head">
            <strong>
              <MapPin size={15} aria-hidden /> Unpacked places ({splitChildren.length})
            </strong>
            <button type="button" className="link-btn" style={{ fontSize: 13 }} onClick={() => navigate('/map')}>
              View map
            </button>
          </div>
          <ul className="unpacked-spots-list">
            {splitChildren.map((child) => (
              <li key={child.id}>
                <button
                  type="button"
                  className="unpacked-spot-btn"
                  onClick={() => navigate(`/item/${encodeURIComponent(child.id)}`)}
                >
                  <span aria-hidden>{child.place ? flagEmoji(placeCountryCode(child.place), '📍') : '📍'}</span>
                  <span className="grow">
                    <span className="t">{child.title}</span>
                    <span className="s">
                      {child.place ? placeLabel(child.place) || 'Pinned on map' : child.locatePending ? 'Locating…' : child.note || 'Place save'}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="section-title">When</h2>
      {calEvent ? (
        <>
          <WhenBadge when={calEvent.when} variant="inline" />
          {calEvent.when.source && <p className="hint when-source">From “{calEvent.when.source}”</p>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn small outline" onClick={() => setDating(true)}>
              <Pencil size={16} /> Change
            </button>
            <a className="btn small outline" href={googleCalendarUrl(calEvent)} target="_blank" rel="noreferrer">
              <CalendarPlus size={16} /> Google Calendar
            </a>
            <button className="btn small outline" onClick={addToCalendar}>
              <Download size={16} /> Add to calendar (.ics)
            </button>
          </div>
        </>
      ) : (
        <>
          <button className="btn outline small" onClick={() => setDating(true)}>
            <CalendarDays size={16} /> Add a date
          </button>
          {suggestion && <p className="hint">Spotted in the post: {formatWhen(suggestion)}</p>}
        </>
      )}

      <h2 className="section-title">Location</h2>
      {place ? (
        <>
          <div className="place-head">
            <span className="place-flag" aria-hidden>
              {flagEmoji(placeCountryCode(place), '📍')}
            </span>
            <strong>{placeName}</strong>
            {placeText && placeText !== placeName && <span className="place-sub">{placeText}</span>}
          </div>
          <MiniMap place={place} item={item} onClick={() => setPlacing(true)} />
          {place.address && place.address !== placeName && <p className="hint">{place.address}</p>}
          <div className="row" style={{ marginTop: 10 }}>
            <a className="btn small outline" href={directionsLink(place)} target="_blank" rel="noreferrer">
              <Navigation size={16} /> Directions
            </a>
            <button className="btn small outline" onClick={() => showOnMap(item.id)}>
              <MapPin size={16} /> On my map
            </button>
            <button className="btn small outline" onClick={() => setPlacing(true)}>
              <Pencil size={16} /> Change
            </button>
          </div>
        </>
      ) : (
        <button className="btn outline small" onClick={() => setPlacing(true)}>
          <MapPin size={16} /> Add a location
        </button>
      )}

      <h2 className="section-title">Tags</h2>
      <TagInput tags={item.tags} onChange={(t) => updateItem(item.id, { tags: t })} suggestions={tags.map((t) => t.tag)} />

      <h2 className="section-title">Collections</h2>
      <div className="chips wrap">
        {manual.map((c) => {
          const on = item.collectionIds.includes(c.id);
          return (
            <button key={c.id} className="chip" aria-pressed={on} onClick={() => toggleItemInCollection(item.id, c.id)}>
              {c.emoji} {c.name}
            </button>
          );
        })}
        {smart.map((c) => (
          <button key={c.id} className="chip" onClick={() => navigate(`/collections/${c.id}`)} title="Added automatically by a smart collection">
            <Zap size={13} /> {c.emoji} {c.name}
          </button>
        ))}
        {manual.length === 0 && smart.length === 0 && (
          <button className="chip dashed" onClick={() => navigate('/collections')}>
            Create a collection
          </button>
        )}
      </div>

      <h2 className="section-title">Notes</h2>
      <EditableText
        className="textarea note-area"
        label="Notes"
        multiline
        value={item.note ?? ''}
        placeholder="Ingredients to buy, who recommended it, when it's open…"
        onSave={async (note) => {
          await updateItem(item.id, { note: note.trim() || undefined });
          // A pasted caption: pick up its date and place.
          if (note.trim()) void analyzeNote(item.id);
        }}
      />

      {showDescription && (
        <>
          <h2 className="section-title">From the page</h2>
          <p className="description">{description}</p>
        </>
      )}

      <div className="danger-zone">
        {item.url?.startsWith('http') && settings.previews && (
          <button className="btn small outline" onClick={refresh} disabled={refreshing}>
            {refreshing ? <span className="spinner" /> : <RefreshCw size={16} />} {slowRefresh ? 'Still fetching…' : 'Refresh preview'}
          </button>
        )}
        {slowRefresh && (
          <button className="btn small outline" onClick={() => refreshCtrl.current?.abort()}>
            Cancel
          </button>
        )}
        <span className="sr-only" role="status">
          {slowRefresh ? 'Still fetching the preview' : ''}
        </span>
        <button className="btn small danger" onClick={remove}>
          <Trash2 size={16} /> Delete
        </button>
      </div>

      <ReviewSheet item={item} open={reviewing} onClose={() => setReviewing(false)} />
      <PlacePicker item={item} open={placing} onClose={() => setPlacing(false)} />
      <WhenEditor
        open={dating}
        value={item.when}
        suggestion={suggestion}
        onSave={(when) => void updateItem(item.id, { when })}
        onClose={() => setDating(false)}
      />
      <ShareSheet open={sharing} onClose={() => setSharing(false)} target={{ kind: 'item', item }} />
      <UnpackSheet item={item} open={unpacking} onClose={() => setUnpacking(false)} />
    </div>
  );
}

// Platforms that show preview services a login page instead of the post.
const WALLED: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };

/** Says why a save from Instagram & co. came in bare, and what to do about it. */
function WalledNote({ item }: { item: Item }) {
  const unavailable = item.previewIssue === 'unavailable';
  // Any platform can keep a post from the public (TikTok too); the login wall is Instagram's, Facebook's and Threads'.
  const platform = item.source ? (WALLED[item.source] ?? (unavailable ? sourceLabel(item.source) : undefined)) : undefined;
  if (!platform) return null;
  // Anything beyond the link itself: a caption, a picture or a description from the page.
  const caption = (item.sharedText ?? '').replace(/https?:\/\/\S+/g, '').trim();
  if (item.image || item.description || caption || item.note) return null;
  const canEmbed = !!embedFor(item.url);
  if (unavailable) {
    return (
      <p className="hint walled-note">
        {platform} isn't showing this post publicly, so Magpie can't get its picture or caption. It may have been deleted or
        made private, or {platform} only shows it to signed-in people or in some countries.{' '}
        {canEmbed ? `Try “Load original post” above, or open it in ${platform}.` : `Open it in ${platform} to see it.`} To have
        Magpie pick up the date and place, copy the caption in {platform} and paste it into Notes below. You can also add them
        yourself.
      </p>
    );
  }
  return (
    <p className="hint walled-note">
      {platform} doesn't let other apps read its posts, so Magpie couldn't get the picture, caption or location.{' '}
      {canEmbed ? 'Tap “Load original post” above to see it.' : `Open it in ${platform} to see it.`} To have Magpie pick up the date and
      place, copy the caption in {platform} and paste it into Notes below. You can also add them yourself.
    </p>
  );
}
