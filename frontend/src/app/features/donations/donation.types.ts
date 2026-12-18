/** The shapes the donation endpoints return, shared by the donor and admin screens. */

export interface Donation {
  id: number;
  reference: string;
  type: 'MONEY' | 'MATERIAL';
  status: 'PLEDGED' | 'RECEIVED' | 'CANCELLED';
  amount: number | null;
  itemId: number | null;
  itemName: string | null;
  unit: string | null;
  quantity: number | null;
  /** "₹25,000" or "100 kg Rice". */
  description: string;
  campId: number | null;
  campName: string | null;
  disasterTitle: string | null;
  note: string | null;
  donorName: string | null;
  walkIn: boolean;
  pledgedAt: string;
  receivedAt: string | null;
  receivedByName: string | null;
  cancelledAt: string | null;
  canCancel: boolean;
  canReceive: boolean;
}

export interface TrackingStep { label: string; detail: string | null; at: string | null; done: boolean; }

export interface CampNeed {
  campId: number; campName: string; district: string;
  itemId: number; itemName: string; unit: string; category: string;
  quantity: number; minQuantity: number; shortfall: number; pledged: number;
}

export interface DonationSummary {
  moneyPledged: number;
  moneyReceived: number;
  donors: number;
  donations: number;
  suppliesReceived: { name: string; unit: string; quantity: number; camps: number }[];
}

export interface CatalogueItem { id: number; name: string; unit: string; category: string; }
export interface CampOption { id: number; name: string; district: string; status: string; }
