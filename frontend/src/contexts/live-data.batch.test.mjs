import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const appSource = await readFile(new URL('../App.tsx', import.meta.url), 'utf8');
const mainSource = await readFile(new URL('../main.tsx', import.meta.url), 'utf8');
const liveCtxSource = await readFile(new URL('./LiveDataContext.tsx', import.meta.url), 'utf8');
const nodeCardSource = await readFile(new URL('../components/NodeCard.tsx', import.meta.url), 'utf8');
const pingFloatSource = await readFile(new URL('../components/MiniPingChartFloat.tsx', import.meta.url), 'utf8');
const trafficFloatSource = await readFile(new URL('../components/DailyTrafficChartFloat.tsx', import.meta.url), 'utf8');
const isMobileSource = await readFile(new URL('../hooks/useIsMobile.ts', import.meta.url), 'utf8');

test('App.tsx 移除首屏空闲全量预加载 18 个路由 chunk', () => {
  assert.doesNotMatch(appSource, /preloadRouteChunks/);
});

test('悬浮图表与表格图表均按需懒加载，不静态引入 recharts', () => {
  assert.match(pingFloatSource, /React\.lazy\(\(\) => import\('\.\/MiniPingChart'\)\)/);
  assert.match(pingFloatSource, /\{open && \(/);
  assert.doesNotMatch(trafficFloatSource, /from 'recharts'/);
  assert.match(trafficFloatSource, /React\.lazy\(\(\) => import\('\.\/DailyTrafficChartBody'\)\)/);
});

test('main.tsx 使用按需裁剪的 radix-themes.css 而非全量 styles.css', () => {
  assert.doesNotMatch(mainSource, /@radix-ui\/themes\/styles\.css/);
  assert.match(mainSource, /\.\/styles\/radix-themes\.css/);
});

test('NodeCard 使用 React.memo、单例 Hook 且按主题渲染单套布局', () => {
  assert.match(nodeCardSource, /export default React\.memo\(NodeCard\)/);
  assert.match(nodeCardSource, /useDisplayTheme\(\)/);
  assert.match(nodeCardSource, /displayTheme === 'next'/);
  assert.match(isMobileSource, /useSyncExternalStore/);
});

test('LiveDataContext 启用 250ms 批处理合帧并导出 applyLiveUpdatesBatch', () => {
  assert.match(liveCtxSource, /export function applyLiveUpdatesBatch\(/);
  assert.match(liveCtxSource, /LIVE_UPDATE_BATCH_WINDOW_MS = 250/);
  assert.match(liveCtxSource, /enqueueLiveUpdate\(message\)/);
});
