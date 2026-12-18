import { Component, Input, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../core/services/api';
import { AuthStore } from '../../core/services/auth.store';
import { ToastService } from '../../core/services/toast';
import { StatePanel } from '../../shared/state-panel';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { STATUS_CLASS, dateTime, label } from '../../shared/ui';
import type { Donation, TrackingStep } from './donation.types';

/**
 * One donation and where it went — for its donor, and for an administrator.
 *
 * The steps come from the server, which builds them from the donation row and
 * from the stock-ledger lines carrying its reference: "added to Govt. HSS
 * Aluva stock" is the same row the camp's own books show.
 */
@Component({
  selector: 'app-donation-detail',
  imports: [RouterLink, StatePanel, ConfirmDialog],
  template: `
    @if (loading() || error()) {
      <app-state-panel [loading]="loading()" [error]="error()" [onRetry]="reload.bind(this)" loadingText="Loading the donation…" />
    }
    @if (!loading() && !error() && donation(); as d) {
      <div class="mx-auto max-w-2xl">
        <a [routerLink]="auth.isAdmin() ? '/admin/donations' : '/donor/donations'"
           class="mb-2 inline-block text-sm font-medium text-gray-500 hover:text-gray-900">← Donations</a>
        <div class="mb-5 flex flex-wrap items-start gap-3">
          <div class="min-w-0 flex-1">
            <h1 class="text-xl font-semibold text-gray-900">{{ d.description }}</h1>
            <p class="mt-0.5 font-mono text-xs text-gray-500">{{ d.reference }}</p>
          </div>
          <span class="rounded-full px-2.5 py-1 text-xs font-bold" [class]="STATUS_CLASS[d.status]">{{ label(d.status) }}</span>
        </div>

        <section class="mb-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 class="mb-4 text-sm font-semibold text-gray-900">Where it went</h2>
          <ol class="relative ml-2 border-l border-gray-200 pl-6">
            @for (s of steps(); track $index; let last = $last) {
              <li class="relative" [class.pb-5]="!last">
                <span class="absolute -left-[31px] top-1 h-2.5 w-2.5 rounded-full ring-2 ring-white"
                      [class]="s.done ? 'bg-green-600' : 'bg-gray-300'"></span>
                <p class="text-sm font-semibold" [class]="s.done ? 'text-gray-900' : 'text-gray-500'">{{ s.label }}</p>
                @if (s.detail) { <p class="text-xs text-gray-600">{{ s.detail }}</p> }
                @if (s.at) { <p class="mt-0.5 text-xs text-gray-400">{{ dateTime(s.at) }}</p> }
              </li>
            }
          </ol>
        </section>

        <section class="mb-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            @if (d.donorName) { <dt class="text-gray-500">From</dt><dd class="font-medium">{{ d.donorName }}{{ d.walkIn ? ' (walk-in)' : '' }}</dd> }
            <dt class="text-gray-500">Type</dt><dd class="font-medium">{{ d.type === 'MONEY' ? 'Money' : 'Supplies' }}</dd>
            @if (d.campName) { <dt class="text-gray-500">Camp</dt><dd class="font-medium">{{ d.campName }}{{ d.status === 'PLEDGED' ? ' (preferred)' : '' }}</dd> }
            @if (d.disasterTitle) { <dt class="text-gray-500">For</dt><dd class="font-medium">{{ d.disasterTitle }}</dd> }
            @if (d.receivedByName) { <dt class="text-gray-500">Received by</dt><dd class="font-medium">{{ d.receivedByName }}</dd> }
            @if (d.note) { <dt class="text-gray-500">Note</dt><dd class="font-medium">{{ d.note }}</dd> }
          </dl>
          @if (d.type === 'MONEY' && d.status === 'PLEDGED') {
            <p class="mt-4 rounded-lg bg-blue-50 px-3 py-2 text-xs text-gray-700">
              No payment is taken on this site. Transfer the amount to the district relief fund or hand it in
              at a camp; an administrator marks it received when it arrives.
            </p>
          }
        </section>

        @if (d.canCancel) {
          <button type="button" (click)="confirming.set(true)"
                  class="rounded-lg border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50">
            Cancel this pledge
          </button>
        }
      </div>

      <app-confirm-dialog [open]="confirming()" title="Cancel this pledge?" confirmLabel="Yes, cancel it"
                          [danger]="true" [busy]="busy()" (confirmed)="cancel()" (cancelled)="confirming.set(false)">
        {{ d.reference }} will be withdrawn. You can pledge again at any time.
      </app-confirm-dialog>
    }
  `,
})
export class DonationDetail {
  private api = inject(Api);
  private toast = inject(ToastService);
  readonly auth = inject(AuthStore);

  readonly donation = signal<Donation | null>(null);
  readonly steps = signal<TrackingStep[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly confirming = signal(false);
  readonly busy = signal(false);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;
  readonly dateTime = dateTime;

  private donationId = 0;

  @Input() set id(value: string) { this.donationId = Number(value); this.reload(); }

  async reload(): Promise<void> {
    this.loading.set(this.donation() === null);
    this.error.set(null);
    try {
      const r = await firstValueFrom(this.api.get<{ donation: Donation; steps: TrackingStep[] }>(`/donations/${this.donationId}`));
      this.donation.set(r.donation);
      this.steps.set(r.steps);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load this donation.');
    } finally {
      this.loading.set(false);
    }
  }

  async cancel(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.post<{ donation: Donation; steps: TrackingStep[] }>(`/donations/${this.donationId}/cancel`));
      this.donation.set(r.donation);
      this.steps.set(r.steps);
      this.confirming.set(false);
      this.toast.success('Pledge cancelled', r.donation.reference);
    } catch (e) {
      this.toast.error('Could not cancel', (e as ApiError).message);
    } finally {
      this.busy.set(false);
    }
  }
}
