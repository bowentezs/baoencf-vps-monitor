import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return source.slice(start, end);
}

const source = await readFile(new URL('./index.ts', import.meta.url), 'utf8');

test('canServeWithoutDatabaseStartup includes passkey login routes', () => {
  const allowlistFn = sliceBetween(
    source,
    'function canServeWithoutDatabaseStartup(',
    'type AppContext =',
  );
  assert.match(allowlistFn, /pathname === '\/api\/login\/passkey\/options'/);
  assert.match(allowlistFn, /pathname === '\/api\/login\/passkey\/verify'/);
});

test('app.onError handles DatabaseConfigurationError, HTTPException, and unexpected errors with security headers', () => {
  const onErrorBlock = sliceBetween(
    source,
    'app.onError(',
    'type ScheduledSettings =',
  );
  assert.match(onErrorBlock, /error instanceof DatabaseConfigurationError/);
  assert.match(onErrorBlock, /databaseStartupErrorResponse\(c\.req\.raw,\s*error\)/);
  assert.match(onErrorBlock, /error instanceof HTTPException/);
  assert.match(onErrorBlock, /'Content-Type': 'text\/plain; charset=utf-8'/);
  assert.match(onErrorBlock, /withSecurityHeaders/);
});
