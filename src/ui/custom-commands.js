// User-defined slash commands: Markdown prompt templates discovered in
//   ~/.config/lemurix/commands/*.md        (user commands — win name ties)
//   <workspace>/.lemurix/commands/*.md     (project commands)
// The file name (sanitized) is the command name. A leading
// `description:` frontmatter line (or the first `# Heading`) becomes the
// menu description. In the template, $ARGUMENTS / $@ expand to the full
// argument text and $1..$9 to individual words. Templates are sent as the
// user prompt, so normal permission rules still apply to whatever the
// agent then does.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from '../paths.js';

function parseTemplate(text) {
  let desc = '';
  let body = text;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (fm) {
    const d = /^description:\s*(.+)$/m.exec(fm[1]);
    if (d) desc = d[1].trim();
    body = text.slice(fm[0].length);
  }
  if (!desc) {
    const h = /^#\s+(.+)$/m.exec(body);
    desc = h ? h[1].trim() : 'Custom command';
  }
  return { desc, prompt: body.trim() };
}

/** Load custom commands into a Map<name, {name, desc, prompt, file, source}>. */
export function loadCustomCommands(cwd) {
  const dirs = [
    { dir: path.join(configDir(), 'commands'), source: 'user' },
    { dir: path.join(path.resolve(cwd || '.'), '.lemurix', 'commands'), source: 'project' },
  ];
  const map = new Map();
  for (const { dir, source } of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(); } catch { continue; }
    for (const file of names) {
      const name = file.slice(0, -3).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
      if (!name || map.has(name)) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
      if (!text.trim()) continue;
      const { desc, prompt } = parseTemplate(text);
      if (!prompt) continue;
      map.set(name, { name, desc, prompt, file: path.join(dir, file), source });
    }
  }
  return map;
}

/** Expand $ARGUMENTS / $@ / $1..$9 placeholders in a custom command template. */
export function expandCustomCommand(template, argsText) {
  const args = String(argsText ?? '').trim();
  const parts = args ? args.split(/\s+/) : [];
  return String(template || '')
    .replace(/\$ARGUMENTS/g, args)
    .replace(/\$@/g, args)
    .replace(/\$(\d)/g, (_, n) => parts[Number(n) - 1] || '');
}

/** Menu-shaped entries for slashMenuMatches extras. */
export function customCommandList(map) {
  return [...(map?.values() || [])].map((c) => ({ name: c.name, args: '[text]', desc: c.desc, custom: true }));
}
