import fs from 'node:fs';
import path from 'node:path';

// Pinned TavernHelper 4.9.1 saves character variables using name + '.png'.
// Imported avatars often have a different filename; that would create a second card.
const directory = process.argv[2];
if (!directory) throw new Error('Usage: patch-tavern-helper.mjs INSTALLED_EXTENSION_DIR');
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
if (manifest.version !== '4.9.1') throw new Error('Review the TavernHelper filename patch before upgrading');

const replacements = [
    ['src/util/tavern.ts', "avatar_url: character.name + '.png',", 'avatar_url: character.avatar,'],
    ['dist/index.js', 'avatar_url:i.name+`.png`,character_version:', 'avatar_url:i.avatar,character_version:'],
];
const updates = replacements.map(([file, before, after]) => {
    const target = path.join(directory, file);
    const source = fs.readFileSync(target, 'utf8');
    if (!source.includes(before) && source.includes(after)) return null;
    if (source.split(before).length !== 2) throw new Error(`Unexpected TavernHelper filename code in ${file}`);
    return { target, source: source.replace(before, after) };
});
for (const update of updates.filter(Boolean)) fs.writeFileSync(update.target, update.source);
console.log('Applied TavernHelper actual-avatar filename patch');
