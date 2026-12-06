export interface RateListTerms {
  id: string;
  scope: string;
  content: string;
  created_at: Date;
  updated_at: Date;
  updated_by: string | null;
}

export interface RateListTermsResponse {
  id: string;
  content: string;
  updated_at: string;
  updated_by: string | null;
}

export interface UpdateRateListTermsDTO {
  content: string;
  updated_by?: string;
}
