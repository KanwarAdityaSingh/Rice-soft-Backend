/**
 * Invoice-dispatch document policy, keyed off MastersIndia pincode distance.
 *
 * Preferred document (warning / overdue flags only — does NOT block create):
 *   Under 100 km → receiving (POD). 100 km+ → bilti / LR.
 *
 * After 3 calendar days from dispatch_date (IST), missing preferred / either
 * document sets is_overdue for UI, but creating the next invoice is always
 * allowed. Upload either receiving or bilti/LR to clear overdue flags.
 */
export const DISPATCH_DISTANCE_KM_THRESHOLD = 100;
export const DISPATCH_DOCUMENT_GRACE_DAYS = 3;

export type DispatchDistanceBand = 'under_100' | 'over_100' | 'unknown';
export type DispatchRequiredDocument = 'receiving_doc' | 'bilti';
