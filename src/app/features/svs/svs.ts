import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatToolbarModule } from '@angular/material/toolbar';
import { AuthService } from '../../core/services/auth.service';
import { AllianceService } from '../../core/services/alliance.service';
import { SvsService } from '../../core/services/svs.service';
import { RANK } from '../../core/constants/roles';
import { Alliance } from '../../core/models/alliance.model';
import { ImportedMatchup, parseSvsHistory } from '../../core/utils/svs-import';
import {
  PresidentKind,
  PresidentTerm,
  REGULAR_TERM_DAYS,
  SvsMatchup,
  SvsResult,
  SvsRotation,
  nextInLine,
  presidentFromResults,
} from '../../core/models/svs.model';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `<input type="date">` value <-> UTC midnight epoch ms, so a date never shifts with the viewer's time zone. */
function toDateInput(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
function fromDateInput(value: string): number {
  const [y, m, d] = value.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function todayUtc(): number {
  return fromDateInput(toDateInput(Date.now()));
}

interface MatchupForm {
  id?: string;
  battleDate: string;
  opponentStateId: string;
  prepResult: SvsResult | '';
  battleResult: SvsResult | '';
  notes: string;
}

interface TermForm {
  id?: string;
  startDate: string;
  kind: PresidentKind;
  allianceId: string;
  presidentName: string;
  matchupId: string;
}

@Component({
  selector: 'app-svs',
  imports: [
    FormsModule,
    DatePipe,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSnackBarModule,
    MatToolbarModule,
  ],
  templateUrl: './svs.html',
  styleUrl: './svs.scss',
})
export class SvsComponent {
  private auth = inject(AuthService);
  private svs = inject(SvsService);
  private allianceService = inject(AllianceService);
  private router = inject(Router);
  private snackBar = inject(MatSnackBar);

  readonly stateId = inject(ActivatedRoute).snapshot.paramMap.get('stateId')!;
  readonly isAuthenticated = this.auth.isAuthenticated;
  readonly regularTermDays = REGULAR_TERM_DAYS;

  // Public page, same as fortress: anyone can view, state_admin (own state) or superadmin edits.
  // firestore.rules is what actually enforces it.
  readonly canEdit = computed(() => {
    const account = this.auth.account();
    if (!account || !this.auth.isActive()) return false;
    return account.rank <= RANK.STATE_ADMIN && (account.rank === RANK.SUPERADMIN || account.stateId === this.stateId);
  });

  private readonly rawMatchups = toSignal(this.svs.matchups$(this.stateId), { initialValue: [] as SvsMatchup[] });
  private readonly rawTerms = toSignal(this.svs.presidents$(this.stateId), { initialValue: [] as PresidentTerm[] });
  private readonly rotation = toSignal(this.svs.rotation$(this.stateId), { initialValue: undefined as SvsRotation | undefined });
  private readonly rawAlliances = toSignal(this.allianceService.listForState$(this.stateId), { initialValue: [] as Alliance[] });

  /** Real alliances only — foundry-planner's "state alliance" docs share the collection but never hold president. */
  readonly alliances = computed(() =>
    this.rawAlliances()
      .filter((a) => (a as Alliance & { type?: string }).type !== 'state_event')
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  private readonly allianceById = computed(() => new Map(this.rawAlliances().map((a) => [a.id, a])));

  allianceName(id: string | undefined): string {
    if (!id) return '—';
    return this.allianceById().get(id)?.name ?? id.replace(/^\d+-/, '');
  }

  readonly matchups = computed(() => [...this.rawMatchups()].sort((a, b) => b.battleAt - a.battleAt));
  readonly terms = computed(() => [...this.rawTerms()].sort((a, b) => b.startAt - a.startAt));
  readonly rotationOrder = computed(() => this.rotation()?.order ?? []);

  private readonly termByMatchup = computed(() => {
    const map = new Map<string, PresidentTerm>();
    for (const t of this.rawTerms()) if (t.matchupId) map.set(t.matchupId, t);
    return map;
  });
  termFor(m: SvsMatchup): PresidentTerm | undefined {
    return this.termByMatchup().get(m.id);
  }

  readonly record = computed(() => {
    const played = this.rawMatchups().filter((m) => m.prepResult && m.battleResult);
    const count = (r: SvsResult, key: 'prepResult' | 'battleResult') => played.filter((m) => m[key] === r).length;
    return {
      played: played.length,
      prepWins: count('win', 'prepResult'),
      battleWins: count('win', 'battleResult'),
      supreme: played.filter((m) => presidentFromResults(m.prepResult, m.battleResult) === 'supreme').length,
    };
  });

  /** The latest term that has already started. A term entered ahead of time doesn't count yet. */
  readonly current = computed(() => this.terms().find((t) => t.startAt <= todayUtc()));
  readonly nextAllianceId = computed(() => nextInLine(this.rotationOrder(), this.current()?.allianceId));
  /** When a regular term is due to hand over. A supreme term has no fixed end. */
  readonly nextHandoverAt = computed(() => {
    const c = this.current();
    return c?.kind === 'regular' ? c.startAt + REGULAR_TERM_DAYS * DAY_MS : undefined;
  });
  readonly upcomingMatchup = computed(() =>
    [...this.rawMatchups()].filter((m) => !m.battleResult && m.battleAt >= todayUtc()).sort((a, b) => a.battleAt - b.battleAt)[0],
  );

  outcome(m: SvsMatchup): PresidentKind | null | undefined {
    return presidentFromResults(m.prepResult, m.battleResult);
  }

  // --- matchup form ---
  readonly matchupForm = signal<MatchupForm | null>(null);

  newMatchup(): void {
    this.matchupForm.set({ battleDate: toDateInput(todayUtc()), opponentStateId: '', prepResult: '', battleResult: '', notes: '' });
  }

  editMatchup(m: SvsMatchup): void {
    this.matchupForm.set({
      id: m.id,
      battleDate: toDateInput(m.battleAt),
      opponentStateId: m.opponentStateId,
      prepResult: m.prepResult ?? '',
      battleResult: m.battleResult ?? '',
      notes: m.notes ?? '',
    });
  }

  async saveMatchup(): Promise<void> {
    const f = this.matchupForm();
    const uid = this.auth.account()?.uid;
    if (!f || !uid || !this.canEdit()) return;
    const opponent = f.opponentStateId.trim();
    if (!f.battleDate || !/^\d{1,5}$/.test(opponent)) {
      this.snackBar.open('Enter the battle date and the opponent state number', '', { duration: 3000 });
      return;
    }
    try {
      const id = await this.svs.saveMatchup(
        this.stateId,
        f.id,
        {
          battleAt: fromDateInput(f.battleDate),
          opponentStateId: opponent,
          prepResult: f.prepResult || null,
          battleResult: f.battleResult || null,
          notes: f.notes.trim() || undefined,
        },
        uid,
      );
      this.matchupForm.set(null);
      // Both halves are in and they earned a president nobody has recorded yet: open the term form for it.
      const kind = presidentFromResults(f.prepResult || null, f.battleResult || null);
      if (kind && !this.termByMatchup().has(id)) this.recordTermFor({ id, battleAt: fromDateInput(f.battleDate) }, kind);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  async deleteMatchup(m: SvsMatchup): Promise<void> {
    if (!this.canEdit() || !confirm(`Delete the matchup against state ${m.opponentStateId}?`)) return;
    try {
      await this.svs.deleteMatchup(m.id);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  // --- president term form ---
  readonly termForm = signal<TermForm | null>(null);

  /** Prefilled for the president an SvS result earned: next alliance in line, starting on battle day. */
  recordTermFor(m: Pick<SvsMatchup, 'id' | 'battleAt'>, kind: PresidentKind): void {
    this.termForm.set({
      startDate: toDateInput(m.battleAt),
      kind,
      allianceId: this.nextAllianceId() ?? '',
      presidentName: '',
      matchupId: m.id,
    });
  }

  /** Prefilled for the 2-week regular handover to the next alliance in line. */
  recordHandover(): void {
    this.termForm.set({
      startDate: toDateInput(this.nextHandoverAt() ?? todayUtc()),
      kind: 'regular',
      allianceId: this.nextAllianceId() ?? '',
      presidentName: '',
      matchupId: '',
    });
  }

  editTerm(t: PresidentTerm): void {
    this.termForm.set({
      id: t.id,
      startDate: toDateInput(t.startAt),
      kind: t.kind,
      allianceId: t.allianceId,
      presidentName: t.presidentName ?? '',
      matchupId: t.matchupId ?? '',
    });
  }

  async saveTerm(): Promise<void> {
    const f = this.termForm();
    const uid = this.auth.account()?.uid;
    if (!f || !uid || !this.canEdit()) return;
    if (!f.startDate || !f.allianceId) {
      this.snackBar.open('Pick the start date and the alliance', '', { duration: 3000 });
      return;
    }
    try {
      await this.svs.savePresident(
        this.stateId,
        f.id,
        {
          startAt: fromDateInput(f.startDate),
          kind: f.kind,
          allianceId: f.allianceId,
          presidentName: f.presidentName.trim() || undefined,
          matchupId: f.matchupId || undefined,
        },
        uid,
      );
      this.termForm.set(null);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  async deleteTerm(t: PresidentTerm): Promise<void> {
    if (!this.canEdit() || !confirm(`Delete ${this.allianceName(t.allianceId)}'s president term?`)) return;
    try {
      await this.svs.deletePresident(t.id);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  matchupLabel(id: string | undefined): string {
    const m = id ? this.rawMatchups().find((x) => x.id === id) : undefined;
    return m ? `vs state ${m.opponentStateId}` : '';
  }

  // --- rotation order ---
  readonly rotationDraft = signal<string[] | null>(null);
  addAllianceId = '';

  readonly rotationCandidates = computed(() => {
    const inDraft = new Set(this.rotationDraft() ?? []);
    return this.alliances().filter((a) => !inDraft.has(a.id));
  });

  editRotation(): void {
    this.rotationDraft.set([...this.rotationOrder()]);
  }

  moveInRotation(index: number, delta: number): void {
    const order = [...(this.rotationDraft() ?? [])];
    const to = index + delta;
    if (to < 0 || to >= order.length) return;
    [order[index], order[to]] = [order[to], order[index]];
    this.rotationDraft.set(order);
  }

  removeFromRotation(index: number): void {
    this.rotationDraft.set((this.rotationDraft() ?? []).filter((_, i) => i !== index));
  }

  addToRotation(): void {
    if (!this.addAllianceId) return;
    this.rotationDraft.set([...(this.rotationDraft() ?? []), this.addAllianceId]);
    this.addAllianceId = '';
  }

  async saveRotation(): Promise<void> {
    const order = this.rotationDraft();
    const uid = this.auth.account()?.uid;
    if (!order || !uid || !this.canEdit()) return;
    try {
      await this.svs.saveRotation(this.stateId, order, uid);
      this.rotationDraft.set(null);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  // --- bulk import of the old history sheet ---
  readonly showImport = signal(false);
  readonly importText = signal('');
  /** Parsed rows not already on the board (same battle date), or the parse error. */
  readonly importPreview = computed((): { rows: ImportedMatchup[]; skipped: number } | { error: string } | null => {
    const text = this.importText().trim();
    if (!text) return null;
    try {
      const existing = new Set(this.rawMatchups().map((m) => m.battleAt));
      const all = parseSvsHistory(text);
      const rows = all.filter((r) => !existing.has(r.battleAt));
      return { rows, skipped: all.length - rows.length };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  importRows(): ImportedMatchup[] {
    const p = this.importPreview();
    return p && 'rows' in p ? p.rows : [];
  }
  importError(): string {
    const p = this.importPreview();
    return p && 'error' in p ? p.error : '';
  }
  importSkipped(): number {
    const p = this.importPreview();
    return p && 'skipped' in p ? p.skipped : 0;
  }

  async runImport(): Promise<void> {
    const uid = this.auth.account()?.uid;
    const rows = this.importRows();
    if (!uid || !this.canEdit() || rows.length === 0) return;
    try {
      await Promise.all(rows.map((r) => this.svs.saveMatchup(this.stateId, undefined, r, uid)));
      this.snackBar.open(`Imported ${rows.length} matchups`, '', { duration: 3000 });
      this.importText.set('');
      this.showImport.set(false);
    } catch (err) {
      this.snackBar.open((err as Error).message, '', { duration: 3000 });
    }
  }

  goBack(): void {
    this.router.navigate(['/dashboard']);
  }

  logout(): void {
    this.auth.logout();
    this.router.navigate(['/login']);
  }
}
