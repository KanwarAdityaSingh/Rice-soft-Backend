import { rateListTermsDAO } from '../dao/rate-list-terms.dao';
import {
  RateListTerms,
  RateListTermsResponse,
  UpdateRateListTermsDTO,
} from '../models/rate-list-terms.model';
import { NotFoundError } from '../utils/errors';

export function toRateListTermsResponse(row: RateListTerms): RateListTermsResponse {
  return {
    id: row.id,
    content: row.content,
    updated_at: row.updated_at.toISOString(),
    updated_by: row.updated_by,
  };
}

export class RateListTermsService {
  async getDefault(): Promise<RateListTerms> {
    const row = await rateListTermsDAO.getDefault();
    if (!row) {
      throw new NotFoundError('Rate list terms and conditions are not configured');
    }
    return row;
  }

  async updateDefault(data: UpdateRateListTermsDTO): Promise<RateListTerms> {
    await this.getDefault();
    return rateListTermsDAO.updateDefault(data.content.trim(), data.updated_by ?? null);
  }
}

export const rateListTermsService = new RateListTermsService();
