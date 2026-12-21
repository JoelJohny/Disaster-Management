import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Api } from './api';

export interface Category {
  id: number; code: string; name: string; iconKey: string; colorKey: string;
  /** The volunteer skills that help with this kind of request. */
  skills: string[];
}
export interface Disaster {
  id: number; title: string; type: string; severity: string; district: string;
  radiusKm: number; helplineNumber: string | null; description: string | null;
  startDate: string; endDate: string | null; state: 'UPCOMING' | 'ACTIVE' | 'PAST';
  requestCount?: number;
}

const SMS_KEY = 'drms.sosSms';

/**
 * Lookup data, fetched once per session and shared. One endpoint rather than
 * one per lookup, so a screen needs a single round trip before it can render
 * its dropdowns.
 */
@Injectable({ providedIn: 'root' })
export class ReferenceStore {
  private api = inject(Api);

  readonly categories = signal<Category[]>([]);
  readonly districts = signal<string[]>([]);
  /** Each district's centre: where a map opens before anything is pinned. */
  readonly districtCentres = signal<Record<string, { lat: number; lng: number }>>({});
  readonly skills = signal<{ id: number; code: string; name: string }[]>([]);
  readonly activeDisaster = signal<Disaster | null>(null);
  /** Where an SOS goes by text when there is no data. Kept on the phone: it is needed exactly when the server is out of reach. */
  readonly sosSmsNumber = signal<string | null>(localStorage.getItem(SMS_KEY));
  readonly loaded = signal(false);

  private inflight: Promise<void> | null = null;

  load(): Promise<void> {
    if (this.loaded()) return Promise.resolve();
    if (this.inflight) return this.inflight;

    this.inflight = firstValueFrom(this.api.get<any>('/reference'))
      .then(r => {
        this.categories.set(r.categories ?? []);
        this.districts.set(r.districts ?? []);
        this.districtCentres.set(r.districtCentres ?? {});
        this.skills.set(r.skills ?? []);
        this.activeDisaster.set(r.activeDisaster ?? null);
        this.sosSmsNumber.set(r.sosSmsNumber ?? null);
        if (r.sosSmsNumber) localStorage.setItem(SMS_KEY, r.sosSmsNumber); else localStorage.removeItem(SMS_KEY);
        this.loaded.set(true);
      })
      .catch(() => { /* dropdowns fall back to empty; the page still renders */ })
      .finally(() => { this.inflight = null; });

    return this.inflight;
  }

  categoryName(code: string): string {
    return this.categories().find(c => c.code === code)?.name ?? code;
  }

  /** A district's centre, or the middle of Kerala for an unknown one. */
  centreOf(district: string | null | undefined): { lat: number; lng: number } {
    return (district && this.districtCentres()[district]) || { lat: 10.35, lng: 76.45 };
  }

  categorySkills(code: string): string[] {
    return this.categories().find(c => c.code === code)?.skills ?? [];
  }
}
