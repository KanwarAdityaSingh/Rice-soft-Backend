export const DEBIT_NOTE_TYPES = ['coupon', 'other'] as const;
export type DebitNoteType = (typeof DEBIT_NOTE_TYPES)[number];

export const DEBIT_NOTE_STATUSES = ['draft', 'posted', 'cancelled'] as const;
export type DebitNoteStatus = (typeof DEBIT_NOTE_STATUSES)[number];

export const DEBIT_NOTE_SOURCE_DISTRIBUTOR_COUPON = 'distributor_coupon_redemption';

export const DEBIT_NOTE_COUPON_REDEMPTION_REASON = 'Coupon redemption';

export const DEBIT_NOTE_TYPE_LABELS: Record<DebitNoteType, string> = {
  coupon: 'Coupon redemption',
  other: 'Other',
};

export const DEBIT_NOTE_STATUS_LABELS: Record<DebitNoteStatus, string> = {
  draft: 'Draft',
  posted: 'Posted',
  cancelled: 'Cancelled',
};

export const DEBIT_NOTE_COUPON_LINE_DESCRIPTION = 'Coupon redemption';