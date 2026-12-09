# Lot serial reconcile (Excel → database)

Use this when the **LOT NO REQUIRED** column in the lot export sheet is the authoritative global order (`inward_slip_lots.serial_number`), and the **EXTRA LOT DELETE** sheet lists rows to remove.

**Never run apply steps against production until validated on a prod mirror locally.**

## 1. Mirror production locally (read-only on prod)

Prod is only read via `pg_dump` inside the cluster. No writes on prod.

```bash
./scripts/sync-local-from-prod.sh
```

This **replaces** your normal local database (`DB_NAME` in `.env`, e.g. `rice_soft_db`) with a full prod copy. Prod is never written to.

If `dropdb` fails (you are not the DB owner), run once with the owning role, e.g. `LOCAL_DB_OWNER=srijan npm run sync:prod-mirror`.

Refresh anytime: `npm run sync:prod-mirror`

Verify:

```bash
npx ts-node src/scripts/check-db-lot-count.ts
```

Example counts (prod snapshot Dec 2026): `inward_slip_lots` 113, `lot_inventory` 113, `kaantas` 108, `batch_lot_usage` 3, `saudas` 114.

## 2. What the Excel file means

Sheet **lots-export-…** (main):

| Column | Meaning |
|--------|---------|
| **LOT NO REQUIRED** | Target `serial_number` (1…89, contiguous except known gaps) |
| **S. No.** | Current `serial_number` in DB at export time |
| **Lot Number** | Stable key: `LOT-KAANTA-{uuid}` (matches `kaantas.kaanta_id` suffix) |

Sheet **EXTRA LOT DELETE**: lots to remove from the system entirely.

Example file `lots-export-2026-10-17 (1).xls`:

- **89** rows on the required sheet (all present in prod).
- **75** of those need **serial renumber** (LOT NO REQUIRED ≠ S. No.).
- **5** lots on EXTRA LOT DELETE (also appear as “not on required sheet”).
- **19** additional lots in prod (**serial 95–113**) created **after** the sheet was built — not on required or delete tabs; decide whether to keep (renumber 90+) or drop.

## 3. Prod inspection summary (read-only, Dec 2026)

| Metric | Value |
|--------|------|
| Total lots | 113 |
| Required sheet lots in prod | 89 / 89 |
| Serial mismatches vs LOT NO REQUIRED | 75 |
| Extra in prod (not on required sheet) | 24 (= 5 delete + 19 newer) |

### Delete blockers (EXTRA LOT DELETE)

| serial | lot_number (suffix) | batch_used | sales/dispatch |
|--------|---------------------|------------|----------------|
| 12 | …0dc38df2… | no | no |
| **14** | …0b835846… | **yes (BATCH-001, 400 kg)** | no |
| 18–20 | … | no | no |

**Lot at serial 14 cannot be deleted** until batch usage is resolved (cancel/adjust batch, or business accepts keeping that lot).

### Why normal API delete won’t work

- `DELETE /lots/:id` only allows deleting the **global serial tip** (max `serial_number`).
- Delete-sheet rows are **not** at the tip.
- This reconcile needs a **one-off admin transaction** (or import-apply job), not the public lot delete endpoint.

## 4. Recommended apply order (local mirror first)

Run in a **single transaction** on your synced local DB (`rice_soft_db`):

### Phase A — Free unique `serial_number`

```sql
-- Example: shift all serials out of the way (pick offset > max serial)
UPDATE inward_slip_lots SET serial_number = serial_number + 100000;
```

### Phase B — Delete EXTRA LOT DELETE rows

For each lot on the delete sheet (skip or fix serial **14** if batch still references it):

1. Resolve `lot_id` by `lot_number`.
2. If kaanta-linked: delete `kaantas` row (or delete lot and orphan rules — prefer delete kaanta first if `LOT-KAANTA-*` matches `KAANTA-*`).
3. `DELETE FROM inward_slip_lots WHERE id = …` (cascades `lot_inventory` / audit per FK rules).
4. Recalc `saudaDAO.recalculateReceivedWeight` for affected saudas.

### Phase C — Assign target serials for the 89 required rows

From Excel, for each `lot_number` set `serial_number = LOT NO REQUIRED` (1…89).

### Phase D — Remaining lots (e.g. serial 95–113 today)

If you **keep** the 19 post-sheet lots, assign **90…108** (or append after 89). If you **remove** them, same as Phase B (check batch/sales/dispatch first).

### Phase E — Verify

```sql
SELECT serial_number, lot_number
FROM inward_slip_lots
ORDER BY serial_number;
-- Should match LOT NO REQUIRED column for all 89 required lot_numbers
SELECT COUNT(*) FROM inward_slip_lots;  -- 89 + kept extras
```

## 5. Production

1. Complete dry-run on synced local `rice_soft_db`.
2. Export preview diff (counts, blockers, serial map).
3. Apply during a maintenance window using the **same SQL/service**, backed up.
4. Use **SELECT-only** access for inspection (`rice-db-query "SELECT …"`). There is no separate read-only DB role in cluster today; do not use `rice-db` for experiments.

## 6. Product API (implemented)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/lots/export` | `.xlsx` with main sheet + empty **EXTRA LOT DELETE** tab |
| `POST` | `/api/v1/lots/import/preview` | `multipart/form-data` field `file` → diff summary + `preview_token` |
| `POST` | `/api/v1/lots/import/apply` | JSON `{ preview_token, extra_lots_policy?, skip_blocked_deletes? }` |

Frontend: **Purchases → Lots** → **Export Excel** / **Import order**.