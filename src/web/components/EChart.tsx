// Reusable Carbon-themed Apache ECharts React wrapper. Permanent (ADR 0030).
//
// Why this exists: imports only the needed ECharts modules from `echarts/core` (tree-shaken) and
// registers `@carbon/echarts-theme` (`carbon-g10` and `carbon-g100`) so charts match the app's
// light/dark theme switcher natively without a React wrapper library or Carbon runtime peer
// conflict. Lazy-loaded by views such as `ChatInsights.tsx` so kids and initial app load pay 0 KB.
import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import type { ECElementEvent, EChartsCoreOption, EChartsType } from 'echarts/core';
import { BarChart, HeatmapChart, LineChart } from 'echarts/charts';
import {
  AriaComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { carbonG10, carbonG100, THEME_NAMES } from '@carbon/echarts-theme';

echarts.use([
  BarChart,
  HeatmapChart,
  LineChart,
  AriaComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
  SVGRenderer,
]);

// Register the two Carbon themes the app uses (g10 light, g100 dark) once per module load.
echarts.registerTheme(THEME_NAMES.g10, carbonG10);
echarts.registerTheme(THEME_NAMES.g100, carbonG100);

export type AppCarbonTheme = 'g10' | 'g100';

export interface EChartProps {
  option: EChartsCoreOption;
  theme: AppCarbonTheme;
  height?: number;
  ariaLabel: string;
  onItemClick?: (params: ECElementEvent) => void;
}

/**
 * Mounts an SVG-rendered ECharts instance styled with `@carbon/echarts-theme`.
 * Re-initializes cleanly on light/dark theme switch and resizes automatically with its container.
 */
export function EChart({ option, theme, height = 240, ariaLabel, onItemClick }: EChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const onItemClickRef = useRef(onItemClick);

  useEffect(() => {
    onItemClickRef.current = onItemClick;
  }, [onItemClick]);

  // Create and dispose the ECharts instance whenever the Carbon theme changes.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const themeName = theme === 'g10' ? THEME_NAMES.g10 : THEME_NAMES.g100;
    const instance = echarts.init(el, themeName, { renderer: 'svg' });
    chartRef.current = instance;

    const handleClick = (params: ECElementEvent) => {
      onItemClickRef.current?.(params);
    };
    instance.on('click', handleClick);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            instance.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      instance.off('click', handleClick);
      instance.dispose();
      chartRef.current = null;
    };
  }, [theme]);

  // Apply chart options whenever data or theme changes.
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;
    instance.setOption(
      {
        backgroundColor: 'transparent',
        aria: { enabled: true },
        ...option,
      },
      { notMerge: true },
    );
  }, [option, theme]);

  return (
    <div
      ref={containerRef}
      className="insights-chart"
      style={{ blockSize: `${height}px` }}
      role="img"
      aria-label={ariaLabel}
    />
  );
}
