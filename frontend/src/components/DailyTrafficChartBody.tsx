import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatBytes } from '../utils/format';

export interface DailyTrafficChartDatum {
  day: string;
  label: string;
  up: number;
  down: number;
}

export interface DailyTrafficChartBodyProps {
  chartType: 'line' | 'bar';
  chartData: DailyTrafficChartDatum[];
  days: 7 | 30;
}

export default function DailyTrafficChartBody({
  chartType,
  chartData,
  days,
}: DailyTrafficChartBodyProps) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      {chartType === 'line' ? (
        <LineChart data={chartData} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.25} />
          <XAxis
            dataKey="label"
            fontSize={11}
            minTickGap={days === 30 ? 18 : 8}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            width={58}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value) => formatBytes(Number(value))}
          />
          <Tooltip
            labelFormatter={(label) => `${String(label)} 北京时间`}
            formatter={(value: number, name) => [formatBytes(Number(value)), name]}
            contentStyle={{
              border: '1px solid var(--gray-5)',
              borderRadius: 8,
              background: 'var(--color-panel-solid)',
              color: 'var(--gray-12)',
              fontSize: 12,
            }}
          />
          <Line
            type="monotone"
            dataKey="up"
            name="上传"
            stroke="var(--blue-9)"
            strokeWidth={2}
            dot={false}
            activeDot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="down"
            name="下载"
            stroke="var(--green-9)"
            strokeWidth={2}
            dot={false}
            activeDot={false}
            isAnimationActive={false}
          />
        </LineChart>
      ) : (
        <BarChart data={chartData} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.25} />
          <XAxis
            dataKey="label"
            fontSize={11}
            minTickGap={days === 30 ? 18 : 8}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            width={58}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value) => formatBytes(Number(value))}
          />
          <Tooltip
            labelFormatter={(label) => `${String(label)} 北京时间`}
            formatter={(value: number, name) => [formatBytes(Number(value)), name]}
            contentStyle={{
              border: '1px solid var(--gray-5)',
              borderRadius: 8,
              background: 'var(--color-panel-solid)',
              color: 'var(--gray-12)',
              fontSize: 12,
            }}
          />
          <Bar dataKey="up" name="上传" fill="var(--blue-9)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="down" name="下载" fill="var(--green-9)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
        </BarChart>
      )}
    </ResponsiveContainer>
  );
}
