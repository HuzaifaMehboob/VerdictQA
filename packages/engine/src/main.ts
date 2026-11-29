import { secretMasker } from '@qa/shared';
import { loadDotEnv, run } from './cli';

const argv = process.argv.slice(2);
const configIndex = argv.indexOf('--config');
const configPath = configIndex === -1 ? undefined : argv[configIndex + 1];

loadDotEnv(process.cwd(), configPath ?? process.env.QA_CONFIG);

// Everything the CLI prints goes through the masker, so tokens and emails never reach the terminal or CI logs.
const mask = secretMasker(process.env);

process.exitCode = await run(argv, {
  stdout: (text) => console.log(mask(text)),
  stderr: (text) => console.error(mask(text)),
  cwd: process.cwd(),
  env: process.env,
});
