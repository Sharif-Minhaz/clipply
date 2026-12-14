// One esbuild setup for every server bundle (workspace packages are TS sources, so they are bundled in).
import { build } from 'esbuild';

export const bundle = (entry, outfile) => build({
  entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: false, minify: false,
  // mongodb has optional native deps it loads lazily; they are not used.
  external: ['kerberos', '@mongodb-js/zstd', '@aws-sdk/credential-providers', 'gcp-metadata', 'snappy', 'socks', 'aws4', 'mongodb-client-encryption'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
