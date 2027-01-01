// Checks each bundle against only the APIs its runtime provides, in parallel. `--all` also covers tests and tools.
const configs = ['tsconfig.backend.json', 'tsconfig.frontend.json', ...(process.argv.includes('--all') ? ['tsconfig.json'] : [])];

const codes = await Promise.all(configs.map((config) =>
  Bun.spawn(['bun', '--bun', 'tsc', '--noEmit', '-p', config], { stdout: 'inherit', stderr: 'inherit' }).exited));
process.exit(Math.max(...codes));

export {};
