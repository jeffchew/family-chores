// Docs hygiene check. Permanent. Run by `npm run check:docs` (part of `npm run check`, so also
// the pre-push hook).
//
// Fails when a Markdown file links to a relative path that does not exist, or when a file in
// docs/ is not linked from README.md or another doc. This keeps stray draft files out of the
// repo (ADR 0006).
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

// Where to look for Markdown files. Directories are searched recursively.
const roots = ['README.md', 'docs'];
const files = [];
// Collects every .md file under p into `files`. Skips paths that do not exist.
const walk = (p) => {
  if (!existsSync(p)) return;
  if (statSync(p).isDirectory()) readdirSync(p).forEach((f) => walk(join(p, f)));
  else if (p.endsWith('.md')) files.push(p);
};
roots.forEach(walk);

// `linked` is every path some doc links to. `problems` collects messages to print on failure.
const linked = new Set();
const problems = [];
// Pass 1: check each relative link and remember which files are linked.
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    // Ignore web links, mail links and same-page anchors.
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = target.split('#')[0];
    if (!path) continue;
    const abs = resolve(dirname(file), path);
    if (!existsSync(abs)) problems.push(`${file}: broken link ${target}`);
    else linked.add(relative('.', abs));
  }
}
// Pass 2: every doc must be linked from somewhere, directly or through its folder.
for (const file of files.filter((f) => f.startsWith('docs'))) {
  const dirLinked = [...linked].some((l) => l.replace(/\/$/, '') === dirname(file));
  if (!linked.has(file) && !dirLinked) problems.push(`${file}: not linked from any doc`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('docs: ok');
