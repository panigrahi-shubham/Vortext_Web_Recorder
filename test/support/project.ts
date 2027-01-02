import fs from 'node:fs';
import path from 'node:path';
import { initProject } from '../../src/framework/init';

/** An empty Playwright project inside the repository, so that it finds our node_modules. */
export function emptyProject(name: string): string {
  const root = path.join(__dirname, '..', '..', '.tmp', 'mcp', name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  initProject(root);
  return root;
}
