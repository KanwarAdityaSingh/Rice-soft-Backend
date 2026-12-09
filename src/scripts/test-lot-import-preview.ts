import fs from 'fs';
import dotenv from 'dotenv';
import { lotImportService } from '../services/lot-import/lot-import.service';

dotenv.config({ override: true });

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    console.error('Usage: ts-node src/scripts/test-lot-import-preview.ts <workbook-path>');
    process.exit(1);
  }
  const buffer = fs.readFileSync(path);
  const preview = await lotImportService.previewFromBuffer(buffer);
  console.log(JSON.stringify({ summary: preview.summary, can_apply: preview.can_apply }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});