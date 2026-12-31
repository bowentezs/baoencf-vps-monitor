import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Flex, Popover, SegmentedControl, Text } from '@radix-ui/themes';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { publicFetch } from '../utils/api';
import { getLocalStorageItem, setLocalStorageItem } from '../utils/browserStorage';
import { normalizeDailyTrafficResponse, type DailyTrafficRow } from '../utils/dailyTraffic';
import { formatBytes } from '../utils/format';

const LazyDailyTrafficChartBody = React.lazy(() => import('./DailyTrafficChartBody'));

type TrafficRangeDays = 7 | 30;
type TrafficChartType = 'line' | 'bar';

interface DailyTrafficChartFloatProps {
  uuid: string;
  clientName: string;
  trigger: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
  includeHidden?: boolean;
}

export default function DailyTrafficChartFloat({
  uuid,
  clientName,
  trigger,
  includeHidden = false,
}: DailyTrafficChartFloatProps) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<TrafficRangeDays>(7);
  const [chartType, setChartType] = useState<TrafficChartType>(() => {
    const saved = getLocalStorageItem('dailyTrafficChartType');
    return saved === 'bar' ? 'bar' : 'line';
  });
  const [rows, setRows] = useState<DailyTrafficRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const handleChartTypeChange = (value: string) => {
    const next = value === 'bar' ? 'bar' : 'line';
    setChartType(next);
    setLocalStorageItem('dailyTrafficChartType', next);
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const load = async (showLoading: boolean) => {
      if (showLoading) setLoading(true);
      try {
        const suffix = includeHidden ? '&include_hidden=1' : '';
        const payload = await publicFetch(`/traffic/daily?days=${days}${suffix}`);
        const normalized = normalizeDailyTrafficResponse(payload);
        if (!normalized) throw new Error('Invalid daily traffic response');
        if (!cancelled) {
          setRows(normalized.data
            .filter((row) => row.client === uuid)
            .sort((a, b) => a.day.localeCompare(b.day)));
          setError(false);
        }
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled && showLoading) setLoading(false);
      }
    };

    void load(true);
    const timer = window.setInterval(() => void load(false), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [days, includeHidden, open, uuid]);

  const chartData = useMemo(() => rows.map((row) => ({
    ...row,
    label: row.day.slice(5).replace('-', '/'),
  })), [rows]);
  const today = rows[rows.length - 1];

  const handleTriggerClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    trigger.props.onClick?.(event);
  }, [trigger]);

  const handleTriggerPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    trigger.props.onPointerDown?.(event);
    event.stopPropagation();
  }, [trigger]);

  const triggerElement = React.cloneElement(trigger, {
    onClick: handleTriggerClick,
    onPointerDown: handleTriggerPointerDown,
  });

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        {triggerElement}
      </PopoverPrimitive.Trigger>
      <Popover.Content
        align="end"
        sideOffset={8}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: 540,
          maxWidth: 'calc(100vw - 20px)',
          padding: 12,
          border: '1px solid var(--monitor-border)',
          borderRadius: 8,
          background: 'var(--color-panel-solid)',
          boxShadow: 'hsl(206 22% 7% / 35%) 0 10px 38px -10px, hsl(206 22% 7% / 20%) 0 10px 20px -15px',
          zIndex: 5,
        }}
      >
        <Flex justify="between" align="center" gap="3" mb="2" wrap="wrap">
          <Box style={{ minWidth: 0 }}>
            <Text weight="bold" size="2" as="p" truncate>{clientName} · 每日流量</Text>
            <Text size="1" color="gray" as="p">
              北京时间 · 今日 ↑ {today ? formatBytes(today.up) : '-'} ↓ {today ? formatBytes(today.down) : '-'}
            </Text>
          </Box>
          <Flex align="center" gap="2" style={{ flexShrink: 0 }}>
            <SegmentedControl.Root
              size="1"
              value={chartType}
              onValueChange={handleChartTypeChange}
            >
              <SegmentedControl.Item value="line">折线</SegmentedControl.Item>
              <SegmentedControl.Item value="bar">柱状</SegmentedControl.Item>
            </SegmentedControl.Root>
            <SegmentedControl.Root
              size="1"
              value={String(days)}
              onValueChange={(value) => setDays(value === '30' ? 30 : 7)}
            >
              <SegmentedControl.Item value="7">7天</SegmentedControl.Item>
              <SegmentedControl.Item value="30">30天</SegmentedControl.Item>
            </SegmentedControl.Root>
          </Flex>
        </Flex>

        <Box style={{ width: '100%', height: 250 }}>
          {loading ? (
            <Flex align="center" justify="center" style={{ height: '100%' }}>
              <Text size="2" color="gray">加载中</Text>
            </Flex>
          ) : error ? (
            <Flex align="center" justify="center" style={{ height: '100%' }}>
              <Text size="2" color="red">每日流量暂不可用</Text>
            </Flex>
          ) : open ? (
            <Suspense fallback={
              <Flex align="center" justify="center" style={{ height: '100%' }}>
                <Text size="2" color="gray">加载图表…</Text>
              </Flex>
            }>
              <LazyDailyTrafficChartBody chartType={chartType} chartData={chartData} days={days} />
            </Suspense>
          ) : null}
        </Box>
      </Popover.Content>
    </Popover.Root>
  );
}
