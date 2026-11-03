import fs from 'node:fs';
import path from 'node:path';

function findFiles(dir, exts, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== 'dist') {
        findFiles(fullPath, exts, results);
      }
    } else if (exts.some(ext => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results;
}

const files = findFiles('src', ['.ts', '.tsx']);
console.log(`Auditing ${files.length} files in src/ for React Hook violations...`);

let violationCount = 0;

for (const filepath of files) {
  const content = fs.readFileSync(filepath, 'utf8');
  const lines = content.split('\n');

  let currentFn = '';
  let fnBraceDepth = 0;
  let earlyReturnFound = false;
  let returnLine = 0;
  let returnText = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Detect function / component definition
    const fnMatch = line.match(/(?:export\s+)?(?:default\s+)?function\s+([A-Za-z0-9_]+)\s*\(/);
    const arrowFnMatch = line.match(/(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=\s*(?:\([^)]*\)|[A-Za-z0-9_]+)\s*(?::\s*[^=]+)?\s*=>\s*\{/);

    if (fnMatch || arrowFnMatch) {
      currentFn = fnMatch ? fnMatch[1] : arrowFnMatch[1];
      fnBraceDepth = 0;
      earlyReturnFound = false;
      returnLine = 0;
      returnText = '';
    }

    if (!currentFn) continue;

    // Track braces
    const openBraces = (line.match(/\{/g) || []).length;
    const closeBraces = (line.match(/\}/g) || []).length;
    fnBraceDepth += openBraces - closeBraces;

    if (fnBraceDepth <= 0 && (openBraces > 0 || closeBraces > 0)) {
      currentFn = '';
      earlyReturnFound = false;
      continue;
    }

    // Check for an early return directly inside the component body (depth 1 or 2)
    // E.g.: if (...) return ...;
    if (fnBraceDepth <= 2 && /^\s*if\s*\([^)]+\)\s*(?:return\s+<|return\s*\(\s*<|return\s+null|return\s*;\s*$|return\s*\(\s*null)/.test(line)) {
      earlyReturnFound = true;
      returnLine = i + 1;
      returnText = line.trim();
    }
    if (fnBraceDepth <= 2 && /^\s*if\s*\([^)]+\)\s*\{\s*return\s+<|^\s*if\s*\([^)]+\)\s*\{\s*return\s+null|^\s*if\s*\([^)]+\)\s*\{\s*return\s*;\s*\}/.test(line)) {
      earlyReturnFound = true;
      returnLine = i + 1;
      returnText = line.trim();
    }

    // Check for hook calls after an early return
    if (earlyReturnFound) {
      const hookMatch = line.match(/^\s*(?:const\s+[^=]+=\s*)?(use[A-Z][A-Za-z0-9_]*)\s*\(/);
      if (hookMatch) {
        console.log(`[VIOLATION] in ${filepath} :: ${currentFn}`);
        console.log(`  Line ${returnLine}: ${returnText}`);
        console.log(`  Line ${i + 1} (Hook): ${line.trim()}\n`);
        violationCount++;
      }
    }
  }
}

console.log(`Audit complete. Found ${violationCount} hook violation(s).`);

