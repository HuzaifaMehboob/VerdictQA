import { loadDotEnv, run } from './cli';

const argv = process.argv.slice(2);
const configIndex = argv.indexOf('--config');
const configPath = configIndex === -1 ? undefined : argv[configIndex + 1];

loadDotEnv(process.cwd(), configPath ?? process.env.QA_CONFIG);

process.exitCode = await run(argv, {
  stdout: (text) => console.log(text),
  stderr: (text) => console.error(text),
  cwd: process.cwd(),
  env: process.env,
});
