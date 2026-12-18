import { Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ReferenceStore, type Disaster } from '../../../core/services/reference.store';
import { ToastService } from '../../../core/services/toast';
import { LocationService, accuracyText } from '../../../core/services/geolocation';
import { LocationPicker, type PickedLocation } from '../../../shared/location-picker';
import { StatePanel } from '../../../shared/state-panel';
import { STATUS_CLASS, label } from '../../../shared/ui';

export interface Camp {
  id: number; name: string; address: string; district: string;
  latitude: number; longitude: number; capacity: number; currentOccupancy: number;
  status: 'OPEN' | 'FULL' | 'CLOSED'; contactPhone: string | null;
  disasterId: number | null; disasterTitle: string | null;
  stockLines?: number; lowStock?: number;
}

/**
 * Relief camps: where they are, how full they are, and what they are short of.
 *
 * Occupancy is the figure that changes through the day, so each card edits it
 * in place. OPEN and FULL are not chosen here — the server derives them from
 * occupancy and capacity — only whether the camp is closed.
 */
@Component({
  selector: 'app-camps',
  imports: [ReactiveFormsModule, RouterLink, StatePanel, LocationPicker],
  templateUrl: './camps.html',
})
export class Camps {
  private api = inject(Api);
  private fb = inject(NonNullableFormBuilder);
  private toast = inject(ToastService);
  private geo = inject(LocationService);
  readonly ref = inject(ReferenceStore);

  readonly camps = signal<Camp[]>([]);
  readonly disasters = signal<Disaster[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly dialogOpen = signal(false);
  readonly editing = signal<Camp | null>(null);
  readonly busy = signal(false);
  readonly banner = signal<string | null>(null);

  /** The camp's point on the map, mirrored into the form's latitude/longitude. */
  readonly campPin = signal<PickedLocation | null>(null);
  readonly campPlaceLabel = signal<string | null>(null);
  readonly campDistrict = signal('');
  readonly campCentre = computed(() => this.ref.centreOf(this.campDistrict()));
  readonly accuracyText = accuracyText;

  /** Occupancy being typed on a card, by camp id. */
  readonly occupancyDraft = signal<Record<number, number>>({});
  readonly savingOccupancy = signal<number | null>(null);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;

  readonly totals = computed(() => {
    const open = this.camps().filter(c => c.status !== 'CLOSED');
    return {
      open: open.length,
      free: open.filter(c => c.status === 'OPEN').reduce((a, c) => a + (c.capacity - c.currentOccupancy), 0),
      short: this.camps().reduce((a, c) => a + (c.lowStock ?? 0), 0),
    };
  });

  readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(3)]],
    address: ['', [Validators.required, Validators.minLength(3)]],
    district: ['', Validators.required],
    latitude: [''],
    longitude: [''],
    capacity: [100, [Validators.required, Validators.min(1)]],
    currentOccupancy: [0, [Validators.required, Validators.min(0)]],
    closed: [false],
    contactPhone: [''],
    disasterId: [''],
  });

  constructor() {
    this.ref.load();
    this.load();
    this.form.controls.district.valueChanges.subscribe(d => this.campDistrict.set(d));
    firstValueFrom(this.api.get<{ items: Disaster[] }>('/disasters'))
      .then(r => this.disasters.set(r.items.filter(d => d.state !== 'PAST')))
      .catch(() => { /* the event list stays empty; a camp can be saved without one */ });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const r = await firstValueFrom(this.api.get<{ items: Camp[] }>('/camps'));
      this.camps.set(r.items);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load the camps.');
    } finally {
      this.loading.set(false);
    }
  }

  fullness(c: Camp): number {
    return c.capacity ? Math.round((100 * c.currentOccupancy) / c.capacity) : 0;
  }

  // ---------------------------------------------------------- occupancy --
  draftFor(c: Camp): number {
    return this.occupancyDraft()[c.id] ?? c.currentOccupancy;
  }

  setDraft(c: Camp, value: string): void {
    const n = Math.max(0, Math.round(Number(value)));
    if (Number.isFinite(n)) this.occupancyDraft.update(d => ({ ...d, [c.id]: n }));
  }

  step(c: Camp, by: number): void {
    this.occupancyDraft.update(d => ({ ...d, [c.id]: Math.min(c.capacity, Math.max(0, this.draftFor(c) + by)) }));
  }

  dirty(c: Camp): boolean {
    return this.draftFor(c) !== c.currentOccupancy;
  }

  async saveOccupancy(c: Camp): Promise<void> {
    this.savingOccupancy.set(c.id);
    try {
      const updated = await firstValueFrom(this.api.post<Camp>(`/camps/${c.id}/occupancy`,
        { currentOccupancy: this.draftFor(c) }));
      this.camps.update(list => list.map(x => (x.id === c.id ? { ...x, ...updated } : x)));
      this.occupancyDraft.update(d => { const n = { ...d }; delete n[c.id]; return n; });
      this.toast.success('Occupancy updated', `${updated.name}: ${updated.currentOccupancy} of ${updated.capacity}`);
    } catch (e) {
      const err = e as ApiError;
      this.toast.error('Could not update', err.fieldErrors?.['currentOccupancy'] ?? err.message);
    } finally {
      this.savingOccupancy.set(null);
    }
  }

  // ------------------------------------------------------------- dialog --
  openCreate(): void {
    this.editing.set(null);
    this.banner.set(null);
    this.form.reset({
      name: '', address: '', district: '', latitude: '', longitude: '', capacity: 100,
      currentOccupancy: 0, closed: false, contactPhone: '',
      disasterId: this.ref.activeDisaster() ? String(this.ref.activeDisaster()!.id) : '',
    });
    this.campPin.set(null);
    this.campPlaceLabel.set(null);
    this.campDistrict.set('');
    this.dialogOpen.set(true);
  }

  openEdit(c: Camp): void {
    this.editing.set(c);
    this.banner.set(null);
    this.form.reset({
      name: c.name, address: c.address, district: c.district,
      latitude: String(c.latitude), longitude: String(c.longitude),
      capacity: c.capacity, currentOccupancy: c.currentOccupancy, closed: c.status === 'CLOSED',
      contactPhone: c.contactPhone ?? '', disasterId: c.disasterId ? String(c.disasterId) : '',
    });
    this.campPin.set({ latitude: c.latitude, longitude: c.longitude, source: 'PIN', accuracyM: null });
    this.campPlaceLabel.set(null);
    this.campDistrict.set(c.district);
    this.dialogOpen.set(true);
  }

  /**
   * A point from the picker. The district follows the pin — a camp pinned in
   * Kalady belongs to Ernakulam whatever was selected before — and the
   * address is offered when the field is still empty.
   */
  async onCampPicked(p: PickedLocation): Promise<void> {
    this.campPin.set(p);
    this.campPlaceLabel.set(p.label ?? null);
    this.form.patchValue({ latitude: p.latitude.toFixed(7), longitude: p.longitude.toFixed(7) });
    const place = await this.geo.reverse(p.latitude, p.longitude).catch(() => null);
    if (!place) return;
    if (!place.inServiceArea) {
      this.banner.set('That point is outside Kerala. Place the camp inside the service area.');
      this.clearCampPin();
      return;
    }
    this.banner.set(null);
    this.campPlaceLabel.set(p.label ?? place.label);
    if (this.form.controls.district.value !== place.district) this.form.patchValue({ district: place.district });
    if (!this.form.controls.address.value.trim() && (p.label ?? place.label)) {
      this.form.patchValue({ address: (p.label ?? place.label)!.slice(0, 255) });
    }
  }

  clearCampPin(): void {
    this.campPin.set(null);
    this.campPlaceLabel.set(null);
    this.form.patchValue({ latitude: '', longitude: '' });
  }

  invalid(name: string): boolean {
    const c = this.form.get(name)!;
    return c.invalid && c.touched;
  }

  async submit(): Promise<void> {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    const v = this.form.getRawValue();
    const lat = v.latitude.trim(), lng = v.longitude.trim();
    const payload = {
      name: v.name, address: v.address, district: v.district,
      latitude: lat ? Number(lat) : null, longitude: lng ? Number(lng) : null,
      capacity: Number(v.capacity), currentOccupancy: Number(v.currentOccupancy),
      status: v.closed ? 'CLOSED' : 'OPEN',
      contactPhone: v.contactPhone || null,
      disasterId: v.disasterId ? Number(v.disasterId) : null,
    };
    const editing = this.editing();
    this.busy.set(true);
    this.banner.set(null);
    try {
      await firstValueFrom(editing
        ? this.api.put(`/camps/${editing.id}`, payload)
        : this.api.post('/camps', payload));
      this.toast.success(editing ? 'Camp updated' : 'Camp created', v.name);
      this.dialogOpen.set(false);
      this.load();
    } catch (e) {
      const err = e as ApiError;
      if (err.fieldErrors) {
        for (const [k, m] of Object.entries(err.fieldErrors)) this.form.get(k)?.setErrors({ server: m });
        this.banner.set(Object.values(err.fieldErrors)[0] ?? 'Please correct the highlighted fields.');
      } else {
        this.banner.set(err.message ?? 'Could not save the camp.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
