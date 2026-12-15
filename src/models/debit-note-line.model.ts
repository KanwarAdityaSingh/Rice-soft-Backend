export type DebitNoteLineKind = 'coupon' | 'goods';

export interface DebitNoteLine {
  id: string;
  debit_note_id: string;
  line_kind: DebitNoteLineKind;
  description: string | null;
  coupon_id: string | null;
  redemption_id: string | null;
  serial_number: string | null;
  code: string | null;
  invoice_dispatch_line_id: string | null;
  product_id: string | null;
  product_alias: string | null;
  brand: string | null;
  hsn_code: string | null;
  quantity: number | null;
  rate: number | null;
  gst_percent: number | null;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  final_amount: number;
  created_at: Date;
  updated_at: Date;
}

export interface CreateDebitNoteLineDTO {
  debit_note_id: string;
  line_kind: DebitNoteLineKind;
  description?: string | null;
  coupon_id?: string | null;
  redemption_id?: string | null;
  serial_number?: string | null;
  code?: string | null;
  invoice_dispatch_line_id?: string | null;
  product_id?: string | null;
  product_alias?: string | null;
  brand?: string | null;
  hsn_code?: string | null;
  quantity?: number | null;
  rate?: number | null;
  gst_percent?: number | null;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  final_amount: number;
}