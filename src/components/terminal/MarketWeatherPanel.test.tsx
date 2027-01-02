import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MarketWeatherPanel } from './MarketWeatherPanel';
import { computeMarketWeather } from '../../utils/marketWeather';

describe('MarketWeatherPanel', () => {
  it('renders accessible condition meters, regime summary, and expandable calculation rules', () => {
    const weather = computeMarketWeather({
      ticker: 'AAPL',
      currentPrice: 190,
      bars: [],
      hasHistoricalCandles: false,
      kalmanTrendDrift: '+2.0% Drift',
      signalConfidence: 75,
      signalIsBullish: true,
      dataMode: 'LIVE'
    });

    render(<MarketWeatherPanel weather={weather} />);

    expect(screen.getByText(/Market Weather · AAPL/i)).toBeInTheDocument();
    expect(screen.getByText('Partial 2/4')).toBeInTheDocument();
    expect(screen.getByText('LIVE')).toBeInTheDocument();

    const meters = screen.getAllByRole('meter');
    expect(meters).toHaveLength(4);
    meters.forEach((meter) => {
      expect(meter).toHaveAttribute('aria-valuemin', '0');
      expect(meter).toHaveAttribute('aria-valuemax', '100');
      expect(meter).toHaveAttribute('aria-valuetext');
    });

    const toggle = screen.getByRole('button', { name: /How this is calculated/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const panelId = toggle.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const rulesRegion = screen.getByRole('region', { name: /Market Weather calculation rules/i });
    expect(rulesRegion).toHaveAttribute('id', panelId);
    expect(rulesRegion).toHaveTextContent('68–100');
    expect(rulesRegion).toHaveTextContent('SIMULATION / RESEARCH ONLY');
  });

  it('renders explicit Unavailable state without placeholder scores', () => {
    const weather = computeMarketWeather({
      ticker: 'INVALID',
      currentPrice: 0,
      dataMode: 'UNAVAILABLE'
    });

    render(<MarketWeatherPanel weather={weather} />);

    expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(5);
    expect(screen.getByText(/no placeholder values substituted/i)).toBeInTheDocument();
  });
});
