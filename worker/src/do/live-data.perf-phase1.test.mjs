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

test('getWebsiteProbeTasks 在无启用任务时通过全局短路缓存避免按节点查库，并用 epoch 防脏回写', () => {
  const invalidateFn = sliceBetween(liveDataSource, 'private invalidateWebsiteProbeTasksCache(', 'private async hasActiveAgentWebsiteProbes(');
  assert.match(invalidateFn, /this\.websiteProbeCacheEpoch \+= 1;/);
  assert.match(invalidateFn, /this\.websiteProbeHasActiveTasks = null;/);
  assert.match(invalidateFn, /this\.websiteProbeHasActiveTasksPending = null;/);

  const hasActiveFn = sliceBetween(liveDataSource, 'private async hasActiveAgentWebsiteProbes(', 'private async getWebsiteProbeTasks(');
  assert.match(hasActiveFn, /const epoch = this\.websiteProbeCacheEpoch;/);
  assert.match(hasActiveFn, /if \(this\.websiteProbeCacheEpoch === epoch\)/);

  const probeFn = sliceBetween(liveDataSource, 'private async getWebsiteProbeTasks(', 'private activeViewerCount(');
  const shortCircuitIdx = probeFn.indexOf('await this.hasActiveAgentWebsiteProbes(now)');
  const rpcIdx = probeFn.indexOf('db.listAgentWebsiteProbeTasks(');
  assert.notEqual(shortCircuitIdx, -1);
  assert.notEqual(rpcIdx, -1);
  assert.ok(shortCircuitIdx < rpcIdx, 'hasActiveAgentWebsiteProbes 短路检查必须先于按节点查库 RPC');
  assert.match(probeFn, /const epoch = this\.websiteProbeCacheEpoch;/);
  assert.match(probeFn, /if \(this\.websiteProbeCacheEpoch === epoch\)/);
});

test('handleMessage 批量 reports 保留批次内最新非空 unlock_items', () => {
  const helperFn = sliceBetween(liveDataSource, 'private latestUnlockItemsFromReports(', 'private isUsefulRegion(');
  assert.match(helperFn, /for \(let index = reports\.length - 1; index >= 0; index -= 1\)/);
  assert.match(helperFn, /Array\.isArray\(items\) && items\.length > 0/);

  const handleFn = sliceBetween(liveDataSource, 'private async handleMessage(', 'async webSocketMessage(');
  assert.match(handleFn, /const latestUnlockItems = this\.latestUnlockItemsFromReports\(reports\);/);
  assert.match(handleFn, /unlock_items: latestUnlockItems/);
});
