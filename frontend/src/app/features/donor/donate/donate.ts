import { Component, Input, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ToastService } from '../../../core/services/toast';
import { money } from '../../../shared/ui';
import type { CampNeed, CampOption, CatalogueItem } from '../../donations/donation.types';

/**
 * Pledge money or supplies. Arriving from a "Give 6 vials" link on the
 * dashboard pre-fills the item, the camp and the quantity still missing.
 *
 * A pledge takes no payment: it records what is coming, and an administrator
 * confirms it when it arrives at the camp.
 */
@Component({
  selector: 'app-donate',
  imports: [FormsModule],
  templateUrl: './donate.html',
})
export class Donate {
  private api = inject(Api);
  private toast = inject(ToastService);
  private router = inject(Router);

  readonly catalogue = signal<CatalogueItem[]>([]);
  readonly camps = signal<CampOption[]>([]);
  readonly needs = signal<CampNeed[]>([]);
  readonly busy = signal(false);
  readonly errors = signal<Record<string, string>>({});
  readonly banner = signal<string | null>(null);

  readonly type = signal<'MATERIAL' | 'MONEY'>('MATERIAL');
  amount: number | null = null;
  itemId: number | null = null;
  quantity: number | null = null;
  campId: number | null = null;
  note = '';

  readonly money = money;
  readonly presets = [500, 1000, 2500, 5000];

  // Pre-fill from the dashboard's "Give" links: the router binds the query
  // parameters ?itemId=&campId=&quantity= to these inputs by name.
  @Input('itemId') set itemIdParam(v: string | undefined) { if (v) this.itemId = Number(v); }
  @Input('campId') set campIdParam(v: string | undefined) { if (v) this.campId = Number(v); }
  @Input('quantity') set quantityParam(v: string | undefined) { if (v) this.quantity = Number(v); }

  constructor() {
    Promise.all([
      firstValueFrom(this.api.get<{ items: CatalogueItem[] }>('/items')),
      firstValueFrom(this.api.get<{ items: CampOption[] }>('/camps')),
      firstValueFrom(this.api.get<{ items: CampNeed[] }>('/camps/needs')),
    ]).then(([items, camps, needs]) => {
      this.catalogue.set(items.items);
      this.camps.set(camps.items.filter(c => c.status !== 'CLOSED'));
      this.needs.set(needs.items);
      if (this.itemId == null) this.itemId = items.items[0]?.id ?? null;
    }).catch(() => this.banner.set('Could not load the item list. Please refresh.'));
  }

  unit(): string {
    return this.catalogue().find(i => i.id === this.itemId)?.unit ?? '';
  }

  /** Where the chosen item is short, shown beside the form as a nudge. */
  shortfallsFor(itemId: number | null): CampNeed[] {
    return this.needs().filter(n => n.itemId === itemId);
  }

  async submit(): Promise<void> {
    this.errors.set({});
    this.banner.set(null);
    const payload: Record<string, unknown> = {
      type: this.type(), campId: this.campId ?? null, note: this.note || undefined,
    };
    if (this.type() === 'MONEY') payload['amount'] = this.amount;
    else { payload['itemId'] = this.itemId; payload['quantity'] = this.quantity; }

    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.post<{ id: number; reference: string }>('/donations', payload));
      this.toast.success('Thank you', `${r.reference} is pledged. You will be told when it reaches a camp.`);
      this.router.navigate(['/donor/donations', r.id]);
    } catch (e) {
      const err = e as ApiError;
      if (err.fieldErrors) {
        this.errors.set(err.fieldErrors);
        this.banner.set(Object.values(err.fieldErrors)[0]);
      } else {
        this.banner.set(err.message ?? 'Could not record your pledge.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
