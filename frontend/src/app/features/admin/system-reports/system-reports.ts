import { Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ToastService } from '../../../core/services/toast';
import { StatePanel } from '../../../shared/state-panel';
import { saveBlob } from '../../../shared/ui';

interface Report {
  name: string;
  title: string;
  description: string;
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, string | number | null>[];
  totals?: Record<string, string | number | null>;
}

const REPORTS = [
  { name: 'request-summary', tab: 'Requests' },
  { name: 'response-times', tab: 'Response times' },
  { name: 'volunteer-performance', tab: 'Volunteers' },
  { name: 'district-summary', tab: 'Districts' },
  { name: 'donations', tab: 'Donations' },
  { name: 'inventory', tab: 'Camp stock' },
] as const;

/**
 * Analytical reports. Every report comes back from the server in the same
 * shape — columns, rows, optional totals — so this one table renders all six,
 * and every one downloads as CSV from the same endpoint with ?format=csv.
 */
@Component({
  selector: 'app-system-reports',
  imports: [StatePanel],
  templateUrl: './system-reports.html',
  styleUrl: './system-reports.scss',
})
export class SystemReports {
  private api = inject(Api);
  private toast = inject(ToastService);

  readonly reports = REPORTS;
  readonly active = signal<string>(REPORTS[0].name);
  readonly report = signal<Report | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly downloading = signal(false);

  constructor() { this.load(); }

  select(name: string): void {
    if (name === this.active()) return;
    this.active.set(name);
    this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.report.set(await firstValueFrom(this.api.get<Report>(`/reports/${this.active()}`)));
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load the report.');
    } finally {
      this.loading.set(false);
    }
  }

  async downloadCsv(): Promise<void> {
    const name = this.active();
    this.downloading.set(true);
    try {
      saveBlob(await firstValueFrom(this.api.getBlob(`/reports/${name}`, { format: 'csv' })), `${name}.csv`);
      this.toast.success('Downloaded', `${name}.csv`);
    } catch (e) {
      this.toast.error('Could not download', (e as ApiError).message);
    } finally {
      this.downloading.set(false);
    }
  }

  cell(v: string | number | null | undefined, numeric?: boolean): string {
    if (v == null || v === '') return '—';
    return numeric && typeof v === 'number' ? v.toLocaleString('en-IN') : String(v);
  }
}
