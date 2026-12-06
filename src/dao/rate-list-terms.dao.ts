import { db } from '../database/connection';
import { RateListTerms } from '../models/rate-list-terms.model';
import { logger } from '../utils/logger';

const DEFAULT_SCOPE = 'default';

const SELECT_COLUMNS = `
  id, scope, content, created_at, updated_at, updated_by
`;

export class RateListTermsDAO {
  async getDefault(): Promise<RateListTerms | null> {
    const result = await db.query<RateListTerms>(
      `SELECT ${SELECT_COLUMNS}
       FROM rate_list_terms_and_conditions
       WHERE scope = $1
       LIMIT 1`,
      [DEFAULT_SCOPE]
    );
    return result.rows[0] ?? null;
  }

  async updateDefault(content: string, updatedBy?: string | null): Promise<RateListTerms> {
    const result = await db.query<RateListTerms>(
      `UPDATE rate_list_terms_and_conditions
       SET content = $1,
           updated_by = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE scope = $3
       RETURNING ${SELECT_COLUMNS}`,
      [content, updatedBy ?? null, DEFAULT_SCOPE]
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Rate list terms row missing after update');
    }
    logger.info('Rate list terms updated', { id: row.id, updated_by: updatedBy ?? null });
    return row;
  }
}

export const rateListTermsDAO = new RateListTermsDAO();
