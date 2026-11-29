/**
 * SvS (State vs State) history for one state: every matchup it played, how prep and battle
 * went, and the president terms that came out of it.
 *
 * How the president works (as this alliance's state runs it):
 *  - win prep AND battle  -> supreme president
 *  - win one, lose one    -> regular president
 *  - lose both            -> no president
 *  - a regular president also hands over to the next alliance in the rotation every 2 weeks.
 *
 * The rotation order itself (which alliance is next in line) is a per-state list kept by the
 * state admins in `svs_rotation/{stateId}`.
 */
export type SvsResult = 'win' | 'loss';
export type PresidentKind = 'regular' | 'supreme';

/** How long a regular president holds the seat before it moves to the next alliance in line. */
export const REGULAR_TERM_DAYS = 14;

/** `svs_matchups/{id}` — one SvS round. `prepResult`/`battleResult` stay null until it's played. */
export interface SvsMatchup {
  id: string;
  stateId: string;
  /** Battle day, UTC midnight epoch ms. */
  battleAt: number;
  opponentStateId: string;
  prepResult: SvsResult | null;
  battleResult: SvsResult | null;
  notes?: string;
  updatedAt: number;
  updatedBy: string;
}

/** `svs_presidents/{id}` — one president term, from an SvS result or a 2-week rotation handover. */
export interface PresidentTerm {
  id: string;
  stateId: string;
  /** Day the term started, UTC midnight epoch ms. */
  startAt: number;
  kind: PresidentKind;
  allianceId: string;
  /** Optional in-game name of the player who held it. */
  presidentName?: string;
  /** The matchup that earned this term, if any (a 2-week handover has none). */
  matchupId?: string;
  updatedAt: number;
  updatedBy: string;
}

/** `svs_rotation/{stateId}` — the order alliances take turns as regular president. */
export interface SvsRotation {
  stateId: string;
  order: string[];
  updatedAt: number;
  updatedBy: string;
}

/** What kind of president a prep/battle result earns. `undefined` while either half is unplayed, `null` for no president. */
export function presidentFromResults(prep: SvsResult | null, battle: SvsResult | null): PresidentKind | null | undefined {
  if (!prep || !battle) return undefined;
  if (prep === 'win' && battle === 'win') return 'supreme';
  if (prep === 'loss' && battle === 'loss') return null;
  return 'regular';
}

/**
 * The alliance after `currentAllianceId` in the rotation, wrapping around. With no current
 * holder (or one that's not in the rotation), the first alliance in the order is next.
 */
export function nextInLine(order: string[], currentAllianceId: string | undefined): string | undefined {
  if (order.length === 0) return undefined;
  const i = currentAllianceId ? order.indexOf(currentAllianceId) : -1;
  return order[(i + 1) % order.length];
}
