/**
 * Import REAL diagnostic-centre test price ranges into DiagnosticTestPrice.
 *
 * Usage:
 *   npx tsx scripts/import-test-prices.ts <path-to-csv>
 *
 * CSV columns (first row = header):
 *   code,nameEn,nameBn,aliases,department,minPriceBdt,maxPriceBdt,sourceName
 *
 * - aliases are separated by "|" (e.g. "cbc|complete blood count").
 * - sourceName is REQUIRED: name of the real diagnostic centre price list.
 * - Rows with missing/invalid fields are rejected and reported; nothing is guessed.
 * - Existing rows with the same code are updated (upsert).
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvLocal() {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells.map((c) => c.trim());
}

async function main() {
  const csvPath = process.argv[2];
  if (!csvPath) {
    console.error("Usage: npx tsx scripts/import-test-prices.ts <path-to-csv>");
    process.exit(1);
  }
  const fullPath = resolve(process.cwd(), csvPath);
  if (!existsSync(fullPath)) {
    console.error(`CSV not found: ${fullPath}`);
    process.exit(1);
  }
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set (env or .env.local).");
    process.exit(1);
  }

  const { PrismaClient } = await import("@prisma/client");
  const { validatePriceRowInput } = await import("../src/lib/test-jachai/server");
  const prisma = new PrismaClient();

  const lines = readFileSync(fullPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.length < 2) {
    console.error("CSV must contain a header row and at least one data row.");
    process.exit(1);
  }
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const expected = ["code", "nameen", "namebn", "aliases", "department", "minpricebdt", "maxpricebdt", "sourcename"];
  for (const col of expected) {
    if (!header.includes(col)) {
      console.error(`Missing CSV column: ${col}. Expected header: ${expected.join(",")}`);
      process.exit(1);
    }
  }
  const idx = (name: string) => header.indexOf(name);

  let imported = 0;
  const rejected: Array<{ line: number; reason: string }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const get = (name: string) => cells[idx(name)] ?? "";
    try {
      const input = validatePriceRowInput({
        code: get("code"),
        nameEn: get("nameen"),
        nameBn: get("namebn") || null,
        aliases: get("aliases") ? get("aliases").split("|").map((a) => a.trim()).filter(Boolean) : [],
        department: get("department") || null,
        minPriceBdt: Number(get("minpricebdt")),
        maxPriceBdt: Number(get("maxpricebdt")),
        sourceName: get("sourcename"),
      });
      await prisma.diagnosticTestPrice.upsert({
        where: { code: input.code },
        update: {
          nameEn: input.nameEn,
          nameBn: input.nameBn ?? null,
          aliases: input.aliases ?? [],
          department: input.department ?? null,
          minPriceBdt: input.minPriceBdt,
          maxPriceBdt: input.maxPriceBdt,
          sourceName: input.sourceName,
          isActive: true,
          isVerified: true,
        },
        create: {
          code: input.code,
          nameEn: input.nameEn,
          nameBn: input.nameBn ?? null,
          aliases: input.aliases ?? [],
          department: input.department ?? null,
          minPriceBdt: input.minPriceBdt,
          maxPriceBdt: input.maxPriceBdt,
          sourceName: input.sourceName,
          isActive: true,
          isVerified: true,
        },
      });
      imported++;
    } catch (err: any) {
      rejected.push({ line: i + 1, reason: err?.message || String(err) });
    }
  }

  await prisma.$disconnect();
  console.log(`Imported ${imported} price row(s). Rejected ${rejected.length}.`);
  for (const item of rejected) console.error(`  line ${item.line}: ${item.reason}`);
  if (rejected.length > 0) process.exitCode = 2;
}

main().catch((err) => {
  console.error("Import failed:", err?.message || err);
  process.exit(1);
});
