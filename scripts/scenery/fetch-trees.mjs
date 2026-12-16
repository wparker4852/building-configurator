// Downloads Poly Haven tree models (CC0) into node_modules/.cache/scenery/trees
// for bake-trees.mjs. They are far too heavy to ship (tens of MB, a million or
// more triangles); only the baked impostor images go into public/.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TREES = ['island_tree_01', 'tree_small_02'];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const TREE_CACHE = path.join(ROOT, 'node_modules/.cache/scenery/trees');
const UA = { 'User-Agent': 'building-configurator-asset-fetch' };

async function save(url, file) {
  try {
    await fs.access(file);
    return;
  } catch {
    /* fetch it */
  }
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
  console.log('  ' + path.relative(TREE_CACHE, file));
}

for (const id of TREES) {
  console.log(id);
  const f = await (await fetch(`https://api.polyhaven.com/files/${id}`, { headers: UA })).json();
  const g = f.gltf['1k'].gltf;
  const dir = path.join(TREE_CACHE, id);
  await save(g.url, path.join(dir, `${id}.gltf`));
  for (const [rel, v] of Object.entries(g.include ?? {})) await save(v.url, path.join(dir, rel));
}
