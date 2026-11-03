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

for (const filepath of files) {
  const content = fs.readFileSync(filepath, 'utf8');
  const lines = content.split('\n');

  let currentComponent = '';
  let componentBraceDepth = 0;
  let componentReturns = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fnMatch = line.match(/(?:export\s+)?(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(/);
    const constMatch = line.match(/(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:React\.)?(?:memo|forwardRef)?\s*\(?(?:\([^)]*\)|[A-Za-z0-9_]+)\s*(?::\s*[^=]+)?\s*=>\s*\{/);

    if (fnMatch || constMatch) {
      currentComponent = fnMatch ? fnMatch[1] : constMatch[1];
      componentBraceDepth = 0;
      componentReturns = [];
    }

    if (!currentComponent) continue;

    const openBraces = (line.match(/\{/g) || []).length;
    const closeBraces = (line.match(/\}/g) || []).length;

    // Check for return statement directly in component body (depth 1 or 2 inside an if statement)
    if (componentBraceDepth >= 1 && componentBraceDepth <= 2) {
      if (/^\s*return\b/.test(line)) {
        componentReturns.push({ line: i + 1, text: line.trim() });
      }
    }

    if (componentReturns.length > 0) {
      const hookMatch = line.match(/^\s*(?:const\s+[^=]+=\s*)?(use[A-Z][A-Za-z0-9_]*)\s*\(/);
      if (hookMatch) {
        console.log(`REAL VIOLATION in ${filepath} :: <${currentComponent} />`);
        console.log(`  Early return at line ${componentReturns[0].line}: "${componentReturns[0].text}"`);
        console.log(`  Hook "${hookMatch[1]}" called at line ${i + 1}: "${line.trim()}"\n`);
      }
    }

    componentBraceDepth += openBraces - closeBraces;
    if (componentBraceDepth <= 0 && (openBraces > 0 || closeBraces > 0)) {
      currentComponent = '';
      componentReturns = [];
    }
  }
}
