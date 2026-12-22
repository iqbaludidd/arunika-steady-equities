// Sandbox entrypoint (Node 22, no network, no secrets).
// The live bot runs on the entrant's own machine (bot.mjs); grading only
// needs the bind receipt, so this copies PREDICTED.json to /output.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to output');
