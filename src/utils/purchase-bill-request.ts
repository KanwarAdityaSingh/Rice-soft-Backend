import { AuthRequest } from '../middleware/auth.middleware';
import { ValidationError } from './errors';

/** Parse sauda_ids from multipart (JSON array string, comma-separated, or repeated field). */
export function parseSaudaIdsFromMultipart(body: Record<string, unknown>): string[] {
  const raw = body.sauda_ids;
  if (raw === undefined || raw === null || raw === '') {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw.map((id) => String(id).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.map((id) => String(id).trim()).filter(Boolean);
        }
      } catch {
        throw new ValidationError('sauda_ids must be a JSON array of UUIDs');
      }
    }
    return trimmed
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
  }
  throw new ValidationError('Invalid sauda_ids format');
}

export function purchaseBillExtractBodyFromRequest(req: AuthRequest): {
  inward_slip_pass_id?: string;
  party_name?: string;
  vehicle_id?: string;
  transporter_id?: string;
  sauda_ids: string[];
} {
  const body = req.body as Record<string, unknown>;
  const sauda_ids = parseSaudaIdsFromMultipart(body);

  return {
    inward_slip_pass_id: body.inward_slip_pass_id
      ? String(body.inward_slip_pass_id).trim()
      : undefined,
    party_name: body.party_name != null ? String(body.party_name) : undefined,
    vehicle_id: body.vehicle_id ? String(body.vehicle_id).trim() : undefined,
    transporter_id: body.transporter_id ? String(body.transporter_id).trim() : undefined,
    sauda_ids,
  };
}