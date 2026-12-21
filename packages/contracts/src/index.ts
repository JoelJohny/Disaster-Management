import { z } from 'zod';

// ============================================================================
//  Shared contracts — the single source of truth for both halves.
//
//  The API validates every request body against these schemas; the Angular
//  forms build their validators from the same definitions. The rules therefore
//  cannot drift apart, and a rule tightened on the server cannot be silently
//  bypassed by an out-of-date client.
// ============================================================================

// ------------------------------------------------------------ enums -------
export const ROLES = ['ADMIN', 'VOLUNTEER', 'VICTIM', 'DONOR'] as const;
export const URGENCIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const REQUEST_STATUSES = ['SUBMITTED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export const ASSIGNMENT_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'RELEASED'] as const;
export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export const CATEGORY_CODES = ['MEDICAL', 'RESCUE', 'FOOD_WATER', 'SHELTER', 'OTHER'] as const;
/** GPS: a device fix with an accuracy. PIN: placed on a map by a person. DISTRICT: the district centre. */
export const LOCATION_SOURCES = ['GPS', 'PIN', 'DISTRICT'] as const;
export const DISASTER_STATES = ['UPCOMING', 'ACTIVE', 'PAST'] as const;
export const SEVERITIES = ['LOW', 'MODERATE', 'HIGH', 'SEVERE'] as const;
export const CAMP_STATUSES = ['OPEN', 'FULL', 'CLOSED'] as const;
export const ITEM_CATEGORIES = ['FOOD', 'WATER', 'MEDICINE', 'SHELTER', 'HYGIENE', 'CLOTHING', 'OTHER'] as const;
export const DONATION_TYPES = ['MONEY', 'MATERIAL'] as const;
export const DONATION_STATUSES = ['PLEDGED', 'RECEIVED', 'CANCELLED'] as const;
export const STOCK_ACTIONS = ['RECEIVE', 'DISTRIBUTE', 'COUNT'] as const;

export type Role = (typeof ROLES)[number];
export type Urgency = (typeof URGENCIES)[number];
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type CategoryCode = (typeof CATEGORY_CODES)[number];
export type DisasterState = (typeof DISASTER_STATES)[number];
export type LocationSource = (typeof LOCATION_SOURCES)[number];

export const zRole = z.enum(ROLES);
export const zUrgency = z.enum(URGENCIES);
export const zRequestStatus = z.enum(REQUEST_STATUSES);
export const zCategoryCode = z.enum(CATEGORY_CODES);

// --------------------------------------------------- shared primitives ----
// Indian mobile numbers, with or without the +91 prefix and internal spaces.
const phone = z
  .string()
  .trim()
  .min(1, 'Phone number is required')
  .refine(v => /^(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}$/.test(v.replace(/\s+/g, ' ')),
    'Enter a valid Indian mobile number');

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(190);

const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')  // bcrypt truncates beyond 72 bytes
  .refine(v => /[a-z]/.test(v), 'Password must contain a lowercase letter')
  .refine(v => /[A-Z]/.test(v), 'Password must contain an uppercase letter')
  .refine(v => /\d/.test(v), 'Password must contain a digit');

export const KERALA_DISTRICTS = [
  'Thiruvananthapuram', 'Kollam', 'Pathanamthitta', 'Alappuzha', 'Kottayam',
  'Idukki', 'Ernakulam', 'Thrissur', 'Palakkad', 'Malappuram',
  'Kozhikode', 'Wayanad', 'Kannur', 'Kasaragod',
] as const;
const district = z.enum(KERALA_DISTRICTS, {
  errorMap: () => ({ message: 'Select a district' }),
});

/** A skill, by its stable code. Checked against the skills table by the server. */
const skillCodes = z.array(z.string().trim().min(1).max(30)).max(12, 'Choose at most 12 skills');

/** Query-string booleans. z.coerce.boolean() would read the string "false" as true. */
const queryFlag = z.enum(['true', 'false']).transform(v => v === 'true');

/** A whole, positive quantity of a relief item. */
const quantity = z.coerce
  .number({ invalid_type_error: 'Enter a quantity' })
  .int('Enter a whole number')
  .min(1, 'Enter a quantity of at least 1')
  .max(1_000_000, 'That quantity is too large');

const id = z.coerce.number().int().positive();

// ------------------------------------------------------------- auth -------
export const RegisterBody = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name').max(120),
    email,
    phone,
    district,
    role: z.enum(['VICTIM', 'VOLUNTEER', 'DONOR'], {
      errorMap: () => ({ message: 'Choose how you are registering' }),
    }),
    // Volunteers say what they can do, so requests can be matched to them.
    skillCodes: skillCodes.default([]),
    password,
    confirmPassword: z.string(),
    acceptTerms: z.literal(true, { errorMap: () => ({ message: 'You must accept the terms' }) }),
  })
  .refine(v => v.password === v.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine(v => v.role === 'VOLUNTEER' || v.skillCodes.length === 0, {
    message: 'Only volunteers record skills',
    path: ['skillCodes'],
  });
export type RegisterBody = z.infer<typeof RegisterBody>;

export const UpdateVolunteerProfileBody = z.object({
  skillCodes,
  serviceRadiusKm: z.coerce.number().int().min(1, 'At least 1 km').max(200, 'At most 200 km'),
});
export type UpdateVolunteerProfileBody = z.infer<typeof UpdateVolunteerProfileBody>;

export const LoginBody = z.object({
  email,
  password: z.string().min(1, 'Enter your password'),
});
export type LoginBody = z.infer<typeof LoginBody>;

export const UpdateProfileBody = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone,
  district,
});
export type UpdateProfileBody = z.infer<typeof UpdateProfileBody>;

// ------------------------------------------------------------- geo --------
const latitude  = z.number({ invalid_type_error: 'Latitude must be a number' }).min(-90).max(90);
const longitude = z.number({ invalid_type_error: 'Longitude must be a number' }).min(-180).max(180);

/** Coordinates arrive as a pair or not at all; half a position is no position. */
const bothOrNeither = (a: unknown, b: unknown) => (a == null) === (b == null);

// ---------------------------------------------------------- requests ------
// NOTE: flat, deliberately. The API shape does not mirror the three-step
// wizard; the client maps its nested form groups onto this on submit.
export const CreateRequestBody = z
  .object({
    categoryCode: zCategoryCode,
    urgency: zUrgency,
    district,
    locationText: z.string().trim().min(3, 'Describe where you are').max(255),
    // `invalid_type_error` covers the empty-field case, where coercion yields NaN
    // and the default message ("Expected number, received nan") means nothing to
    // somebody filling in a form during a flood.
    peopleCount: z.coerce
      .number({ invalid_type_error: 'Enter how many people need help' })
      .int('Enter a whole number')
      .min(1, 'At least 1 person')
      .max(999, 'That is more than this form can handle — please call the helpline'),
    description: z.string().trim().min(10, 'Please describe your situation').max(2000),
    // Optional: the server falls back to the account's own phone number, which
    // is why the SOS button can post without it.
    contactPhone: phone.optional(),
    // Optional point: a device fix (GPS, with its accuracy) or a pin the
    // requester placed on the map (PIN, no accuracy). Absent, the server uses
    // the district centre and marks the location as approximate.
    latitude: latitude.optional(),
    longitude: longitude.optional(),
    accuracyM: z.number().min(0).max(50000, 'That location fix is too imprecise to use').optional(),
    locationSource: z.enum(['GPS', 'PIN']).optional(),
    // How the request was raised. Declared here because an undeclared key is
    // stripped by the parser, which silently recorded every SOS as WEB.
    source: z.enum(['WEB', 'SOS']).default('WEB'),
  })
  .refine(v => bothOrNeither(v.latitude, v.longitude), {
    message: 'Send both latitude and longitude, or neither',
    path: ['latitude'],
  })
  .refine(v => v.latitude == null || v.locationSource === 'PIN' || v.accuracyM != null, {
    message: 'A location fix must include its accuracy',
    path: ['accuracyM'],
  })
  .refine(v => v.locationSource == null || v.latitude != null, {
    message: 'A location source needs a location',
    path: ['locationSource'],
  });
export type CreateRequestBody = z.infer<typeof CreateRequestBody>;

/** A saved home (victim) or base (volunteer) location, placed on a map. */
export const HomeLocationBody = z.object({
  latitude,
  longitude,
  label: z.string().trim().max(160).optional().nullable(),
});
export type HomeLocationBody = z.infer<typeof HomeLocationBody>;

export const GeoSearchQuery = z.object({
  q: z.string().trim().min(3, 'Type at least three letters').max(120),
});

export const ListRequestsQuery = z
  .object({
    scope: z.enum(['mine', 'available', 'assigned', 'all']).default('mine'),
    status: zRequestStatus.optional(),
    categoryCode: zCategoryCode.optional(),
    urgency: zUrgency.optional(),
    q: z.string().trim().max(120).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(10),
    // 'match': requests the volunteer's skills suit, first; then urgency, distance.
    sort: z.enum(['urgency', 'distance', 'newest', 'match']).default('newest'),
    // The volunteer's current position, when they share it. Distances are then
    // measured from where they actually are rather than from their district.
    // Used for this one query and never stored.
    nearLat: z.coerce.number().min(-90).max(90).optional(),
    nearLng: z.coerce.number().min(-180).max(180).optional(),
    // Only requests within this distance of the origin above.
    withinKm: z.coerce.number().int().min(1).max(500).optional(),
    // Only requests at least one of the volunteer's skills helps with.
    matchOnly: queryFlag.optional(),
  })
  .refine(v => bothOrNeither(v.nearLat, v.nearLng), {
    message: 'Send both nearLat and nearLng, or neither',
    path: ['nearLat'],
  });
export type ListRequestsQuery = z.infer<typeof ListRequestsQuery>;

export const LocateQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

export const CancelRequestBody = z.object({
  reason: z.string().trim().max(255).optional(),
});

// ------------------------------------------------------- assignments ------
export const UpdateAssignmentBody = z
  .object({
    action: z.enum(['START', 'PROGRESS', 'COMPLETE', 'RELEASE']),
    progressPct: z.coerce.number().int().min(0).max(100).optional(),
    hoursLogged: z.coerce.number().min(0).max(999).optional(),
    completionNotes: z.string().trim().max(500).optional(),
  })
  .refine(v => v.action !== 'COMPLETE' || v.hoursLogged != null, {
    message: 'Enter the hours you spent',
    path: ['hoursLogged'],
  });
export type UpdateAssignmentBody = z.infer<typeof UpdateAssignmentBody>;

export const AssignVolunteerBody = z.object({
  volunteerId: z.coerce.number().int().positive(),
});

// ---------------------------------------------------------- feedback ------
export const CreateFeedbackBody = z.object({
  rating: z.coerce.number().int().min(1, 'Choose a rating').max(5),
  comments: z.string().trim().max(1000).optional(),
  contactPermission: z.boolean().default(false),
});
export type CreateFeedbackBody = z.infer<typeof CreateFeedbackBody>;

// ------------------------------------------------------------- admin ------
export const ListUsersQuery = z.object({
  role: zRole.optional(),
  approvalStatus: z.enum(APPROVAL_STATUSES).optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

export const VolunteerApprovalBody = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
});

export const SetUserActiveBody = z.object({
  isActive: z.boolean(),
});

export const CreateDisasterBody = z.object({
  title: z.string().trim().min(3).max(120),
  type: z.string().trim().min(3).max(50),
  severity: z.enum(SEVERITIES),
  district,
  radiusKm: z.coerce.number().int().min(1).max(200).default(25),
  helplineNumber: z.string().trim().max(20).optional(),
  description: z.string().trim().max(500).optional(),
  // Calendar days in Kerala, YYYY-MM-DD; the server turns them into instants.
  startDate: z.string().date('Choose a valid start date'),
  endDate: z.string().date('Choose a valid end date').optional().nullable(),
}).refine(v => !v.endDate || v.endDate >= v.startDate, {
  message: 'The end date cannot be before the start date',
  path: ['endDate'],
});
export type CreateDisasterBody = z.infer<typeof CreateDisasterBody>;
export const UpdateDisasterBody = CreateDisasterBody;

// ------------------------------------------------------ camps & stock -----
export const CampBody = z
  .object({
    name: z.string().trim().min(3, 'Enter the camp name').max(120),
    address: z.string().trim().min(3, 'Enter the address').max(255),
    district,
    // Optional: without them the camp is placed at the district centre.
    latitude: latitude.optional().nullable(),
    longitude: longitude.optional().nullable(),
    capacity: z.coerce.number().int().min(1, 'Capacity must be at least 1').max(100_000),
    currentOccupancy: z.coerce.number().int().min(0, 'Cannot be negative').max(100_000),
    status: z.enum(CAMP_STATUSES),
    // A camp's line is often a landline (+91 484 260 1001), so not the mobile-only rule.
    contactPhone: z.string().trim()
      .regex(/^\+?\d[\d\s-]{5,18}$/, 'Enter a valid phone number')
      .optional().nullable(),
    disasterId: id.optional().nullable(),
  })
  .refine(v => bothOrNeither(v.latitude, v.longitude), {
    message: 'Enter both latitude and longitude, or neither',
    path: ['latitude'],
  })
  .refine(v => v.currentOccupancy <= v.capacity, {
    message: 'Occupancy cannot exceed capacity',
    path: ['currentOccupancy'],
  });
export type CampBody = z.infer<typeof CampBody>;

export const OccupancyBody = z.object({
  currentOccupancy: z.coerce.number().int().min(0, 'Cannot be negative').max(100_000),
});

export const ItemBody = z.object({
  name: z.string().trim().min(2, 'Enter the item name').max(80),
  unit: z.string().trim().min(1, 'Enter the unit, e.g. kg').max(20),
  category: z.enum(ITEM_CATEGORIES),
});
export type ItemBody = z.infer<typeof ItemBody>;

/** Add an item to the list a camp keeps, with the level below which it is short. */
export const StockLineBody = z.object({
  itemId: id,
  minQuantity: z.coerce.number().int().min(0, 'Cannot be negative').max(1_000_000),
});

export const MinQuantityBody = StockLineBody.pick({ minQuantity: true });

/**
 * RECEIVE and DISTRIBUTE move `quantity` in or out. COUNT records a physical
 * count: `quantity` is what is actually on the shelf, and the server writes
 * the difference to the ledger as an adjustment.
 */
export const StockChangeBody = z
  .object({
    itemId: id,
    action: z.enum(STOCK_ACTIONS),
    quantity: z.coerce.number({ invalid_type_error: 'Enter a quantity' }).int('Enter a whole number')
      .min(0, 'Cannot be negative').max(1_000_000, 'That quantity is too large'),
    note: z.string().trim().max(255).optional(),
  })
  .refine(v => v.action === 'COUNT' || v.quantity >= 1, {
    message: 'Enter a quantity of at least 1',
    path: ['quantity'],
  });
export type StockChangeBody = z.infer<typeof StockChangeBody>;

export const TransferBody = z.object({
  itemId: id,
  toCampId: id,
  quantity,
  note: z.string().trim().max(255).optional(),
});
export type TransferBody = z.infer<typeof TransferBody>;

// ---------------------------------------------------------- donations -----
const donationShape = {
  type: z.enum(DONATION_TYPES),
  // Rupees. No payment is taken here: money is recorded when it arrives.
  amount: z.coerce.number().positive('Enter an amount').max(10_000_000).optional(),
  itemId: id.optional(),
  quantity: quantity.optional(),
  campId: id.optional().nullable(),
  note: z.string().trim().max(500).optional(),
};

const shapeIsConsistent = (v: { type: string; amount?: number; itemId?: number; quantity?: number }) =>
  v.type === 'MONEY'
    ? v.amount != null && v.itemId == null && v.quantity == null
    : v.itemId != null && v.quantity != null && v.amount == null;

export const PledgeBody = z.object(donationShape).refine(shapeIsConsistent, {
  message: 'A money donation needs an amount; a supplies donation needs an item and a quantity',
  path: ['type'],
});
export type PledgeBody = z.infer<typeof PledgeBody>;

/** A donation handed over in person at a camp, recorded by an administrator. */
export const WalkInDonationBody = z
  .object({
    ...donationShape,
    donorName: z.string().trim().min(2, 'Enter who gave it').max(120),
    campId: id,
  })
  .refine(shapeIsConsistent, {
    message: 'A money donation needs an amount; a supplies donation needs an item and a quantity',
    path: ['type'],
  });
export type WalkInDonationBody = z.infer<typeof WalkInDonationBody>;

export const ReceiveDonationBody = z.object({
  campId: id,
  note: z.string().trim().max(255).optional(),
});

export const ListDonationsQuery = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  status: z.enum(DONATION_STATUSES).optional(),
  type: z.enum(DONATION_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// -------------------------------------------------------------- audit -----
export const AUDIT_GROUPS = [
  'auth', 'user', 'volunteer', 'request', 'assignment', 'feedback',
  'disaster', 'camp', 'inventory', 'item', 'donation',
] as const;

export const ListAuditQuery = z.object({
  group: z.enum(AUDIT_GROUPS).optional(),
  piiOnly: queryFlag.optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ------------------------------------------------------------ reports -----
export const REPORT_NAMES = [
  'request-summary', 'response-times', 'volunteer-performance',
  'district-summary', 'donations', 'inventory',
] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

/** Every report has the same shape, so one table and one CSV writer serve them all. */
export interface ReportDto {
  name: ReportName;
  title: string;
  description: string;
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, string | number | null>[];
  totals?: Record<string, string | number | null>;
}

// ------------------------------------------------- response envelopes -----
export interface ListEnvelope<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  counts: Record<string, number>;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    fieldErrors?: Record<string, string>;
  };
}

// ------------------------------------------------------------- DTOs -------
export interface UserDto {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  role: Role;
  district: string;
  isActive: boolean;
  approvalStatus?: ApprovalStatus;
  /** Saved home or base location, if the user has set one. */
  homeLocation?: { latitude: number; longitude: number; label: string | null } | null;
  createdAt: string;
}

export interface VolunteerStatsDto {
  approvalStatus: ApprovalStatus;
  serviceRadiusKm: number;
  hoursLogged: number;
  completedCount: number;
  ratingAvg: number | null;
  ratingCount: number;
  skills: string[];
}

export interface RequestDto {
  id: number;
  reference: string;
  categoryCode: CategoryCode;
  categoryName: string;
  urgency: Urgency;
  status: RequestStatus;
  description: string;
  locationText: string | null;
  district: string;
  peopleCount: number;
  source: string;
  submittedAt: string;
  completedAt: string | null;
  disasterTitle: string | null;
  distanceKm?: number | null;
  /** Whether the stored point is a device fix or the district centre. */
  locationSource: LocationSource;
  /**
   * The exact point. Present only once the viewer is entitled to see it, on
   * the same terms as the victim's name and phone: a GPS fix on an isolated
   * household is at least as identifying as a phone number.
   */
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  /** Present only once the viewer is entitled to see it. */
  victim?: { id: number; fullName: string; phone: string } | null;
  volunteer?: { id: number; fullName: string; phone: string; ratingAvg: number | null } | null;
  assignment?: {
    id: number;
    status: AssignmentStatus;
    progressPct: number;
    hoursLogged: number | null;
    completionNotes: string | null;
  } | null;
  hasFeedback?: boolean;
  /**
   * For a volunteer viewer: which of their skills help with this request.
   * Empty when none do; null for any other viewer.
   */
  skillMatch?: string[] | null;
  /** What the current viewer may do with this request. */
  permissions?: {
    canCancel: boolean;
    canClaim: boolean;
    canUpdateStatus: boolean;
    canLeaveFeedback: boolean;
  };
}

export interface StatusEventDto {
  id: number;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  /** Null where it would name the victim to someone not yet entitled to know. */
  actorName: string | null;
  actorRole: Role;
  reason: string | null;
  occurredAt: string;
}

export interface NotificationDto {
  id: number;
  type: string;
  title: string;
  body: string;
  targetUrl: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface CampDto {
  id: number;
  name: string;
  address: string;
  district: string;
  capacity: number;
  currentOccupancy: number;
  status: (typeof CAMP_STATUSES)[number];
  contactPhone: string | null;
  distanceKm?: number | null;
}

export interface DisasterDto {
  id: number;
  title: string;
  type: string;
  severity: (typeof SEVERITIES)[number];
  district: string;
  radiusKm: number;
  helplineNumber: string | null;
  description: string | null;
  startDate: string;
  endDate: string | null;
  /** Derived in SQL from the dates — never stored. */
  state: DisasterState;
}

export interface CategoryDto {
  id: number;
  code: CategoryCode;
  name: string;
  iconKey: string;
  colorKey: string;
}

export interface ReferenceDto {
  categories: CategoryDto[];
  districts: string[];
  skills: { id: number; code: string; name: string }[];
  activeDisaster: DisasterDto | null;
}

export interface LocateDto {
  district: string;
  distanceKm: number;
  inServiceArea: boolean;
}

/** Everything the administrator's live map draws, in one response. */
export interface OperationsMapDto {
  requests: {
    id: number;
    reference: string;
    categoryCode: CategoryCode;
    categoryName: string;
    urgency: Urgency;
    status: RequestStatus;
    peopleCount: number;
    locationText: string;
    district: string;
    latitude: number;
    longitude: number;
    locationSource: LocationSource;
    accuracyM: number | null;
    submittedAt: string;
    volunteerName: string | null;
  }[];
  camps: (CampDto & { latitude: number; longitude: number })[];
  disasters: { id: number; title: string; severity: string; latitude: number; longitude: number; radiusKm: number }[];
  generatedAt: string;
}
