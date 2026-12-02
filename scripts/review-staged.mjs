// Reviews staged files before a commit: large files, secrets and personal data. Exits 1 on any finding.
// Usage: git add ... && npm run review
import { execFileSync } from 'node:child_process';

const MAX_BYTES = 1024 * 1024;
const SECRET = /(api[_-]?key|secret[_-]?key|password\s*[:=]|BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/;
const PERSONAL = /([a-z0-9._%+-]+@[a-z0-9-]+\.[a-z.]{2,}|[A-Z]:\\+Users\\+[^\\\s'"`]+|\/c\/Users\/)/i;

const staged = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
let findings = 0;
for (const file of staged) {
  const blob = execFileSync('git', ['show', `:${file}`], { maxBuffer: 1024 * 2 ** 20 });
  const notes = [];
  if (blob.length > MAX_BYTES) notes.push(`large file (${(blob.length / 2 ** 20).toFixed(1)} MiB)`);
  // This file holds the patterns themselves, so its text would always match.
  if (!blob.includes(0) && file !== 'scripts/review-staged.mjs') {
    blob.toString('utf8').split('\n').forEach((line, i) => {
      if (SECRET.test(line)) notes.push(`line ${i + 1}: looks like a secret`);
      // npm's registry text in the lockfile quotes other people's addresses (maintainers in deprecation notices)
      if (file !== 'package-lock.json' && PERSONAL.test(line)) notes.push(`line ${i + 1}: personal data? ${line.trim().slice(0, 90)}`);
    });
  }
  findings += notes.length;
  console.log(`${notes.length ? 'x' : 'ok'} ${String(blob.length).padStart(9)} B  ${file}${notes.map((n) => `\n      ${n}`).join('')}`);
}
console.log(findings
  ? `\n${findings} finding(s). Fix them before committing.`
  : `\n${staged.length} staged file(s): no large files, secrets or personal data found.`);
process.exitCode = findings ? 1 : 0;
