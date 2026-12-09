import dotenv from 'dotenv';
import { Pool } from 'pg';

// Prefer .env over a stale DB_NAME exported in the shell (common when switching prod mirror).
dotenv.config({ override: true });

async function main(): Promise<void> {
  const database = process.env.DB_NAME ?? 'rice_soft_db';
  const pool = new Pool({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT ?? '5432', 10),
    database,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  const [lots, kaantas, lotInv, batchUsage, saudas] = await Promise.all([
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM inward_slip_lots'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM kaantas'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM lot_inventory'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM batch_lot_usage'),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM saudas'),
  ]);
  console.log(
    JSON.stringify({
      database,
      inward_slip_lots: lots.rows[0]?.count,
      kaantas: kaantas.rows[0]?.count,
      lot_inventory: lotInv.rows[0]?.count,
      batch_lot_usage: batchUsage.rows[0]?.count,
      saudas: saudas.rows[0]?.count,
    })
  );
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});