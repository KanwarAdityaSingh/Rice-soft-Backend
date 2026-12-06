/**
 * Store inward_slip_passes.date on lots (TIMESTAMPTZ column) without shifting the calendar day
 * when serialized to ISO (UTC midnight for that date).
 */
export function inwardSlipPassDateForLot(ispDate: Date | string): Date {
  if (typeof ispDate === 'string') {
    const ymd = ispDate.slice(0, 10);
    return new Date(`${ymd}T00:00:00.000Z`);
  }
  const ymd = ispDate.toISOString().slice(0, 10);
  return new Date(`${ymd}T00:00:00.000Z`);
}
