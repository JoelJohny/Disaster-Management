import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ToastService } from '../../../core/services/toast';
import { StatePanel } from '../../../shared/state-panel';
import { ConfirmDialog } from '../../../shared/confirm-dialog';
import { STATUS_CLASS, label, money, when } from '../../../shared/ui';
import type {
  CampOption, CatalogueItem, Donation, DonationSummary,
} from '../../donations/donation.types';

const FILTERS = ['ALL', 'PLEDGED', 'RECEIVED', 'CANCELLED'] as const;
type Filter = (typeof FILTERS)[number];

/**
 * Every donation, and the two things an administrator does with them:
 * confirm a pledge has arrived (naming the camp, which puts supplies straight
 * into that camp's stock), and record a walk-in donation handed over in person.
 */
@Component({
  selector: 'app-admin-donations',
  imports: [FormsModule, RouterLink, StatePanel, ConfirmDialog],
  templateUrl: './donations.html',
})
export class AdminDonations {
  private api = inject(Api);
  private toast = inject(ToastService);

  readonly filters = FILTERS;
  readonly active = signal<Filter>('PLEDGED');
  readonly type = signal('');
  readonly items = signal<Donation[]>([]);
  readonly counts = signal<Record<string, number>>({});
  readonly total = signal(0);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly summary = signal<DonationSummary | null>(null);

  readonly camps = signal<CampOption[]>([]);
  readonly catalogue = signal<CatalogueItem[]>([]);

  // receive dialog
  readonly receiving = signal<Donation | null>(null);
  receiveCampId: number | null = null;
  receiveNote = '';

  // walk-in dialog
  readonly walkInOpen = signal(false);
  walkIn = { donorName: '', type: 'MATERIAL' as 'MONEY' | 'MATERIAL', amount: null as number | null,
             itemId: null as number | null, quantity: null as number | null, campId: null as number | null, note: '' };

  readonly busy = signal(false);
  readonly dialogError = signal<string | null>(null);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;
  readonly money = money;
  readonly when = when;

  constructor() {
    this.load();
    firstValueFrom(this.api.get<{ items: CampOption[] }>('/camps'))
      .then(r => this.camps.set(r.items.filter(c => c.status !== 'CLOSED'))).catch(() => {});
    firstValueFrom(this.api.get<{ items: CatalogueItem[] }>('/items'))
      .then(r => this.catalogue.set(r.items)).catch(() => {});
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const f = this.active();
      const [list, summary] = await Promise.all([
        firstValueFrom(this.api.get<any>('/donations', {
          scope: 'all', status: f === 'ALL' ? undefined : f, type: this.type() || undefined, pageSize: 100,
        })),
        firstValueFrom(this.api.get<DonationSummary>('/donations/summary')),
      ]);
      this.items.set(list.items);
      this.counts.set(list.counts);
      this.total.set(list.total);
      this.summary.set(summary);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load donations.');
    } finally {
      this.loading.set(false);
    }
  }

  setFilter(f: Filter): void { this.active.set(f); this.load(); }
  setType(t: string): void { this.type.set(t); this.load(); }

  countFor(f: Filter): number {
    const c = this.counts();
    return f === 'ALL' ? (c['PLEDGED'] ?? 0) + (c['RECEIVED'] ?? 0) + (c['CANCELLED'] ?? 0) : (c[f] ?? 0);
  }

  // ------------------------------------------------------------- receive --
  openReceive(d: Donation): void {
    this.receiving.set(d);
    // The camp the donor chose, if they chose one and it is still open.
    this.receiveCampId = this.camps().some(c => c.id === d.campId) ? d.campId : this.camps()[0]?.id ?? null;
    this.receiveNote = '';
    this.dialogError.set(null);
  }

  async confirmReceive(): Promise<void> {
    const d = this.receiving();
    if (!d || !this.receiveCampId) { this.dialogError.set('Choose the camp it arrived at.'); return; }
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      await firstValueFrom(this.api.post(`/donations/${d.id}/receive`,
        { campId: this.receiveCampId, note: this.receiveNote || undefined }));
      const camp = this.camps().find(c => c.id === this.receiveCampId)?.name;
      this.toast.success('Donation received', `${d.reference} recorded at ${camp}` +
        (d.type === 'MATERIAL' ? ' and added to its stock.' : '.'));
      this.receiving.set(null);
      this.load();
    } catch (e) {
      const err = e as ApiError;
      this.dialogError.set(err.fieldErrors ? Object.values(err.fieldErrors)[0] : err.message);
    } finally {
      this.busy.set(false);
    }
  }

  /** The pledge awaiting confirmation: cancelling cannot be undone, so it is asked first. */
  readonly cancelling = signal<Donation | null>(null);

  async cancel(): Promise<void> {
    const d = this.cancelling();
    if (!d) return;
    try {
      await firstValueFrom(this.api.post(`/donations/${d.id}/cancel`));
      this.toast.success('Pledge cancelled', d.reference);
      this.load();
    } catch (e) {
      this.toast.error('Could not cancel', (e as ApiError).message);
    } finally {
      this.cancelling.set(null);
    }
  }

  // ------------------------------------------------------------- walk-in --
  openWalkIn(): void {
    this.walkIn = { donorName: '', type: 'MATERIAL', amount: null, itemId: this.catalogue()[0]?.id ?? null,
                    quantity: null, campId: this.camps()[0]?.id ?? null, note: '' };
    this.dialogError.set(null);
    this.walkInOpen.set(true);
  }

  unitFor(itemId: number | null): string {
    return this.catalogue().find(i => i.id === itemId)?.unit ?? '';
  }

  async submitWalkIn(): Promise<void> {
    const w = this.walkIn;
    const payload: Record<string, unknown> = {
      donorName: w.donorName, type: w.type, campId: w.campId, note: w.note || undefined,
    };
    if (w.type === 'MONEY') payload['amount'] = w.amount;
    else { payload['itemId'] = w.itemId; payload['quantity'] = w.quantity; }
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      const r = await firstValueFrom(this.api.post<{ donation: Donation }>('/donations/walk-in', payload));
      this.toast.success('Walk-in donation recorded', `${r.donation.reference} · ${r.donation.description}`);
      this.walkInOpen.set(false);
      this.load();
    } catch (e) {
      const err = e as ApiError;
      this.dialogError.set(err.fieldErrors ? Object.values(err.fieldErrors)[0] : err.message);
    } finally {
      this.busy.set(false);
    }
  }
}
