-- Singleton disclaimer / terms shown on the rate (price) list.

CREATE TABLE IF NOT EXISTS rate_list_terms_and_conditions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scope VARCHAR(32) NOT NULL DEFAULT 'default',
  content TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT rate_list_terms_scope_unique UNIQUE (scope)
);

DROP TRIGGER IF EXISTS update_rate_list_terms_and_conditions_updated_at ON rate_list_terms_and_conditions;
CREATE TRIGGER update_rate_list_terms_and_conditions_updated_at
  BEFORE UPDATE ON rate_list_terms_and_conditions
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE rate_list_terms_and_conditions IS
  'Legal / disclaimer text for the product rate list (single default row via scope=default)';

INSERT INTO rate_list_terms_and_conditions (scope, content)
VALUES (
  'default',
  E'Rates are the latest selling prices (Rs./kg) on record and may change with demand and supply.\nAdhra Amrit Agro Products LLP reserves the right to revise rates at any time.\nPrices are Ex-Factory unless otherwise agreed. Taxes / freight extra as applicable.'
)
ON CONFLICT (scope) DO NOTHING;
