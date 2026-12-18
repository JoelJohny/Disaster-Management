import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { AuthStore } from '../../../core/services/auth.store';
import { StatePanel } from '../../../shared/state-panel';
import { STATUS_CLASS, label, money, when } from '../../../shared/ui';
import type { CampNeed, Donation, DonationSummary } from '../../donations/donation.types';

interface DonorDash {
  totals: { donations: number; pledged: number; received: number; moneyGiven: number; campsReached: number };
  recent: Donation[];
  needs: CampNeed[];
  overall: DonationSummary;
}

/**
 * A donor's home: what the camps are short of right now, what they have given
 * and where it went, and the public account of everything given so far.
 * The needs list is what turns "donate" into "donate what is missing".
 */
@Component({
  selector: 'app-donor-dashboard',
  imports: [RouterLink, StatePanel],
  templateUrl: './donor-dashboard.html',
})
export class DonorDashboard {
  private api = inject(Api);
  readonly auth = inject(AuthStore);

  readonly data = signal<DonorDash | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;
  readonly money = money;
  readonly when = when;

  constructor() { this.load(); }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.data.set(await firstValueFrom(this.api.get<DonorDash>('/dashboard/donor')));
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load your dashboard.');
    } finally {
      this.loading.set(false);
    }
  }

  /** What is still missing once open pledges are counted. */
  stillNeeded(n: CampNeed): number {
    return Math.max(0, n.shortfall - n.pledged);
  }
}
