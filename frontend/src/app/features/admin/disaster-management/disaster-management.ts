import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ReferenceStore, type Disaster } from '../../../core/services/reference.store';
import { ToastService } from '../../../core/services/toast';
import { StatePanel } from '../../../shared/state-panel';
import { ConfirmDialog } from '../../../shared/confirm-dialog';
import { STATUS_CLASS, label } from '../../../shared/ui';

/** The calendar day (YYYY-MM-DD) in Kerala, which is what the server reads a date field as. */
const keralaDate = (d: Date | string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(d));

@Component({
  selector: 'app-disaster-management',
  imports: [ReactiveFormsModule, StatePanel, DatePipe, ConfirmDialog],
  templateUrl: './disaster-management.html',
  styleUrl: './disaster-management.scss',
})
export class DisasterManagement {
  private api = inject(Api);
  private fb = inject(NonNullableFormBuilder);
  private toast = inject(ToastService);
  readonly ref = inject(ReferenceStore);

  readonly items = signal<Disaster[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly creating = signal(false);
  /** The event being edited, or null when the dialog is creating one. */
  readonly editing = signal<Disaster | null>(null);
  readonly resolving = signal<Disaster | null>(null);
  readonly busy = signal(false);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;

  readonly form = this.fb.group({
    title: ['', [Validators.required, Validators.minLength(3)]],
    type: ['Flood', Validators.required],
    severity: ['HIGH', Validators.required],
    district: ['', Validators.required],
    radiusKm: [25, [Validators.required, Validators.min(1), Validators.max(200)]],
    helplineNumber: ['1077'],
    description: [''],
    startDate: ['', Validators.required],
    endDate: [''],
  });

  constructor() { this.ref.load(); this.load(); }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const r = await firstValueFrom(this.api.get<any>('/disasters'));
      this.items.set(r.items ?? []);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load events.');
    } finally {
      this.loading.set(false);
    }
  }

  openCreate(): void {
    this.editing.set(null);
    this.form.reset({ type: 'Flood', severity: 'HIGH', radiusKm: 25, helplineNumber: '1077' });
    this.form.patchValue({ startDate: keralaDate(new Date()) });
    this.creating.set(true);
  }

  openEdit(d: Disaster): void {
    this.editing.set(d);
    this.form.reset({
      title: d.title, type: d.type, severity: d.severity, district: d.district,
      radiusKm: d.radiusKm, helplineNumber: d.helplineNumber ?? '', description: d.description ?? '',
      startDate: keralaDate(d.startDate), endDate: d.endDate ? keralaDate(d.endDate) : '',
    });
    this.creating.set(true);
  }

  /** Ends an active event now. The state is still derived: this sets the end date. */
  async confirmResolve(): Promise<void> {
    const d = this.resolving();
    if (!d) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.post(`/disasters/${d.id}/resolve`));
      this.toast.success('Event resolved', `${d.title} has ended.`);
      this.resolving.set(null);
      this.load();
    } catch (e) {
      this.toast.error('Could not resolve', (e as ApiError).message);
    } finally {
      this.busy.set(false);
    }
  }

  invalid(name: string): boolean {
    const c = this.form.get(name)!;
    return c.invalid && c.touched;
  }

  async submit(): Promise<void> {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.busy.set(true);
    const editing = this.editing();
    try {
      const v = this.form.getRawValue();
      const payload = {
        ...v,
        endDate: v.endDate || null,
        helplineNumber: v.helplineNumber || undefined,
        description: v.description || undefined,
      };
      await firstValueFrom(editing
        ? this.api.put(`/disasters/${editing.id}`, payload)
        : this.api.post('/disasters', payload));
      this.toast.success(editing ? 'Event updated' : 'Event created', v.title);
      this.creating.set(false);
      this.editing.set(null);
      this.form.reset({ type: 'Flood', severity: 'HIGH', radiusKm: 25, helplineNumber: '1077' });
      this.load();
    } catch (e) {
      const err = e as ApiError;
      // Say which rule was broken (e.g. the end date), not just that one was.
      this.toast.error(editing ? 'Could not update event' : 'Could not create event',
        Object.values(err.fieldErrors ?? {})[0] ?? err.message);
    } finally {
      this.busy.set(false);
    }
  }
}
