// Starts the MCP server of a cloned Vortex folder from anywhere: node <folder>/src/mcp/start.js
// Plain JavaScript, so that a missing package gives a clear message. stdout belongs to the AI client.
const path = require('node:path');

const root = path.join(__dirname, '..', '..'), args = process.argv.slice(2);
import('tsx').then(() => {
  // Tests, memory and .env belong to the Vortex folder, wherever the AI client was started.
  process.argv = [process.argv[0], path.join(root, 'src', 'framework', 'cli.ts'), 'mcp', ...(args.includes('--project') ? [] : ['--project', root]), ...args];
  require(process.argv[1]);
}).catch((e) => {
  console.error(e.code === 'ERR_MODULE_NOT_FOUND' ? `A package is missing. Run "npm ci" in ${root}\n${e.message}` : e);
  process.exit(1);
});
