import { Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { RequestsStore } from '../../../core/services/requests.store';
import { ReferenceStore } from '../../../core/services/reference.store';
import { AuthStore } from '../../../core/services/auth.store';
import { ToastService } from '../../../core/services/toast';
import { LocationService, accuracyText, quality, type Place } from '../../../core/services/geolocation';
import { LocationPicker, type PickedLocation } from '../../../shared/location-picker';
import type { ApiError } from '../../../core/services/api';

const DRAFT_KEY = 'drms.request.draft';
const PIN_KEY = 'drms.request.pin';

/**
 * The three-step wizard, as ONE FormGroup of three nested groups.
 *
 * Because it is one group, `nextStep()` can gate on `group.valid` for just the
 * current step, and the whole value mirrors to sessionStorage on every change —
 * so a refresh half way through does not lose what has been typed.
 *
 * The API body is FLAT while this form is NESTED, so server field errors are
 * mapped back through SERVER_PATH. Without that map, `form.get('peopleCount')`
 * returns null and every server-side error is silently discarded.
 */
const SERVER_PATH: Record<string, string> = {
  categoryCode: 'details.categoryCode',
  urgency:      'details.urgency',
  district:     'location.district',
  locationText: 'location.locationText',
  peopleCount:  'location.peopleCount',
  description:  'describe.description',
  contactPhone: 'describe.contactPhone',
};

/** Server fields that belong to the pin rather than to a form control. */
const PIN_FIELDS = ['latitude', 'longitude', 'accuracyM', 'locationSource'];

/**
 * How the location step works.
 *
 * The pin on the map IS the location; everything else follows from it. On
 * reaching the step the device is asked for a fix, refined for a few seconds.
 * The pin lands inside its accuracy circle and the screen says honestly how
 * good it is — a laptop guessing from Wi-Fi to within 3 km is told to move the
 * pin, not thanked for "your location". Tapping, dragging or searching places
 * the pin by hand. Wherever it ends up, the server names its district (from the
 * map data, or the district table offline) and offers the street as the
 * landmark. Picking a different district by hand means the help is needed
 * elsewhere, so the pin is lifted and the map moves there.
 *
 * With no pin at all the request still goes: at the district centre, marked
 * approximate, and the volunteer relies on the landmark and the phone.
 */
@Component({
  selector: 'app-request',
  imports: [ReactiveFormsModule, LocationPicker],
  templateUrl: './request.html',
  styleUrl: './request.scss',
})
export class SubmitRequest {
  private fb = inject(NonNullableFormBuilder);
  private store = inject(RequestsStore);
  private toast = inject(ToastService);
  private router = inject(Router);
  private geo = inject(LocationService);
  readonly ref = inject(ReferenceStore);
  readonly auth = inject(AuthStore);

  readonly step = signal(1);
  readonly busy = signal(false);
  readonly tried = signal(false);
  readonly banner = signal<string | null>(null);

  // ------------------------------------------------------------ location --
  readonly pin = signal<PickedLocation | null>(null);
  /** What the server says is at the pin: district and a readable name. */
  readonly place = signal<Place | null>(null);
  readonly placeLoading = signal(false);
  /** One-off notes: "district set from the pin", "outside Kerala", … */
  readonly locationNote = signal('');
  /** Ask the device on the first visit to the location step only. */
  readonly autoLocate = signal(false);
  private autoLocateTried = false;
  /** The landmark field was filled from the map, not typed: it may follow the pin. */
  private landmarkFromMap = false;
  private settingProgrammatically = false;
  private describeSeq = 0;

  readonly accuracyText = accuracyText;

  readonly fixQuality = computed(() => {
    const p = this.pin();
    return p?.source === 'GPS' && p.accuracyM != null ? quality(p.accuracyM) : null;
  });

  readonly form = this.fb.group({
    details: this.fb.group({
      categoryCode: ['', Validators.required],
      urgency: ['', Validators.required],
    }),
    location: this.fb.group({
      district: ['', Validators.required],
      locationText: ['', [Validators.required, Validators.minLength(3)]],
      peopleCount: [1, [Validators.required, Validators.min(1), Validators.max(999), Validators.pattern(/^\d+$/)]],
    }),
    describe: this.fb.group({
      description: ['', [Validators.required, Validators.minLength(10)]],
      contactPhone: [''],
    }),
  });

  /** Where the map opens with no pin: the chosen district's centre. */
  readonly mapCentre = signal<{ lat: number; lng: number } | null>(null);

  constructor() {
    this.ref.load().then(() => this.mapCentre.set(this.ref.centreOf(this.district.value)));
    this.restoreDraft();
    // Mirror to sessionStorage so a refresh mid-form loses nothing.
    this.form.valueChanges.subscribe(v => {
      try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(v)); } catch { /* private mode */ }
    });

    // A district chosen by hand that is not where the pin is means the help is
    // needed somewhere else — a relative asking for family. Lift the pin and
    // take the map there, rather than send volunteers to the wrong district.
    this.district.valueChanges.subscribe(d => {
      this.mapCentre.set(this.ref.centreOf(d));
      if (this.settingProgrammatically) return;
      const place = this.place();
      if (this.pin() && place && place.district !== d) {
        this.setPin(null);
        this.locationNote.set(`You chose ${d}. Tap the map, or search, to mark where in ${d} help is needed.`);
      }
    });

    // Typing in the landmark field makes it the victim's own words; stop
    // replacing it when the pin moves.
    this.form.controls.location.controls.locationText.valueChanges.subscribe(() => {
      if (!this.settingProgrammatically) this.landmarkFromMap = false;
    });
  }

  get district() { return this.form.controls.location.controls.district; }

  private setPin(p: PickedLocation | null): void {
    this.pin.set(p);
    if (!p) this.place.set(null);
    try {
      if (p) sessionStorage.setItem(PIN_KEY, JSON.stringify(p)); else sessionStorage.removeItem(PIN_KEY);
    } catch { /* private mode */ }
  }

  private programmatic(fn: () => void): void {
    this.settingProgrammatically = true;
    try { fn(); } finally { this.settingProgrammatically = false; }
  }

  /** The picker reports a point: a device fix, a tap, a drag or a search result. */
  onPicked(p: PickedLocation): void {
    this.locationNote.set('');
    this.setPin(p);
    this.describePin(p);
  }

  /** Ask the server what is at the pin, then let the district and landmark follow it. */
  private async describePin(p: PickedLocation): Promise<void> {
    const seq = ++this.describeSeq;
    this.placeLoading.set(true);
    let place: Place | null = null;
    try { place = await this.geo.reverse(p.latitude, p.longitude); } catch { /* keep the pin, skip the name */ }
    if (seq !== this.describeSeq) return;           // the pin has moved again since
    this.placeLoading.set(false);
    if (!place) return;

    if (!place.inServiceArea) {
      this.setPin(null);
      this.locationNote.set(p.source === 'GPS'
        ? 'Your device reports a position outside Kerala, so it cannot be used. Tap the map where help is needed, or submit with the district only.'
        : 'That point is outside Kerala, which this service covers. Place the pin inside Kerala.');
      return;
    }

    // A rough fix (over a kilometre) knows the town at best. Naming a street
    // or switching the district from it would dress a guess up as a fact, so
    // it changes nothing but the pin until the victim moves it.
    if (p.source === 'GPS' && p.accuracyM != null && quality(p.accuracyM) === 'rough') {
      this.place.set({ ...place, label: null });
      return;
    }

    this.place.set(place);
    if (this.district.value !== place.district) {
      this.programmatic(() => this.district.setValue(place!.district));
      this.locationNote.set(`District set to ${place.district} from the pin.`);
    }
    const landmark = this.form.controls.location.controls.locationText;
    const suggestion = p.label ?? place.label;
    if (suggestion && (!landmark.value.trim() || this.landmarkFromMap)) {
      this.programmatic(() => landmark.setValue(suggestion.slice(0, 255)));
      this.landmarkFromMap = true;
    }
  }

  removePin(): void {
    this.setPin(null);
    this.locationNote.set('Pin removed. The request will use the centre of the district unless you place one.');
  }

  private restoreDraft(): void {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (raw) this.form.patchValue(JSON.parse(raw));
      const pin = sessionStorage.getItem(PIN_KEY);
      if (pin) {
        const p = JSON.parse(pin) as PickedLocation;
        this.pin.set(p);
        this.autoLocateTried = true;         // there is already a point; do not overwrite it
        this.describePin(p);
      }
    } catch { /* ignore a corrupt draft */ }
    if (!this.district.value) {
      this.district.setValue(this.auth.user()?.district ?? '');
    }
  }

  private groupFor(step: number) {
    return step === 1 ? this.form.controls.details
         : step === 2 ? this.form.controls.location
         : this.form.controls.describe;
  }

  invalid(path: string): boolean {
    const c = this.form.get(path)!;
    return c.invalid && (c.touched || this.tried());
  }

  errorFor(path: string): string {
    const c = this.form.get(path)!;
    if (c.hasError('server')) return c.getError('server');
    if (c.hasError('required')) {
      if (path.endsWith('categoryCode')) return 'Choose the kind of help you need';
      if (path.endsWith('urgency')) return 'Tell us how urgent this is';
      if (path.endsWith('district')) return 'Select your district';
      if (path.endsWith('locationText')) return 'Tell us where you are';
      if (path.endsWith('description')) return 'Please describe your situation';
      return 'This field is required';
    }
    if (c.hasError('minlength')) {
      return path.endsWith('description')
        ? 'Please give a little more detail (at least 10 characters)'
        : 'Too short';
    }
    if (c.hasError('min')) return 'At least 1 person';
    if (c.hasError('max')) return 'That is more than this form can handle — please call the helpline';
    if (c.hasError('pattern')) return 'Enter a whole number';
    return '';
  }

  next(): void {
    this.tried.set(true);
    const g = this.groupFor(this.step());
    if (g.invalid) {
      g.markAllAsTouched();
      this.toast.error('Check this step', 'Some required answers are missing.');
      return;
    }
    this.tried.set(false);
    this.step.update(s => Math.min(3, s + 1));
    // Reaching the location step is the moment to ask, once. Asking on page
    // load would put a permission prompt in front of someone who has not yet
    // said what they need.
    if (this.step() === 2) {
      this.autoLocate.set(!this.autoLocateTried && !this.pin());
      this.autoLocateTried = true;
    }
  }

  back(): void { this.step.update(s => Math.max(1, s - 1)); }

  async submit(): Promise<void> {
    this.tried.set(true);
    this.banner.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.toast.error('Check the form', 'Some required answers are missing.');
      return;
    }

    this.busy.set(true);
    try {
      const v = this.form.getRawValue();
      const payload: Record<string, unknown> = {
        categoryCode: v.details.categoryCode,
        urgency: v.details.urgency,
        district: v.location.district,
        locationText: v.location.locationText,
        peopleCount: v.location.peopleCount,
        description: v.describe.description,
      };
      // Optional: the server falls back to the account's own number.
      if (v.describe.contactPhone?.trim()) payload['contactPhone'] = v.describe.contactPhone.trim();
      // Optional: without a pin the server uses the district centre.
      const p = this.pin();
      if (p) {
        payload['latitude'] = p.latitude;
        payload['longitude'] = p.longitude;
        payload['locationSource'] = p.source;
        if (p.source === 'GPS') payload['accuracyM'] = p.accuracyM;
      }

      const r = await this.store.create(payload);
      try { sessionStorage.removeItem(DRAFT_KEY); sessionStorage.removeItem(PIN_KEY); } catch { /* ignore */ }
      this.toast.success('Request submitted', `${r.reference} is now visible to nearby volunteers.`);
      this.router.navigate(['/requests', r.id]);
    } catch (e) {
      const err = e as ApiError;
      if (err.fieldErrors) {
        const fieldErrors: [string, string][] = [];
        for (const [field, msg] of Object.entries(err.fieldErrors)) {
          if (PIN_FIELDS.includes(field)) {
            // Not a control the victim can correct: lift the pin and say why.
            this.setPin(null);
            this.locationNote.set(`${msg} Place the pin again, or submit with the district only.`);
            continue;
          }
          fieldErrors.push([SERVER_PATH[field] ?? field, msg]);
        }
        if (!fieldErrors.length) {
          this.step.set(2);
          this.banner.set(this.locationNote());
        } else {
          this.banner.set('Please correct the highlighted answers.');
          // Jump back to the first step holding an error. Its inputs re-register
          // when it renders, which re-validates them and would wipe an error set
          // now, so the errors go on once that has happened.
          const stepOf = (p: string) => p.startsWith('details.') ? 1 : p.startsWith('location.') ? 2 : 3;
          this.step.set(Math.min(...fieldErrors.map(([p]) => stepOf(p))));
          setTimeout(() => {
            for (const [path, msg] of fieldErrors) {
              this.form.get(path)?.setErrors({ server: msg });
              this.form.get(path)?.markAsTouched();
            }
          });
        }
      } else {
        this.banner.set(err.message ?? 'Could not submit your request.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
