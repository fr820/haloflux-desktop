import {createHash} from 'node:crypto';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const root = realpathSync(fileURLToPath(new URL('.',import.meta.url)));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = value => sha(JSON.stringify(value));
export const read = path => readFileSync(path, 'utf8').replaceAll('\r\n','\n');
export const json = path => JSON.parse(read(path));

// Both the list and its digest are release inputs. There is no signing path here.
export function checkBase(expected) {
  const manifest = join(root,'inputs.json');
  if (sha(read(manifest)) !== expected) throw Error('UNTRUSTED_MANIFEST');
  const entries = json(manifest);
  for (const [name,hash] of Object.entries(entries)) {
    const file = resolve(root,name);
    if (!/^[a-zA-Z0-9._/-]+$/.test(name) || name.includes('..') || !lstatSync(file).isFile() ||
        realpathSync(file) !== file || sha(read(file)) !== hash) {
      throw Error('UNTRUSTED_INPUT '+name);
    }
  }
  return Object.keys(entries).length;
}
