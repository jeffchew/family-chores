// Migration safety check. Permanent. Run by `npm run check:migrations` (part of `npm run check`,
// so also the pre-push hook and CI).
//
// Enforces two rules on every file in migrations/:
// 1. Additive only (ADR 0004): no DROP or RENAME, because production migrates automatically
//    on deploy and a destructive change cannot be undone. A file can opt out by putting a
//    waiver in its first five lines, for example "-- waiver: ADR 0007".
// 2. The points ledger is append-only (ADR 0005): no UPDATE or DELETE on point_ledger.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Folder that holds the SQL migrations.
const dir = 'migrations';
// Messages for every violation found. The script fails if this is not empty.
const problems = [];

if (existsSync(dir)) {
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(join(dir, name), 'utf8');
    // A waiver counts only if it is in the file header.
    const waived = /^--\s*waiver:\s*ADR\s*\d{4}/im.test(sql.split('\n').slice(0, 5).join('\n'));
    // Strip comments first so words inside comments cannot trigger or hide a violation.
    const code = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    if (
      !waived &&
      /\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|RENAME\s+(TO|COLUMN))\b/i.test(code)
    ) {
      problems.push(`${name}: DROP or RENAME without an ADR waiver in the header`);
    }
    // Split into statements so only a statement that starts with UPDATE or DELETE counts.
    const ledgerWrite = code
      .split(';')
      .some((stmt) =>
        /^\s*(UPDATE\s+(point_ledger|savings_ledger)|DELETE\s+FROM\s+(point_ledger|savings_ledger))\b/i.test(
          stmt,
        ),
      );
    if (ledgerWrite) {
      problems.push(
        `${name}: point_ledger and savings_ledger are append-only, no UPDATE or DELETE`,
      );
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('migrations: ok');
