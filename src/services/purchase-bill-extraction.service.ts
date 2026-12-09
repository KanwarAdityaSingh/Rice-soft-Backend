import { appConfig } from '../config/app.config';
import { logger } from '../utils/logger';

const OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';

const PURCHASE_BILL_EXTRACTION_SYSTEM_PROMPT = `You extract data from Indian rice purchase bills and tax invoices (printed, computer-generated, or handwritten).
Layouts vary by mill — GST "Bill of Supply", "Tax Invoice", or traditional bill books (e.g. Lunawat-style).

Return ONLY valid JSON with this exact shape (use null for any field you cannot read confidently):
{
  "bill_number": string | null,
  "bill_date_raw": string | null,
  "bill_date_iso": string | null,
  "seller_name": string | null,
  "purchaser_name": string | null,
  "purchaser_address": string | null,
  "purchaser_gstin": string | null,
  "vehicle_number": string | null,
  "transporter_name": string | null,
  "primary_line": {
    "description": string | null,
    "rate": number | null,
    "rate_unit": "per_quintal" | "per_kg" | "per_bag" | "unknown" | null,
    "quantity_quintals": number | null
  } | null,
  "labels_seen": {
    "bill_number": string | null,
    "date": string | null,
    "vehicle": string | null,
    "transporter": string | null
  }
}

Field mapping:
- bill_number: Bill No / Invoice No / Invoice Number — NOT e-way bill, NOT GR/LR/bilty number, NOT GSTIN.
- bill_date_raw: date exactly as printed (e.g. "11/11/25", "4-Dec-26").
- bill_date_iso: same date as YYYY-MM-DD when you can infer century (20xx for 2-digit years on recent bills); null if unsure.
- seller_name: company on letterhead / issuer of the invoice (supplier / seller). NOT the buyer.
- purchaser_name: Buyer / Billed To / Consignee / "Name of Purchaser" / M/s. buyer block — who receives the goods.
- purchaser_address: full buyer/consignee address (combine lines with commas into one string), NOT seller address.
- purchaser_gstin: buyer GSTIN if printed (15-char), else null.
- vehicle_number: Truck No / Motor Vehicle No / Vehicle No — registration as printed.
- transporter_name: Dispatched through / Transport / Transport Name — logistics company, not broker unless only broker is shown.
- primary_line: main rice line item (largest amount or clearly rice). rate is numeric only (no ₹/commas).
  rate_unit: "per_quintal" when column says QTL/Qtl/quintal or typical ₹/qtl; "per_kg" if per kg; "per_bag" if per bag; else "unknown".
  quantity_quintals: billed quantity in quintals when visible or derivable (e.g. 399.600 QTL, or kg/100).

Rules:
- Do not invent values. Use null when unreadable.
- Do not verify or judge correctness — only transcribe.
- Strip commas and currency symbols from numbers.`;

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
    };
  }>;
}

export type PurchaseBillRateUnit = 'per_quintal' | 'per_kg' | 'per_bag' | 'unknown';

export interface PurchaseBillPrimaryLine {
  description: string | null;
  rate: number | null;
  rate_unit: PurchaseBillRateUnit | null;
  quantity_quintals: number | null;
}

export interface PurchaseBillExtraction {
  bill_number: string | null;
  bill_date_raw: string | null;
  bill_date_iso: string | null;
  seller_name: string | null;
  purchaser_name: string | null;
  purchaser_address: string | null;
  purchaser_gstin: string | null;
  vehicle_number: string | null;
  transporter_name: string | null;
  primary_line: PurchaseBillPrimaryLine | null;
  labels_seen: {
    bill_number: string | null;
    date: string | null;
    vehicle: string | null;
    transporter: string | null;
  };
}

interface RawPurchaseBillExtraction {
  bill_number?: string | null;
  bill_date_raw?: string | null;
  bill_date_iso?: string | null;
  seller_name?: string | null;
  purchaser_name?: string | null;
  purchaser_address?: string | null;
  purchaser_gstin?: string | null;
  vehicle_number?: string | null;
  transporter_name?: string | null;
  primary_line?: {
    description?: string | null;
    rate?: number | null;
    rate_unit?: string | null;
    quantity_quintals?: number | null;
  } | null;
  labels_seen?: {
    bill_number?: string | null;
    date?: string | null;
    vehicle?: string | null;
    transporter?: string | null;
  };
}

const RATE_UNITS: PurchaseBillRateUnit[] = ['per_quintal', 'per_kg', 'per_bag', 'unknown'];

function parseOptionalString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

function parseRate(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(/,/g, ''));
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  return Math.round(num * 100) / 100;
}

function parseRateUnit(value: unknown): PurchaseBillRateUnit | null {
  const str = parseOptionalString(value);
  if (!str) {
    return null;
  }
  return RATE_UNITS.includes(str as PurchaseBillRateUnit) ? (str as PurchaseBillRateUnit) : 'unknown';
}

function parseExtractionJson(content: string): RawPurchaseBillExtraction | null {
  try {
    return JSON.parse(content) as RawPurchaseBillExtraction;
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) {
      return null;
    }
    try {
      return JSON.parse(match[0]) as RawPurchaseBillExtraction;
    } catch {
      return null;
    }
  }
}

function normalizeGstin(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const g = value.replace(/\s/g, '').toUpperCase();
  return g.length >= 15 ? g.slice(0, 15) : g.length > 0 ? g : null;
}

function normalizeRawToExtraction(raw: RawPurchaseBillExtraction): PurchaseBillExtraction {
  const primary = raw.primary_line;
  const labels = raw.labels_seen ?? {};

  return {
    bill_number: parseOptionalString(raw.bill_number),
    bill_date_raw: parseOptionalString(raw.bill_date_raw),
    bill_date_iso: parseOptionalString(raw.bill_date_iso),
    seller_name: parseOptionalString(raw.seller_name),
    purchaser_name: parseOptionalString(raw.purchaser_name),
    purchaser_address: parseOptionalString(raw.purchaser_address),
    purchaser_gstin: normalizeGstin(parseOptionalString(raw.purchaser_gstin)),
    vehicle_number: parseOptionalString(raw.vehicle_number),
    transporter_name: parseOptionalString(raw.transporter_name),
    primary_line: primary
      ? {
          description: parseOptionalString(primary.description),
          rate: parseRate(primary.rate),
          rate_unit: parseRateUnit(primary.rate_unit),
          quantity_quintals: parseRate(primary.quantity_quintals),
        }
      : null,
    labels_seen: {
      bill_number: parseOptionalString(labels.bill_number),
      date: parseOptionalString(labels.date),
      vehicle: parseOptionalString(labels.vehicle),
      transporter: parseOptionalString(labels.transporter),
    },
  };
}

function imageMimeToDataUrl(mimeType: string, buffer: Buffer): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

export interface PurchaseBillPrefill {
  bill_number: string | null;
  bill_date: string | null;
}

export function buildPurchaseBillPrefill(extraction: PurchaseBillExtraction): PurchaseBillPrefill {
  return {
    bill_number: extraction.bill_number,
    bill_date: extraction.bill_date_iso,
  };
}

export async function extractPurchaseBillFromImage(
  imageBuffer: Buffer,
  mimeType: string
): Promise<PurchaseBillExtraction> {
  const { apiKey, purchaseBillModel, purchaseBillExtractionEnabled } = appConfig.openai;

  if (!purchaseBillExtractionEnabled || !apiKey) {
    throw new Error('Purchase bill extraction is not configured');
  }

  const dataUrl = imageMimeToDataUrl(mimeType, imageBuffer);

  const requestBody: Record<string, unknown> = {
    model: purchaseBillModel,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: PURCHASE_BILL_EXTRACTION_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'Extract purchase bill fields from this document image.',
          },
          {
            type: 'image_url',
            image_url: { url: dataUrl, detail: 'high' },
          },
        ],
      },
    ],
    temperature: 0,
    max_tokens: 512,
  };

  const response = await fetch(OPENAI_CHAT_COMPLETIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    logger.warn('Purchase bill extraction OpenAI request failed', {
      status: response.status,
      body: errorBody.slice(0, 500),
    });
    throw new Error('Failed to extract data from purchase bill image');
  }

  const data = (await response.json()) as OpenAIChatCompletionResponse;
  const content = data.choices?.[0]?.message?.content?.trim() ?? '';
  const raw = parseExtractionJson(content);

  if (!raw) {
    logger.warn('Purchase bill extraction returned invalid JSON', {
      content: content.slice(0, 500),
    });
    throw new Error('Failed to parse extracted purchase bill data');
  }

  const extraction = normalizeRawToExtraction(raw);

  logger.info('Purchase bill extraction completed', {
    billNumberExtracted: !!extraction.bill_number,
    billDateExtracted: !!extraction.bill_date_iso,
    sellerExtracted: !!extraction.seller_name,
    purchaserExtracted: !!extraction.purchaser_name,
    purchaserAddressExtracted: !!extraction.purchaser_address,
  });

  return extraction;
}

export const purchaseBillExtractionService = {
  extractPurchaseBillFromImage,
  buildPurchaseBillPrefill,
};