import fs from 'node:fs';

function checkFile(filepath) {
  const content = fs.readFileSync(filepath, 'utf8');
  const lines = content.split('\n');
  console.log(`=== Checking ${filepath} ===`);

  let currentFn = '';
  let hadEarlyReturn = false;
  let returnLine = 0;
  let returnText = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fnMatch = line.match(/(?:export\s+)?(?:default\s+)?function\s+([A-Za-z0-9_]+)\s*\(/);
    if (fnMatch) {
      currentFn = fnMatch[1];
      hadEarlyReturn = false;
      returnLine = 0;
      returnText = '';
    }

    // Check for early returns returning JSX or null
    // e.g. "if (!gh) return <...>" or "if (!complex) return (" or "return null;"
    if (currentFn && /^\s*if\s*\(.+?\)\s*(?:return\s+<|return\s*\(\s*<|return\s+null|return\s+\(\s*null)/.test(line)) {
      hadEarlyReturn = true;
      returnLine = i + 1;
      returnText = line.trim();
    }
    if (currentFn && /^\s*if\s*\(.+?\)\s*\{\s*return\s+<|^\s*if\s*\(.+?\)\s*\{\s*return\s+null/.test(line)) {
      hadEarlyReturn = true;
      returnLine = i + 1;
      returnText = line.trim();
    }

    // Look for hooks
    const hookMatch = line.match(/^\s*(?:const\s+[^=]+=\s*)?(use[A-Z][A-Za-z0-9_]*)\s*\(/);
    if (currentFn && hookMatch) {
      const hookName = hookMatch[1];
      if (hadEarlyReturn) {
        console.log(`VIOLATION in ${currentFn}:`);
        console.log(`  Early return at line ${returnLine}: ${returnText}`);
        console.log(`  Hook "${hookName}" called after return at line ${i + 1}: ${line.trim()}`);
      }
    }
  }
}

checkFile('src/app/page.tsx');
checkFile('src/app/greenhouse/[ghId]/page.tsx');
checkFile('src/components/ui/charts.tsx');
checkFile('src/components/ui/LiveStatus.tsx');

