import { Component, Input, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ToastService } from '../../../core/services/toast';
import { StatePanel } from '../../../shared/state-panel';
import { ITEM_CATEGORIES, MOVEMENT_LABEL, STATUS_CLASS, dateTime, label, when } from '../../../shared/ui';
import type { Camp } from '../camps/camps';

interface StockLine {
  itemId: number; name: string; unit: string; category: string;
  quantity: number; minQuantity: number; low: boolean; pledged: number; updatedAt: string;
}
interface Movement {
  id: number; kind: string; change: number; balanceAfter: number; note: string | null;
  itemName: string; unit: string; actorName: string;
  otherCampName: string | null; donationReference: string | null; occurredAt: string;
}
interface CampData { camp: Camp; stock: StockLine[]; movements: Movement[]; }
interface Item { id: number; name: string; unit: string; category: string; }

type Action = 'RECEIVE' | 'DISTRIBUTE' | 'COUNT' | 'TRANSFER' | 'MINIMUM';

/**
 * One camp's stock and the ledger behind it.
 *
 * Every change goes through the one dialog below and the one server path, so
 * the numbers in the table and the lines in the ledger cannot disagree. A
 * distribution larger than the stock is refused by the server — and by the
 * database under it — and the refusal is shown here as the server words it.
 */
@Component({
  selector: 'app-camp-detail',
  imports: [FormsModule, RouterLink, StatePanel],
  templateUrl: './camp-detail.html',
})
export class CampDetail {
  private api = inject(Api);
  private toast = inject(ToastService);

  readonly data = signal<CampData | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly items = signal<Item[]>([]);
  readonly otherCamps = signal<Camp[]>([]);

  // the stock action dialog
  readonly action = signal<Action | null>(null);
  readonly line = signal<StockLine | null>(null);
  quantity: number | null = null;
  note = '';
  toCampId: number | null = null;
  readonly busy = signal(false);
  readonly dialogError = signal<string | null>(null);

  // the add-item dialog
  readonly adding = signal(false);
  newLine = { itemId: null as number | null, minQuantity: 0 };
  readonly creatingItem = signal(false);
  newItem = { name: '', unit: '', category: 'FOOD' };

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly MOVEMENT_LABEL = MOVEMENT_LABEL;
  readonly ITEM_CATEGORIES = ITEM_CATEGORIES;
  readonly label = label;
  readonly when = when;
  readonly dateTime = dateTime;

  private campId = 0;

  /** Items in the catalogue this camp does not keep yet. */
  readonly addable = computed(() => {
    const kept = new Set((this.data()?.stock ?? []).map(l => l.itemId));
    return this.items().filter(i => !kept.has(i.id));
  });

  readonly shortCount = computed(() => (this.data()?.stock ?? []).filter(l => l.low).length);

  @Input() set id(value: string) {
    this.campId = Number(value);
    this.load();
  }

  constructor() {
    firstValueFrom(this.api.get<{ items: Item[] }>('/items')).then(r => this.items.set(r.items)).catch(() => {});
    firstValueFrom(this.api.get<{ items: Camp[] }>('/camps')).then(r => this.otherCamps.set(r.items)).catch(() => {});
  }

  async load(): Promise<void> {
    this.loading.set(this.data() === null);
    this.error.set(null);
    try {
      this.data.set(await firstValueFrom(this.api.get<CampData>(`/camps/${this.campId}`)));
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load this camp.');
    } finally {
      this.loading.set(false);
    }
  }

  /** Camps stock can go to: any other camp that is not closed. */
  readonly transferTargets = computed(() =>
    this.otherCamps().filter(c => c.id !== this.campId && c.status !== 'CLOSED'));

  fillPct(l: StockLine): number {
    if (!l.minQuantity) return 100;
    return Math.min(100, Math.round((100 * l.quantity) / (l.minQuantity * 2)));
  }

  // ------------------------------------------------------ stock actions --
  open(action: Action, l: StockLine): void {
    this.action.set(action);
    this.line.set(l);
    this.quantity = action === 'COUNT' ? l.quantity : action === 'MINIMUM' ? l.minQuantity : null;
    this.note = '';
    this.toCampId = this.transferTargets()[0]?.id ?? null;
    this.dialogError.set(null);
  }

  close(): void { this.action.set(null); this.line.set(null); }

  readonly dialogTitle = computed(() => {
    const l = this.line();
    switch (this.action()) {
      case 'RECEIVE':    return `Receive ${l?.name}`;
      case 'DISTRIBUTE': return `Hand out ${l?.name}`;
      case 'COUNT':      return `Record a count of ${l?.name}`;
      case 'TRANSFER':   return `Send ${l?.name} to another camp`;
      case 'MINIMUM':    return `Minimum level for ${l?.name}`;
      default:           return '';
    }
  });

  async submitAction(): Promise<void> {
    const a = this.action(), l = this.line();
    if (!a || !l) return;
    const q = Number(this.quantity);
    if (!Number.isInteger(q) || q < (a === 'COUNT' || a === 'MINIMUM' ? 0 : 1)) {
      this.dialogError.set(a === 'COUNT' || a === 'MINIMUM' ? 'Enter a whole number, 0 or more.' : 'Enter a whole number of at least 1.');
      return;
    }
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      let r: CampData & { changed?: boolean };
      if (a === 'TRANSFER') {
        if (!this.toCampId) { this.dialogError.set('Choose the camp to send it to.'); return; }
        r = await firstValueFrom(this.api.post<CampData>(`/camps/${this.campId}/transfer`,
          { itemId: l.itemId, toCampId: this.toCampId, quantity: q, note: this.note || undefined }));
      } else if (a === 'MINIMUM') {
        r = await firstValueFrom(this.api.patch<CampData>(`/camps/${this.campId}/stock-lines/${l.itemId}`,
          { minQuantity: q }));
      } else {
        r = await firstValueFrom(this.api.post<CampData & { changed: boolean }>(`/camps/${this.campId}/stock`,
          { itemId: l.itemId, action: a, quantity: q, note: this.note || undefined }));
      }
      this.data.set({ camp: r.camp, stock: r.stock, movements: r.movements });
      const after = r.stock.find(s => s.itemId === l.itemId);
      this.toast.success(
        a === 'COUNT' && r.changed === false ? 'Count agrees with the books' : 'Stock updated',
        after ? `${after.name}: ${after.quantity} ${after.unit}` : l.name);
      this.close();
      if (a === 'TRANSFER') {
        firstValueFrom(this.api.get<{ items: Camp[] }>('/camps')).then(x => this.otherCamps.set(x.items)).catch(() => {});
      }
    } catch (e) {
      const err = e as ApiError;
      this.dialogError.set(err.fieldErrors ? Object.values(err.fieldErrors)[0] : err.message);
    } finally {
      this.busy.set(false);
    }
  }

  // ------------------------------------------------------------ add item --
  openAdd(): void {
    this.newLine = { itemId: this.addable()[0]?.id ?? null, minQuantity: 0 };
    this.newItem = { name: '', unit: '', category: 'FOOD' };
    this.creatingItem.set(this.addable().length === 0);
    this.dialogError.set(null);
    this.adding.set(true);
  }

  async submitAdd(): Promise<void> {
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      let itemId = this.newLine.itemId;
      if (this.creatingItem()) {
        const created = await firstValueFrom(this.api.post<Item>('/items', this.newItem));
        this.items.update(list => [...list, created]);
        itemId = created.id;
        // It exists now: should the stock line below be refused, a retry must
        // pick it from the catalogue, not try to create it a second time.
        this.newLine.itemId = created.id;
        this.creatingItem.set(false);
      }
      if (!itemId) { this.dialogError.set('Choose an item.'); return; }
      const r = await firstValueFrom(this.api.post<CampData>(`/camps/${this.campId}/stock-lines`,
        { itemId, minQuantity: Number(this.newLine.minQuantity) || 0 }));
      this.data.set(r);
      this.toast.success('Item added', 'Record what arrives with Receive.');
      this.adding.set(false);
    } catch (e) {
      const err = e as ApiError;
      this.dialogError.set(err.fieldErrors ? Object.values(err.fieldErrors)[0] : err.message);
    } finally {
      this.busy.set(false);
    }
  }
}
