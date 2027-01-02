// Tests for the Carbon-themed EChart wrapper (src/web/components/EChart.tsx). Permanent.
//
// Why this exists: EChart uses tree-shaken `echarts/core` imports. Missing a component (such as
// `MarkLineComponent`) fails silently or logs a console error in production while mocked GoalPane
// tests keep passing. Rendering the real SVG ECharts instance catches unregistered components.
import { render } from '@testing-library/react';
import type { EChartsCoreOption } from 'echarts/core';
import { describe, expect, it, vi } from 'vitest';
import { EChart } from '../../../src/web/components/EChart';

describe('EChart', () => {
  it('renders markLine components into SVG without ECharts component-missing errors', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const option: EChartsCoreOption = {
        animation: false,
        xAxis: { type: 'category', data: ['Mon', 'Tue'] },
        yAxis: { type: 'value', min: 0, max: 100 },
        series: [
          {
            name: 'Expected',
            type: 'line',
            data: [20, 60],
            markLine: {
              silent: true,
              symbol: 'none',
              data: [{ name: 'Goal $80', yAxis: 80, label: { show: true, formatter: 'Goal $80' } }],
            },
          },
        ],
      };

      const { container, rerender } = render(
        <EChart option={option} theme="g100" height={240} ariaLabel="Goal chart" />,
      );

      // SVG renderer mounted and drew the markLine label without logging a missing-component error.
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.textContent).toContain('Goal $80');
      expect(errSpy).not.toHaveBeenCalled();

      // Re-initializes cleanly when switching from dark (g100) to light (g10).
      rerender(<EChart option={option} theme="g10" height={240} ariaLabel="Goal chart" />);
      expect(container.querySelector('svg')?.textContent).toContain('Goal $80');
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
