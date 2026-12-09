import { appConfig } from '../config/app.config';
import { logger } from '../utils/logger';

const OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';

const BOS_EXTRACTION_SYSTEM_PROMPT = `You extract data from Indian "Bill of Supply" / tax invoice PDFs or scans (ADHRA AMRIT style rice dispatches).
The uploaded file is a copy of the same Bill of Supply issued by the seller — transcribe what is printed.

Return ONLY valid JSON:
{
  "document_number": string | null,
  "document_date_raw": string | null,
  "document_date_iso": string | null,
  "place_of_supply": string | null,
  "seller_name": string | null,
  "seller_address": string | null,
  "seller_gstin": string | null,
  "seller_pan": string | null,
  "buyer_name": string | null,
  "buyer_address": string | null,
  "buyer_gstin": string | null,
  "delivery_address": string | null,
  "invoice_value": number | null,
  "total_quantity_kg": number | null,
  "vehicle_number": string | null,
  "transporter_name": string | null,
  "line_items": [
    {
      "description": string | null,
      "hsn": string | null,
      "quantity": number | null,
      "quantity_unit": "KGS" | "PCS" | "unknown" | null,
      "rate": number | null,
      "amount": number | null
    }
  ] | null
}

Rules:
- document_number: Bill of Supply No / Invoice No (e.g. A/HR/B/26-27/292) — not e-way, not LR.
- document_date_iso: YYYY-MM-DD when inferable from printed date.
- invoice_value: final grand total / invoice amount in rupees (numeric, no commas).
- total_quantity_kg: sum of rice qty in kg if visible; null if only bags without kg.
- Do not invent values; use null when unreadable.
- Strip ₹ and commas from numbers.

GSTIN / PAN (critical — character-perfect):
- seller_gstin and buyer_gstin: exactly 15 characters as printed in the Supplier/Buyer GSTIN box.
  Format: 2 digits state code + 10-char PAN-like segment + 1 entity + Z + 1 checksum.
  Uppercase letters and digits only. No spaces. Do NOT guess missing characters.
- seller_pan: 10-char PAN from seller block if shown separately.
- Read GSTIN slowly: common OCR confusions to avoid — 0 vs O, 1 vs I vs l, 5 vs S, 8 vs B, 2 vs Z.
- Supplier GSTIN is under "From" / seller; buyer GSTIN under "To" / buyer — never swap them.
- If a GSTIN field is blurry, return null rather than a nearly-correct guess.`;

interface OpenAIChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

export interface BillOfSupplyLineExtraction {
  description: string | null;
  hsn: string | null;
  quantity: number | null;
  quantity_unit: 'KGS' | 'PCS' | 'unknown' | null;
  rate: number | null;
  amount: number | null;
}

export interface BillOfSupplyExtraction {
  document_number: string | null;
  document_date_raw: string | null;
  document_date_iso: string | null;
  place_of_supply: string | null;
  seller_name: string | null;
  seller_address: string | null;
  seller_gstin: string | null;
  seller_pan: string | null;
  buyer_name: string | null;
  buyer_address: string | null;
  buyer_gstin: string | null;
  delivery_address: string | null;
  invoice_value: number | null;
  total_quantity_kg: number | null;
  vehicle_number: string | null;
  transporter_name: string | null;
  line_items: BillOfSupplyLineExtraction[] | null;
}

function parseOptionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(/,/g, ''));
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

function parseExtractionJson(content: string): Record<string, unknown> | null {
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

function normalizeGstin(value: string | null): string | null {
  if (!value) return null;
  const g = value.replace(/\s/g, '').toUpperCase();
  return g.length >= 15 ? g.slice(0, 15) : g.length > 0 ? g : null;
}

function normalizeRaw(raw: Record<string, unknown>): BillOfSupplyExtraction {
  const lines = Array.isArray(raw.line_items)
    ? raw.line_items.map((row) => {
        const item = row as Record<string, unknown>;
        const unit = parseOptionalString(item.quantity_unit);
        const quantity_unit: BillOfSupplyLineExtraction['quantity_unit'] =
          unit === 'KGS' || unit === 'PCS' || unit === 'unknown'
            ? unit
            : unit
              ? 'unknown'
              : null;
        return {
          description: parseOptionalString(item.description),
          hsn: parseOptionalString(item.hsn),
          quantity: parseAmount(item.quantity),
          quantity_unit,
          rate: parseAmount(item.rate),
          amount: parseAmount(item.amount),
        };
      })
    : null;

  return {
    document_number: parseOptionalString(raw.document_number),
    document_date_raw: parseOptionalString(raw.document_date_raw),
    document_date_iso: parseOptionalString(raw.document_date_iso),
    place_of_supply: parseOptionalString(raw.place_of_supply),
    seller_name: parseOptionalString(raw.seller_name),
    seller_address: parseOptionalString(raw.seller_address),
    seller_gstin: normalizeGstin(parseOptionalString(raw.seller_gstin)),
    seller_pan: parseOptionalString(raw.seller_pan),
    buyer_name: parseOptionalString(raw.buyer_name),
    buyer_address: parseOptionalString(raw.buyer_address),
    buyer_gstin: normalizeGstin(parseOptionalString(raw.buyer_gstin)),
    delivery_address: parseOptionalString(raw.delivery_address),
    invoice_value: parseAmount(raw.invoice_value),
    total_quantity_kg: parseAmount(raw.total_quantity_kg),
    vehicle_number: parseOptionalString(raw.vehicle_number),
    transporter_name: parseOptionalString(raw.transporter_name),
    line_items: lines,
  };
}

function fileToDataUrl(mimeType: string, buffer: Buffer): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/** Optional system BoS values — use only to disambiguate hard-to-read glyphs, not to invent. */
export interface BillOfSupplyExtractionHints {
  seller_gstin?: string;
  buyer_gstin?: string;
  document_number?: string;
}

function buildExtractionUserText(
  isPdf: boolean,
  hints?: BillOfSupplyExtractionHints
): string {
  const lines = [
    isPdf
      ? 'Extract Bill of Supply fields from this PDF (first page if multi-page). Pay extra attention to GSTIN fields — transcribe each character exactly as printed.'
      : 'Extract Bill of Supply fields from this document image. Pay extra attention to GSTIN fields — transcribe each character exactly as printed.',
  ];
  if (hints?.seller_gstin || hints?.buyer_gstin || hints?.document_number) {
    lines.push(
      'Reference for THIS dispatch (use only when a character on the scan is ambiguous — still return what is printed; if printed text clearly differs, trust the document):'
    );
    if (hints.document_number) {
      lines.push(`- Bill of Supply number: ${hints.document_number}`);
    }
    if (hints.seller_gstin) {
      lines.push(`- Seller GSTIN: ${hints.seller_gstin}`);
    }
    if (hints.buyer_gstin) {
      lines.push(`- Buyer GSTIN: ${hints.buyer_gstin}`);
    }
  }
  return lines.join('\n');
}

export const RECEIVING_DOC_VISION_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'application/pdf',
] as const;

export async function extractBillOfSupplyFromDocument(
  buffer: Buffer,
  mimeType: string,
  hints?: BillOfSupplyExtractionHints
): Promise<BillOfSupplyExtraction> {
  const { apiKey, receivingDocExtractionEnabled, receivingDocModel } = appConfig.openai;

  if (!receivingDocExtractionEnabled || !apiKey) {
    throw new Error('Receiving document extraction is not configured');
  }

  if (!RECEIVING_DOC_VISION_MIME_TYPES.includes(mimeType as (typeof RECEIVING_DOC_VISION_MIME_TYPES)[number])) {
    throw new Error('Unsupported file type for Bill of Supply OCR');
  }

  const dataUrl = fileToDataUrl(mimeType, buffer);
  const isPdf = mimeType === 'application/pdf';

  const requestBody: Record<string, unknown> = {
    model: receivingDocModel,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: BOS_EXTRACTION_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: buildExtractionUserText(isPdf, hints),
          },
          {
            type: 'image_url',
            image_url: { url: dataUrl, detail: 'high' },
          },
        ],
      },
    ],
    temperature: 0,
    max_tokens: 2048,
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
    logger.warn('Bill of Supply extraction OpenAI request failed', {
      status: response.status,
      body: errorBody.slice(0, 500),
    });
    throw new Error('Failed to extract Bill of Supply from document');
  }

  const data = (await response.json()) as OpenAIChatCompletionResponse;
  const content = data.choices?.[0]?.message?.content?.trim() ?? '';
  const raw = parseExtractionJson(content);
  if (!raw) {
    throw new Error('Failed to parse Bill of Supply extraction');
  }

  return normalizeRaw(raw);
}

export const billOfSupplyExtractionService = {
  extractBillOfSupplyFromDocument,
};