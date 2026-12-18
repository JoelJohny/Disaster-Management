import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../core/services/api';
import { AuthStore } from '../../core/services/auth.store';
import { ReferenceStore } from '../../core/services/reference.store';
import { ToastService } from '../../core/services/toast';
import { LocationService, accuracyText, quality, type Place } from '../../core/services/geolocation';
import { LocationPicker, type PickedLocation } from '../../shared/location-picker';
import { label } from '../../shared/ui';

@Component({
  selector: 'app-user-profile',
  imports: [ReactiveFormsModule, DatePipe, LocationPicker],
  templateUrl: './user-profile.html',
  styleUrl: './user-profile.scss',
})
export class UserProfile {
  private fb = inject(NonNullableFormBuilder);
  private api = inject(Api);
  private toast = inject(ToastService);
  readonly auth = inject(AuthStore);
  readonly ref = inject(ReferenceStore);

  readonly busy = signal(false);
  readonly label = label;

  readonly form = this.fb.group({
    fullName: ['', [Validators.required, Validators.minLength(2)]],
    phone: ['', [Validators.required, Validators.pattern(/^(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}$/)]],
    district: ['', Validators.required],
  });

  // Volunteers only: skills and how far they will travel.
  readonly skillCodes = signal<string[]>([]);
  readonly radius = signal(10);
  readonly volunteerBusy = signal(false);
  readonly volunteerLoaded = signal(false);

  // Saved home (victim) or base (volunteer).
  private geo = inject(LocationService);
  readonly homePin = signal<PickedLocation | null>(null);
  readonly homePlace = signal<Place | null>(null);
  readonly homeDirty = signal(false);
  readonly homeBusy = signal(false);
  readonly homeNote = signal('');
  readonly accuracyText = accuracyText;
  readonly homeCentre = computed(() => this.ref.centreOf(this.auth.user()?.district));
  readonly homeIsRough = computed(() => {
    const p = this.homePin();
    return p?.source === 'GPS' && p.accuracyM != null && quality(p.accuracyM) !== 'precise';
  });

  constructor() {
    this.ref.load();
    const u = this.auth.user();
    if (u) this.form.patchValue({ fullName: u.fullName, phone: u.phone, district: u.district });
    if (u?.role === 'VOLUNTEER') this.loadVolunteer();
    if (u?.homeLocation) {
      this.homePin.set({ latitude: u.homeLocation.latitude, longitude: u.homeLocation.longitude, source: 'PIN', accuracyM: null });
    }
  }

  /** Home and base only mean something for these two roles. */
  get usesHome(): boolean {
    const r = this.auth.user()?.role;
    return r === 'VICTIM' || r === 'VOLUNTEER';
  }

  async onHomePicked(p: PickedLocation): Promise<void> {
    this.homePin.set(p);
    this.homeDirty.set(true);
    this.homeNote.set('');
    this.homePlace.set(null);
    const place = await this.geo.reverse(p.latitude, p.longitude).catch(() => null);
    if (place && !place.inServiceArea) {
      this.homeNote.set('That point is outside Kerala, which this service covers.');
      this.homeDirty.set(false);
      return;
    }
    this.homePlace.set(place);
  }

  async saveHome(): Promise<void> {
    const p = this.homePin();
    if (!p) return;
    this.homeBusy.set(true);
    try {
      // Saving before the address lookup has come back would store no name;
      // finish the lookup first.
      let label = p.label ?? this.homePlace()?.label ?? null;
      if (label == null) {
        label = (await this.geo.reverse(p.latitude, p.longitude).catch(() => null))?.label ?? null;
      }
      const r = await firstValueFrom(this.api.put<{ user: any }>('/auth/me/location', {
        latitude: p.latitude, longitude: p.longitude, label,
      }));
      this.auth.setUser(r.user);
      this.homeDirty.set(false);
      this.toast.success(this.auth.isVolunteer() ? 'Base saved' : 'Home saved',
        r.user.homeLocation?.label ?? 'Location saved');
    } catch (e) {
      const err = e as ApiError;
      this.toast.error('Could not save', err.fieldErrors ? Object.values(err.fieldErrors)[0] : err.message);
    } finally {
      this.homeBusy.set(false);
    }
  }

  async clearHome(): Promise<void> {
    this.homeBusy.set(true);
    try {
      const r = await firstValueFrom(this.api.delete<{ user: any }>('/auth/me/location'));
      this.auth.setUser(r.user);
      this.homePin.set(null);
      this.homePlace.set(null);
      this.homeDirty.set(false);
      this.toast.success('Location removed', 'The centre of your district is used instead.');
    } catch (e) {
      this.toast.error('Could not remove', (e as ApiError).message);
    } finally {
      this.homeBusy.set(false);
    }
  }

  private async loadVolunteer(): Promise<void> {
    try {
      const p = await firstValueFrom(this.api.get<{ skillCodes: string[]; serviceRadiusKm: number }>('/volunteer/profile'));
      this.skillCodes.set(p.skillCodes);
      this.radius.set(p.serviceRadiusKm);
      this.volunteerLoaded.set(true);
    } catch { /* the section stays hidden */ }
  }

  hasSkill(code: string): boolean { return this.skillCodes().includes(code); }

  toggleSkill(code: string): void {
    this.skillCodes.update(s => (s.includes(code) ? s.filter(c => c !== code) : [...s, code]));
  }

  setRadius(v: string): void {
    const n = Math.round(Number(v));
    if (Number.isFinite(n)) this.radius.set(Math.min(200, Math.max(1, n)));
  }

  async saveVolunteer(): Promise<void> {
    this.volunteerBusy.set(true);
    try {
      const p = await firstValueFrom(this.api.put<{ skillCodes: string[]; serviceRadiusKm: number }>(
        '/volunteer/profile', { skillCodes: this.skillCodes(), serviceRadiusKm: this.radius() }));
      this.skillCodes.set(p.skillCodes);
      this.radius.set(p.serviceRadiusKm);
      this.toast.success('Volunteer details saved', `${p.skillCodes.length} skills · ${p.serviceRadiusKm} km radius`);
    } catch (e) {
      this.toast.error('Could not save', (e as ApiError).message);
    } finally {
      this.volunteerBusy.set(false);
    }
  }

  invalid(name: string): boolean {
    const c = this.form.get(name)!;
    return c.invalid && c.touched;
  }

  errorFor(name: string): string {
    const c = this.form.get(name)!;
    if (c.hasError('server')) return c.getError('server');
    if (c.hasError('required')) return 'This field is required';
    if (c.hasError('minlength')) return 'Too short';
    if (c.hasError('pattern')) return 'Enter a valid Indian mobile number';
    return '';
  }

  async save(): Promise<void> {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.busy.set(true);
    try {
      const r = await firstValueFrom(
        this.api.patch<{ user: any }>('/auth/me', this.form.getRawValue()),
      );
      this.auth.setUser(r.user);
      this.toast.success('Profile saved', 'Your details have been updated.');
    } catch (e) {
      const err = e as ApiError;
      if (err.fieldErrors) {
        for (const [k, m] of Object.entries(err.fieldErrors)) this.form.get(k)?.setErrors({ server: m });
      }
      this.toast.error('Could not save', err.message);
    } finally {
      this.busy.set(false);
    }
  }
}
