import React, { Suspense, useCallback, useState } from 'react';
import { Flex, Popover, Text } from '@radix-ui/themes';
import { Popover as PopoverPrimitive } from 'radix-ui';

const MiniPingChart = React.lazy(() => import('./MiniPingChart'));

interface MiniPingChartFloatProps {
  uuid: string;
  trigger: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
  chartWidth?: string | number;
  chartHeight?: number;
  limit?: number;
  rangeHours?: number;
  includeHidden?: boolean;
}

export default function MiniPingChartFloat({
  uuid,
  trigger,
  chartWidth = 460,
  chartHeight = 260,
  limit = 360,
  rangeHours = 1,
  includeHidden = false,
}: MiniPingChartFloatProps) {
  const [open, setOpen] = useState(false);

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
        sideOffset={10}
        onClick={(event) => event.stopPropagation()}
        className="mini-ping-popover-content"
        style={{
          padding: 0,
          border: 'none',
          background: 'transparent',
          boxShadow: 'none',
          borderRadius: 16,
          zIndex: 5,
          width: chartWidth,
          maxWidth: 'calc(100vw - 24px)',
        }}
      >
        {open && (
          <Suspense fallback={
            <Flex align="center" justify="center" style={{ width: '100%', height: chartHeight, background: 'var(--color-panel-solid)', borderRadius: 16 }}>
              <Text size="2" color="gray">加载图表…</Text>
            </Flex>
          }>
            <MiniPingChart uuid={uuid} width="100%" height={chartHeight} limit={limit} rangeHours={rangeHours} includeHidden={includeHidden} />
          </Suspense>
        )}
      </Popover.Content>
    </Popover.Root>
  );
}
