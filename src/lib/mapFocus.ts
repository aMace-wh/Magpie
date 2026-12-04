import { navigate } from './router';

/**
 * "On my map" from a save: the Map screen opens on the map (not the Countries list), with that save's pin
 * selected. Kept here rather than in MapScreen so asking doesn't load Leaflet.
 */

let pending: string | undefined;

export function showOnMap(itemId: string): void {
  pending = itemId;
  navigate('/map');
}

/** Reads the pending save to focus without clearing it (safe in React StrictMode render/initializers). */
export function peekMapFocus(): string | undefined {
  return pending;
}

/** Clears the pending focus once the Map screen has committed it in an effect. */
export function clearMapFocus(itemId?: string): void {
  if (itemId === undefined || pending === itemId) pending = undefined;
}

/** The save to focus, once: the next Map screen takes it. */
export function takeMapFocus(): string | undefined {
  const id = pending;
  pending = undefined;
  return id;
}
