import { SvsResult } from '../models/svs.model';

export interface ImportedMatchup {
  battleAt: number;
  opponentStateId: string;
  prepResult: SvsResult;
  battleResult: SvsResult;
}

/**
 * Parses the SvS history sheet as it pastes out of a spreadsheet: a header row of battle dates
 * (YYYY-MM-DD), then one cell per date that is either "No Data" or
 * "Prep: Yes|No / Castle: Yes|No / Opposition: <state>". "Castle" is the battle result.
 * "No Data" dates are dropped. Throws if the cells don't line up with the dates.
 */
export function parseSvsHistory(text: string): ImportedMatchup[] {
  const firstCell = text.search(/No Data|Prep:/i);
  if (firstCell < 0) throw new Error('No "Prep:" or "No Data" entries found');
  const dates = [...text.slice(0, firstCell).matchAll(/(\d{4})-(\d{2})-(\d{2})/g)].map((m) =>
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])),
  );
  const cellRe = /No Data|Prep:\s*(Yes|No)\s*Castle:\s*(Yes|No)\s*Opposition:\s*(\d{1,5})/gi;
  const cells = [...text.slice(firstCell).matchAll(cellRe)];
  if (cells.length !== dates.length) {
    throw new Error(`Found ${dates.length} dates but ${cells.length} entries — they need to match one to one`);
  }
  const yes = (v: string): SvsResult => (v.toLowerCase() === 'yes' ? 'win' : 'loss');
  return cells.flatMap((c, i) =>
    c[1] ? [{ battleAt: dates[i], opponentStateId: c[3], prepResult: yes(c[1]), battleResult: yes(c[2]) }] : [],
  );
}
