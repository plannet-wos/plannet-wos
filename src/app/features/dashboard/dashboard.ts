import { Component, inject, computed, signal } from '@angular/core';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatMenuModule } from '@angular/material/menu';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { AuthService } from '../../core/services/auth.service';
import { StatesService } from '../../core/services/states.service';
import { RANK, ROLE_LABEL } from '../../core/constants/roles';
import { environment } from '../../../environments/environment';
import { DisplayNamePipe } from '../../shared/display-name.pipe';
import { PendingApproversComponent } from '../../shared/pending-approvers/pending-approvers';

interface AppTile {
  name: string;
  description: string;
  /** Material icon name — ignored when `logo` is set. */
  icon: string;
  url: string;
  color: string;
  /** Optional app-specific logo image, shown instead of `icon` when present. */
  logo?: string;
  /** True for apps that live behind state selection — their URL gets `/{stateId}` appended. */
  stateScoped: boolean;
}

const APPS: AppTile[] = [
  {
    name: 'Foundry Planner',
    description: 'Organize alliance Foundry Battle strategies, sign-ups, and battle plans',
    icon: 'construction',
    url: environment.sisterApps.foundryPlanner,
    color: '#ef6c00',
    stateScoped: true,
  },
  {
    name: 'SvS Preparation',
    description: 'Sign up your availability and speedups ahead of the Survivor vs Survivor battle',
    icon: 'military_tech',
    logo: 'svs-prep-logo.png',
    url: environment.sisterApps.svsPrep,
    color: '#8e0000',
    stateScoped: true,
  },
  {
    name: 'Alliance Wiki',
    description: 'Shared knowledge base for alliance guides, tips, and resources',
    icon: 'menu_book',
    url: environment.sisterApps.allianceWiki,
    color: '#2e7d32',
    stateScoped: true,
  },
  {
    name: 'Battle Calculator',
    description: 'Scan gear, heroes, and stats to simulate battle outcomes',
    icon: 'calculate',
    url: 'https://wos-battle-calculator.web.app',
    color: '#1565c0',
    stateScoped: false,
  },
  {
    name: 'Furnace Calculator',
    description: 'Plan your FC5 → FC8 upgrade path with optimal refinement strategies',
    icon: 'local_fire_department',
    url: 'https://furnace-calculator.web.app',
    color: '#e65100',
    stateScoped: false,
  },
  {
    name: 'Bear Trap Calculator',
    description: 'Find your optimal Bear Trap hero lineup and troop ratio',
    icon: 'pets',
    url: 'https://bear-trap.web.app',
    color: '#6d4c41',
    stateScoped: false,
  },
];

@Component({
  selector: 'app-dashboard',
  imports: [
    FormsModule,
    DisplayNamePipe,
    PendingApproversComponent,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatToolbarModule,
    MatMenuModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class DashboardComponent {
  private auth = inject(AuthService);
  private statesService = inject(StatesService);
  private router = inject(Router);

  readonly isLoggedIn = this.auth.isAuthenticated;
  readonly account = this.auth.account;
  // Nudges an admin toward Profile to set a nickname (see displayName()'s doc comment for why
  // that matters) — a small dot on the menu trigger, not a blocking modal, since a blank
  // nickname is a cosmetic "Unnamed" fallback, never broken functionality. Clears itself as
  // soon as account() reflects a saved nickname, same live listener the menu header uses.
  /** A signed-in candidate still awaiting approval — shows them who can approve them (see PendingApproversComponent). */
  readonly roleLabel = ROLE_LABEL;
  readonly pendingAccount = computed(() => (this.account()?.status === 'pending' ? this.account() : null));
  readonly needsNickname = computed(() => !!this.account() && !this.account()?.nickname?.trim());
  readonly isSuperAdmin = computed(() => this.auth.rank() === RANK.SUPERADMIN);
  readonly isStateAdminOrR5 = computed(() => {
    const rank = this.auth.rank();
    return rank !== null && rank <= RANK.R5 && this.auth.isActive();
  });
  // R4, R5 and state_admin — everyone the NAP voting council is for (see ':stateId/nap's
  // stateScopedGuard(RANK.R4)). Superadmin can also reach it (the guard bypasses for them
  // too) but doesn't get its own button here, same as it has no dedicated tile elsewhere.
  readonly canUseNap = computed(() => {
    const rank = this.auth.rank();
    return rank !== null && rank <= RANK.R4 && this.auth.isActive();
  });
  // Fortress's board is actually public (its route carries no guard — anyone can view it, see
  // app.routes.ts), but the dashboard button itself is still only worth showing once someone's
  // signed in and tied to a state, same "R4 and up" floor as canUseNap above — RANK.R4 is
  // already the lowest rank there is, so this just means "any active account".
  readonly canUseFortress = computed(() => {
    const rank = this.auth.rank();
    return rank !== null && rank <= RANK.R4 && this.auth.isActive();
  });
  // state_admin/R5/R4 are tied to their own account.stateId. Superadmin isn't tied to any
  // state (their account has no stateId at all — that's why the button silently did
  // nothing for a superadmin before this fix) but can administer any state per the
  // stateScopedGuard bypass, so fall back to whichever state is currently picked here.
  readonly myAdminStateId = computed(() => this.account()?.stateId ?? this.selectedStateId());

  readonly apps = APPS;
  readonly globalApps = APPS.filter((a) => !a.stateScoped);
  readonly stateApps = APPS.filter((a) => a.stateScoped);

  readonly states = toSignal(this.statesService.list$(), { initialValue: [] });
  readonly selectedStateId = this.statesService.selectedStateId;
  readonly manualStateEntry = signal('');

  selectState(stateId: string): void {
    this.statesService.selectState(stateId);
  }

  confirmManualState(): void {
    const id = this.manualStateEntry().trim();
    if (id) this.selectState(id);
    this.manualStateEntry.set('');
  }

  changeState(): void {
    this.statesService.clearSelection();
  }

  openApp(app: AppTile): void {
    if (app.stateScoped) {
      const stateId = this.selectedStateId();
      if (!stateId) return; // picker is shown instead — see dashboard.html
      window.open(`${app.url}/${stateId}`, '_self');
    } else {
      window.open(app.url, '_self');
    }
  }

  goToStateAdmin(): void {
    const stateId = this.myAdminStateId();
    if (stateId) this.router.navigate([stateId, 'admin']);
  }

  goToNap(): void {
    const stateId = this.myAdminStateId();
    if (stateId) this.router.navigate([stateId, 'nap']);
  }

  goToFortress(): void {
    const stateId = this.myAdminStateId();
    if (stateId) this.router.navigate([stateId, 'fortress']);
  }

  goToSvs(): void {
    const stateId = this.myAdminStateId();
    if (stateId) this.router.navigate([stateId, 'svs']);
  }

  goToLogin(): void {
    this.router.navigate(['/login']);
  }

  goToSuperadmin(): void {
    this.router.navigate(['/superadmin']);
  }

  goToProfile(): void {
    this.router.navigate(['/profile']);
  }

  logout(): void {
    this.auth.logout();
  }
}
