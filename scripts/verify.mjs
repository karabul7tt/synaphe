import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

for (const f of fs.readdirSync('api').filter(x => x.endsWith('.js'))) {
  execFileSync(process.execPath, ['--check', `api/${f}`], { stdio: 'inherit' });
  console.log('OK: api/' + f);
}
JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
console.log('OK: vercel.json');
for (const file of ['app.html', 'share.html']) {
  const html = fs.readFileSync(file, 'utf8');
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const code = m[1].trim();
    if (code) new Function(code);
  }
  console.log('OK:', file);
}
