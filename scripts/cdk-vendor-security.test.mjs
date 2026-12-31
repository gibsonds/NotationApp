import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';

const infra = createRequire(new URL('../infra/package.json', import.meta.url));
const manifest = infra('./package.json');
const lock = infra('./package-lock.json');

test('temporary AWS CDK vendor repair pins intact archive and patched bundled packages', async () => {
  assert.equal(manifest.dependencies['aws-cdk-lib'], 'file:vendor/aws-cdk-lib-2.278.0-patched.tgz');
  const hash = createHash('sha512');
  for await (const bytes of createReadStream(new URL('../infra/vendor/aws-cdk-lib-2.278.0-patched.tgz', import.meta.url))) hash.update(bytes);
  assert.equal('sha512-' + hash.digest('base64'), lock.packages['node_modules/aws-cdk-lib'].integrity);
  const base = new URL('../infra/node_modules/aws-cdk-lib/node_modules/', import.meta.url);
  for (const [name, version] of Object.entries({minimatch: '11.0.31', '@isaacs/nonrecursive-glob-match': '1.1.14', 'brace-expansion': '5.1.6'})) {
    const installed = JSON.parse(readFileSync(new URL(name + '/package.json', base), 'utf8'));
    assert.equal(installed.version, version, name + ' installed bundled version');
    assert.equal(lock.packages['node_modules/aws-cdk-lib/node_modules/' + name].version, version, name + ' locked version');
  }
});
