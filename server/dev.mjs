import { parseArgs } from 'node:util';
import { start } from './index.mjs';

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: '4173' },
  strictPort: { type: 'boolean' },
} });
if (values.host !== '127.0.0.1') throw new Error('The preview requires a loopback listener.');

// A preview is always an isolated, volatile demo. Never reuse the real operator's
// SQLite database, mail credentials, search provider or AI configuration.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('FIELDWORK_') || name === 'BRAVE_SEARCH_API_KEY') delete process.env[name];
}
const running = await start({ previewBridge: true, env: { HOST: values.host, PORT: values.port } });
console.log('Fieldwork temporary demo at ' + running.address + ' (in-memory, no live integrations).');
process.once('SIGINT', () => running.close());
process.once('SIGTERM', () => running.close());
