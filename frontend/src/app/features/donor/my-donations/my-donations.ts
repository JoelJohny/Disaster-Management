import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { StatePanel } from '../../../shared/state-panel';
import { STATUS_CLASS, label, when } from '../../../shared/ui';
import type { Donation } from '../../donations/donation.types';

const FILTERS = ['ALL', 'PLEDGED', 'RECEIVED', 'CANCELLED'] as const;
type Filter = (typeof FILTERS)[number];

/** Everything this donor has pledged, and where each has got to. */
@Component({
  selector: 'app-my-donations',
  imports: [RouterLink, StatePanel],
  template: `
    <div class="mb-5 flex flex-wrap items-start gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-xl font-semibold text-gray-900">My donations</h1>
        <p class="mt-0.5 text-sm text-gray-600">Open any one to see where it went.</p>
      </div>
      <a routerLink="/donor/donate" class="rounded-lg bg-blue-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-900">✚ Make a donation</a>
    </div>

    <div class="mb-4 flex flex-wrap gap-2">
      @for (f of filters; track f) {
        <button type="button" (click)="setFilter(f)"
                class="flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold"
                [class]="active() === f ? 'border-blue-800 bg-blue-800 text-white' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'">
          {{ label(f) }}
          <span class="rounded-full px-1.5 text-[11px] tabular-nums" [class]="active() === f ? 'bg-white/20' : 'bg-gray-100'">{{ countFor(f) }}</span>
        </button>
      }
    </div>

    @if (loading() || error()) {
      <app-state-panel [loading]="loading()" [error]="error()" [onRetry]="load.bind(this)" loadingText="Loading…" />
    } @else if (items().length === 0) {
      <div class="rounded-xl border border-gray-200 bg-white">
        <app-state-panel [empty]="true" emptyIcon="♡" emptyTitle="Nothing here yet"
                         emptyText="Pledges you make appear here, with where each one went." />
      </div>
    } @else {
      <div class="grid gap-3">
        @for (d of items(); track d.id) {
          <a [routerLink]="['/donor/donations', d.id]"
             class="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm hover:border-blue-300">
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold text-gray-900">{{ d.description }}</p>
              <p class="text-xs text-gray-500">
                <span class="font-mono">{{ d.reference }}</span> · pledged {{ when(d.pledgedAt) }}
                @if (d.status === 'RECEIVED') { · received at <strong class="text-gray-700">{{ d.campName }}</strong> {{ when(d.receivedAt) }} }
                @else if (d.campName) { · for {{ d.campName }} }
              </p>
            </div>
            <span class="rounded-full px-2.5 py-1 text-[11px] font-bold" [class]="STATUS_CLASS[d.status]">{{ label(d.status) }}</span>
            <span class="text-gray-300">→</span>
          </a>
        }
      </div>
    }
  `,
})
export class MyDonations {
  private api = inject(Api);

  readonly filters = FILTERS;
  readonly active = signal<Filter>('ALL');
  readonly items = signal<Donation[]>([]);
  readonly counts = signal<Record<string, number>>({});
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;
  readonly when = when;

  constructor() { this.load(); }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const f = this.active();
      const r = await firstValueFrom(this.api.get<any>('/donations',
        { scope: 'mine', status: f === 'ALL' ? undefined : f, pageSize: 100 }));
      this.items.set(r.items);
      this.counts.set(r.counts);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load your donations.');
    } finally {
      this.loading.set(false);
    }
  }

  setFilter(f: Filter): void { this.active.set(f); this.load(); }

  countFor(f: Filter): number {
    const c = this.counts();
    return f === 'ALL' ? (c['PLEDGED'] ?? 0) + (c['RECEIVED'] ?? 0) + (c['CANCELLED'] ?? 0) : (c[f] ?? 0);
  }
}
