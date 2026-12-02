#!/usr/bin/env node
// Scaffold a new topic:  npm run new-topic -- <slug> "<Title>"
// Copies public/js/topics/_template, fills in the id, number and title,
// writes a starter test, and registers the topic in public/js/topics/index.js.

import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEMPLATE = '_template';

function camelCase(slug) {
  return slug.replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase());
}

/**
 * Create the files for a new topic under `root` (the project directory).
 * Returns { folder, number, files }. Throws with a readable message on bad input.
 */
export function scaffoldTopic({ root, slug, title }) {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug ?? '')) {
    throw new Error('The slug must be lower-case words joined by hyphens, for example "payment-system".');
  }
  if (!title || !title.trim()) throw new Error('A title is required, for example "Design a payment system".');

  const topicsDir = join(root, 'public/js/topics');
  const registryPath = join(topicsDir, 'index.js');
  const existing = readdirSync(topicsDir).filter((name) => /^\d\d-/.test(name));
  if (existing.some((name) => name.slice(3) === slug)) throw new Error(`A topic with the slug "${slug}" already exists.`);

  const number = existing.length + 1;
  const folder = `${String(number).padStart(2, '0')}-${slug}`;
  const target = join(topicsDir, folder);
  const variable = camelCase(slug);
  const cleanTitle = title.trim();

  let registry = readFileSync(registryPath, 'utf8');
  if (new RegExp(`import ${variable} from`).test(registry)) throw new Error(`"${variable}" is already imported in the registry.`);
  if (!registry.includes('export const topics = [') || !/\n\];/.test(registry)) {
    throw new Error('Could not find the "export const topics = [ ... ];" list in public/js/topics/index.js.');
  }

  cpSync(join(topicsDir, TEMPLATE), target, { recursive: true });

  const indexPath = join(target, 'index.js');
  const index = readFileSync(indexPath, 'utf8')
    .replace(/^\/\/ Template topic\.[\s\S]*?\n\n/, `// Topic ${number}: ${cleanTitle}.\n\n`)
    .replace("id: 'template-topic'", `id: '${slug}'`)
    .replace('number: 99', `number: ${number}`)
    .replace("title: 'Template topic'", `title: ${JSON.stringify(cleanTitle)}`)
    .replace("short: 'Template topic'", `short: ${JSON.stringify(cleanTitle)}`);
  writeFileSync(indexPath, index);

  const testTemplatePath = join(target, 'topic.test.js.txt');
  const testPath = join(root, 'tests/topics', `${folder}.test.js`);
  writeFileSync(testPath, readFileSync(testTemplatePath, 'utf8').replaceAll('__FOLDER__', folder).replaceAll('__TITLE__', cleanTitle));
  rmSync(testTemplatePath);

  const importLine = `import ${variable} from './${folder}/index.js';\n`;
  const importLines = [...registry.matchAll(/^import .*$/gm)];
  const lastImport = importLines.at(-1);
  const afterImports = lastImport ? lastImport.index + lastImport[0].length + 1 : 0;
  registry = registry.slice(0, afterImports) + importLine + registry.slice(afterImports);
  registry = registry.replace(/\n\];/, `\n  ${variable},\n];`);
  writeFileSync(registryPath, registry);

  return { folder, number, files: [join('public/js/topics', folder), join('tests/topics', `${folder}.test.js`)] };
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  const [slug, ...titleParts] = process.argv.slice(2);
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  try {
    if (!existsSync(join(root, 'public/js/topics', TEMPLATE))) throw new Error('The template folder public/js/topics/_template is missing.');
    const result = scaffoldTopic({ root, slug, title: titleParts.join(' ') });
    console.log(`Created topic ${result.number} in public/js/topics/${result.folder}/ and registered it.`);
    console.log(`Starter test: tests/topics/${result.folder}.test.js`);
    console.log('Next: edit index.js (content), logic.js (calculations) and simulator.js (interface), then run "npm test".');
  } catch (error) {
    console.error(`Could not create the topic. ${error.message}`);
    console.error('Usage: npm run new-topic -- <slug> "<Title>"');
    process.exit(1);
  }
}
