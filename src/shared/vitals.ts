// Core Web Vitals thresholds (Google's): at or under `good` is good, over `poor` is poor, in between needs improvement.
// Shared by the server (to count each band) and the dashboard (to colour values).

export type Metric = 'lcp' | 'inp' | 'cls' | 'fcp' | 'ttfb';

export const METRICS: { key: Metric; name: string; about: string; good: number; poor: number; unit: 'ms' | '' }[] = [
  { key: 'lcp', name: 'LCP', about: 'Largest contentful paint: when the main content has loaded', good: 2500, poor: 4000, unit: 'ms' },
  { key: 'inp', name: 'INP', about: 'Interaction to next paint: how quickly the page responds to taps and clicks', good: 200, poor: 500, unit: 'ms' },
  { key: 'cls', name: 'CLS', about: 'Cumulative layout shift: how much the page jumps around while loading', good: 0.1, poor: 0.25, unit: '' },
  { key: 'fcp', name: 'FCP', about: 'First contentful paint: when anything first appears', good: 1800, poor: 3000, unit: 'ms' },
  { key: 'ttfb', name: 'TTFB', about: 'Time to first byte: how long the server takes to start answering', good: 800, poor: 1800, unit: 'ms' },
];

export function rating(metric: Metric, value: number | null | undefined): 'good' | 'ni' | 'poor' | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const m = METRICS.find((x) => x.key === metric)!;
  return value <= m.good ? 'good' : value <= m.poor ? 'ni' : 'poor';
}
