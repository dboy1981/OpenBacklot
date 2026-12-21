import fs from 'node:fs';
import path from 'node:path';

export function publicSkills(root) {
  const file = 'skills/catalog.json';
  const catalog = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const files = [file];
  const seen = new Set(['catalog']);
  for (const { slug, dir } of catalog) {
    if (!/^[a-z0-9-]+$/.test(slug) || seen.has(slug) ||
        dir !== (slug === 'setup' ? 'openbacklot' : 'openbacklot-' + slug)) {
      throw Error('Invalid public skill: ' + slug);
    }
    seen.add(slug);
    if (!fs.lstatSync(path.join(root, 'skills', dir)).isDirectory()) throw Error('Invalid skill directory: ' + dir);
    files.push('skills/' + dir + '/SKILL.md');
  }
  for (const f of files) if (!fs.lstatSync(path.join(root, f)).isFile()) throw Error('Invalid skill file: ' + f);
  return { catalog, files };
}
