-- Non-basmati rice codes and products use the same processing variants as basmati
-- (raw_basmati, steam_basmati, white_sella, golden_sella).

DELETE FROM rice_code_variants rcv
USING rice_codes rc
WHERE rc.rice_code_id = rcv.rice_code_id
  AND rc.category = 'non_basmati'
  AND rcv.variant::text IN ('non_basmati', 'parboiled', 'raw');

INSERT INTO rice_code_variants (rice_code_id, variant)
SELECT rc.rice_code_id, v.variant::rice_type_enum
FROM rice_codes rc
CROSS JOIN (
    VALUES
        ('raw_basmati'),
        ('steam_basmati'),
        ('white_sella'),
        ('golden_sella')
) AS v(variant)
WHERE rc.category = 'non_basmati'
ON CONFLICT (rice_code_id, variant) DO NOTHING;

UPDATE products
SET
  rice_variant = CASE rice_variant::text
    WHEN 'non_basmati' THEN 'raw_basmati'::rice_type_enum
    WHEN 'parboiled' THEN 'white_sella'::rice_type_enum
    WHEN 'raw' THEN 'raw_basmati'::rice_type_enum
    ELSE rice_variant
  END,
  rice_type = CASE rice_type::text
    WHEN 'non_basmati' THEN 'raw_basmati'::rice_type_enum
    WHEN 'parboiled' THEN 'white_sella'::rice_type_enum
    WHEN 'raw' THEN 'raw_basmati'::rice_type_enum
    ELSE rice_type
  END
WHERE rice_category = 'non_basmati'
  AND rice_variant::text IN ('non_basmati', 'parboiled', 'raw');
