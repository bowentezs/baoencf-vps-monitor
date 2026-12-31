import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const liveDataSource = await readFile(new URL('./live-data.ts', import.meta.url), 'utf8');
const wsRouteSource = await readFile(new URL('../routes/websocket.ts', import.meta.url), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return source.slice(start, end);
}

test('syncNetworkMetadataFromReport 在查库前命中内存去重缓存，避免每 3 秒重复查 DB', () => {
  const syncFn = sliceBetween(liveDataSource, 'private async syncNetworkMetadataFromReport', 'private applyInferredNetworkMetadataToLiveReport');
  const checkIdx = syncFn.indexOf('this.networkMetadataChecked.get(clientId)');
  const dbIdx = syncFn.indexOf('await db.getClient(database, clientId)');
  assert.notEqual(checkIdx, -1);
  assert.notEqual(dbIdx, -1);
  assert.ok(checkIdx < dbIdx, 'networkMetadataChecked 必须先于 db.getClient 执行');
  assert.match(syncFn, /this\.networkMetadataChecked\.set\(clientId, \{ inputSig, checkedAt \}\)/);
});

test('WS 握手阶段不再同步阻塞查 db.getClient 补齐 region', () => {
  const route = sliceBetween(wsRouteSource, "wsRoutes.get('/clients/report'", "wsRoutes.get('/ws/live-token'");
  assert.doesNotMatch(route, /db\.getClient\(/);
  assert.match(route, /url\.searchParams\.set\('region', region\)/);
});

test('persistReport 走纯内存限频与微批 insertMonitorRecords 入库', () => {
  const markFn = sliceBetween(liveDataSource, 'private async markPersistAttempt', 'private resolvePendingPersistWaiter');
  assert.doesNotMatch(markFn, /storage\.put/);

  const flushFn = sliceBetween(liveDataSource, 'private async flushPendingPersistRecords', 'private schedulePersistBatchFlush');
  assert.match(flushFn, /db\.insertMonitorRecords\(database, batch\)/);
  assert.match(flushFn, /finally \{\s*this\.resolvePendingPersistWaiter\(\);/);

  const scheduleFn = sliceBetween(liveDataSource, 'private schedulePersistBatchFlush', 'private async persistReportsSequential');
  assert.match(scheduleFn, /this\.state\.waitUntil\(/);
  assert.match(scheduleFn, /this\.pendingPersistResolve = resolve;/);

  const persistFn = sliceBetween(liveDataSource, 'private async persistReport(', 'private async persistPingResult(');
  assert.doesNotMatch(persistFn, /db\.insertRecord\(/);
  assert.match(persistFn, /this\.pendingPersistRecords\.push\(record\)/);
  assert.match(persistFn, /this\.schedulePersistBatchFlush\(\)/);
});

test('handleMessage 改用事件驱动策略推送，且 broadcastToViewers 零 deserializeAttachment', () => {
  const handleFn = sliceBetween(liveDataSource, 'private async handleMessage(', 'async webSocketMessage(');
  assert.doesNotMatch(handleFn, /this\.sendCurrentPolicyToAgent\(/);
  assert.match(handleFn, /this\.maybeSendPolicyToAgent\(/);

  const broadcastFn = sliceBetween(liveDataSource, 'private broadcastToViewers(', 'private broadcastMetadataChanged(');
  assert.doesNotMatch(broadcastFn, /getSessionAttachment/);
  assert.match(broadcastFn, /this\.viewerIncludeHidden\.get\(id\) === true/);
});

test('rememberAgentReportAttachment 使用节流，避免每条上报都 serializeAttachment', () => {
  const attachFn = sliceBetween(liveDataSource, 'private rememberAgentReportAttachment(', 'private boundedHttpTtlMs(');
  assert.match(attachFn, /AGENT_ATTACHMENT_SERIALIZE_INTERVAL_MS/);
});

test('pingPolicyVersion 缓存 SHA-256 结果', () => {
  const versionFn = sliceBetween(liveDataSource, 'private async pingPolicyVersion(', 'private invalidatePingTasksCache(');
  assert.match(versionFn, /this\.pingPolicyVersionCache\.get\(digestInput\)/);
});
