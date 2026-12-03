import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as d3 from 'd3';
import {
  Activity,
  RotateCcw,
  Sliders,
  TrendingUp,
  TrendingDown,
  Clock,
  Layers,
  Zap,
} from 'lucide-react';
import {
  calibrateTVMFromHistory,
  priceTVMOption,
  generateTVMDteCurve,
  generateTVMSpotCurve,
  generateTVMSurfaceMatrix,
  generateTVMStrikeChain,
  OptionKind,
  TVMMatrixCell,
  TVMDteCurvePoint,
  TVMSpotCurvePoint,
} from '../../utils/tvmOptionsEngine';

interface TimeVolMomentumOptionsEngineProps {
  ticker: string;
  currentPrice: number;
  historicalPrices?: number[];
  riskFreeRateDefault?: number;
}

type MatrixMode = 'time_momentum' | 'vol_momentum' | 'strike_time';

export const TimeVolMomentumOptionsEngine: React.FC<TimeVolMomentumOptionsEngineProps> = ({
  ticker,
  currentPrice,
  historicalPrices = [],
  riskFreeRateDefault = 0.045,
}) => {
  const safeSpot = currentPrice > 0 ? currentPrice : 140;

  // Empirical calibration from real asset price history
  const calibration = useMemo(
    () => calibrateTVMFromHistory(historicalPrices, safeSpot),
    [historicalPrices, safeSpot]
  );

  // Interactive model parameters
  const [optionType, setOptionType] = useState<OptionKind>('call');
  const [strike, setStrike] = useState<number>(() => Math.round(safeSpot));
  const [dte, setDte] = useState<number>(30);
  const [baseVol, setBaseVol] = useState<number>(calibration.realizedVol20d || 0.30);
  const [ewmaVol, setEwmaVol] = useState<number>(calibration.ewmaVol || 0.31);
  const [longRunVol, setLongRunVol] = useState<number>(calibration.longRunVol || 0.28);
  const [momentumScore, setMomentumScore] = useState<number>(calibration.momentumScore);
  const [momentumHalfLifeDays, setMomentumHalfLifeDays] = useState<number>(21);
  const [momentumWeight, setMomentumWeight] = useState<number>(1.0);
  const [volMeanReversionSpeed, setVolMeanReversionSpeed] = useState<number>(3.0);
  const [skewBeta, setSkewBeta] = useState<number>(calibration.suggestedSkewBeta);
  const [volConvexity, setVolConvexity] = useState<number>(0.24);
  const [riskFreeRate, setRiskFreeRate] = useState<number>(riskFreeRateDefault);

  const [matrixMode, setMatrixMode] = useState<MatrixMode>('time_momentum');
  const [hoveredCell, setHoveredCell] = useState<TVMMatrixCell | null>(null);
  const [hoveredDtePoint, setHoveredDtePoint] = useState<TVMDteCurvePoint | null>(null);
  const [hoveredSpotPoint, setHoveredSpotPoint] = useState<TVMSpotCurvePoint | null>(null);

  // Track ticker changes so parameters automatically re-calibrate to new symbol
  const prevTickerRef = useRef<string>(ticker);
  useEffect(() => {
    const roundStep = safeSpot >= 200 ? 5 : safeSpot >= 40 ? 1 : 0.5;
    const atm = Math.max(roundStep, Math.round(safeSpot / roundStep) * roundStep);
    if (prevTickerRef.current !== ticker) {
      prevTickerRef.current = ticker;
      setStrike(atm);
      setBaseVol(calibration.realizedVol20d);
      setEwmaVol(calibration.ewmaVol);
      setLongRunVol(calibration.longRunVol);
      setMomentumScore(calibration.momentumScore);
      setSkewBeta(calibration.suggestedSkewBeta);
    } else if (Math.abs(strike - safeSpot) / safeSpot > 0.6) {
      setStrike(atm);
    }
  }, [ticker, safeSpot, calibration, strike]);

  const handleSyncCalibrated = () => {
    const roundStep = safeSpot >= 200 ? 5 : safeSpot >= 40 ? 1 : 0.5;
    setStrike(Math.max(roundStep, Math.round(safeSpot / roundStep) * roundStep));
    setBaseVol(calibration.realizedVol20d);
    setEwmaVol(calibration.ewmaVol);
    setLongRunVol(calibration.longRunVol);
    setMomentumScore(calibration.momentumScore);
    setSkewBeta(calibration.suggestedSkewBeta);
    setMomentumWeight(1.0);
    setMomentumHalfLifeDays(21);
    setVolMeanReversionSpeed(3.0);
    setVolConvexity(0.24);
  };

  const applyPreset = (preset: 'calibrated' | 'bull_breakout' | 'bear_crash' | 'pure_bsm') => {
    if (preset === 'calibrated') {
      handleSyncCalibrated();
      return;
    }
    if (preset === 'bull_breakout') {
      setMomentumScore(0.80);
      setMomentumWeight(1.15);
      setMomentumHalfLifeDays(28);
      setEwmaVol(Math.min(1.2, calibration.realizedVol20d * 1.25));
      setBaseVol(Math.min(1.2, calibration.realizedVol20d * 1.15));
      setSkewBeta(-0.08);
      return;
    }
    if (preset === 'bear_crash') {
      setMomentumScore(-0.85);
      setMomentumWeight(1.15);
      setMomentumHalfLifeDays(18);
      setEwmaVol(Math.min(1.3, calibration.realizedVol20d * 1.45));
      setBaseVol(Math.min(1.3, calibration.realizedVol20d * 1.35));
      setSkewBeta(-0.28);
      return;
    }
    // pure_bsm
    setMomentumScore(0);
    setMomentumWeight(0);
    setEwmaVol(baseVol);
    setLongRunVol(baseVol);
    setSkewBeta(0);
    setVolConvexity(0);
  };

  const modelInputs = useMemo(
    () => ({
      spot: safeSpot,
      strike,
      dte,
      riskFreeRate,
      baseVol,
      ewmaVol,
      longRunVol,
      momentumScore,
      momentumHalfLifeDays,
      momentumWeight,
      volMeanReversionSpeed,
      skewBeta,
      volConvexity,
      optionType,
    }),
    [
      safeSpot,
      strike,
      dte,
      riskFreeRate,
      baseVol,
      ewmaVol,
      longRunVol,
      momentumScore,
      momentumHalfLifeDays,
      momentumWeight,
      volMeanReversionSpeed,
      skewBeta,
      volConvexity,
      optionType,
    ]
  );

  const valuation = useMemo(() => priceTVMOption(modelInputs), [modelInputs]);
  const dteCurve = useMemo(() => generateTVMDteCurve(modelInputs), [modelInputs]);
  const spotCurve = useMemo(() => generateTVMSpotCurve(modelInputs), [modelInputs]);
  const surfaceMatrix = useMemo(
    () => generateTVMSurfaceMatrix(modelInputs, matrixMode),
    [modelInputs, matrixMode]
  );
  const strikeChain = useMemo(() => generateTVMStrikeChain(modelInputs), [modelInputs]);

  // --- D3 Container Refs & Responsive ResizeObserver ---
  const heatmapWrapRef = useRef<HTMLDivElement | null>(null);
  const heatmapSvgRef = useRef<SVGSVGElement | null>(null);
  const [heatmapWidth, setHeatmapWidth] = useState<number>(600);

  const dteWrapRef = useRef<HTMLDivElement | null>(null);
  const dteSvgRef = useRef<SVGSVGElement | null>(null);
  const [dteWidth, setDteWidth] = useState<number>(540);

  const spotWrapRef = useRef<HTMLDivElement | null>(null);
  const spotSvgRef = useRef<SVGSVGElement | null>(null);
  const [spotWidth, setSpotWidth] = useState<number>(540);

  useEffect(() => {
    const observe = (el: HTMLDivElement | null, setter: (w: number) => void) => {
      if (!el || typeof ResizeObserver === 'undefined') return () => {};
      setter(el.clientWidth || 540);
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.width > 0) setter(entry.contentRect.width);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    };
    const u1 = observe(heatmapWrapRef.current, setHeatmapWidth);
    const u2 = observe(dteWrapRef.current, setDteWidth);
    const u3 = observe(spotWrapRef.current, setSpotWidth);
    return () => {
      u1();
      u2();
      u3();
    };
  }, []);

  // --- D3 Chart 1: 2D TVM Surface Heatmap ---
  useEffect(() => {
    if (!heatmapSvgRef.current || surfaceMatrix.cells.length === 0) return;

    const svg = d3.select(heatmapSvgRef.current);
    svg.selectAll('*').remove();

    const width = Math.max(320, heatmapWidth);
    const height = 276;
    const margin = { top: 24, right: 20, bottom: 38, left: 64 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const xScale = d3
      .scaleBand()
      .domain(surfaceMatrix.cols.map((c) => c.key))
      .range([0, innerW])
      .padding(0.06);

    const yScale = d3
      .scaleBand()
      .domain(surfaceMatrix.rows.map((r) => r.key))
      .range([0, innerH])
      .padding(0.08);

    const maxAbsEdge = Math.max(
      0.5,
      d3.max(surfaceMatrix.cells, (c) => Math.abs(c.edgeDollar)) || 1
    );

    const colorScale = d3
      .scaleDiverging<string>()
      .domain([-maxAbsEdge, 0, maxAbsEdge])
      .interpolator((t) => {
        if (t < 0.5) {
          return d3.interpolateRgb('#9f1239', '#18181b')(t * 2);
        }
        return d3.interpolateRgb('#18181b', '#059669')((t - 0.5) * 2);
      });

    // Axes Labels
    const xAxis = d3
      .axisBottom(xScale)
      .tickFormat((k) => surfaceMatrix.cols.find((c) => c.key === k)?.label || k);
    const yAxis = d3
      .axisLeft(yScale)
      .tickFormat((k) => surfaceMatrix.rows.find((r) => r.key === k)?.label || k);

    g.append('g')
      .attr('transform', `translate(0,${innerH})`)
      .call(xAxis)
      .call((sel) => sel.select('.domain').attr('stroke', '#3f3f46'))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    g.append('g')
      .call(yAxis)
      .call((sel) => sel.select('.domain').attr('stroke', '#3f3f46'))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    // Cells
    const cellGroups = g
      .selectAll('g.matrix-cell')
      .data(surfaceMatrix.cells)
      .enter()
      .append('g')
      .attr('class', 'matrix-cell')
      .attr('transform', (d) => `translate(${xScale(d.colKey) || 0},${yScale(d.rowKey) || 0})`)
      .style('cursor', 'pointer')
      .on('mouseenter', (_, d) => setHoveredCell(d))
      .on('mouseleave', () => setHoveredCell(null))
      .on('click', (_, d) => {
        if (matrixMode === 'time_momentum') {
          setMomentumScore(d.rowVal);
          setDte(d.colVal);
        } else if (matrixMode === 'vol_momentum') {
          setBaseVol(d.rowVal);
          setMomentumScore(d.colVal);
        } else {
          setStrike(d.rowVal);
          setDte(d.colVal);
        }
      });

    cellGroups
      .append('rect')
      .attr('width', xScale.bandwidth())
      .attr('height', yScale.bandwidth())
      .attr('rx', 4)
      .attr('fill', (d) => colorScale(d.edgeDollar))
      .attr('stroke', (d) => {
        if (matrixMode === 'time_momentum') {
          return Math.abs(d.rowVal - momentumScore) < 0.16 && Math.abs(d.colVal - dte) < 5
            ? '#fbbf24'
            : '#27272a';
        }
        if (matrixMode === 'vol_momentum') {
          return Math.abs(d.rowVal - baseVol) < 0.045 && Math.abs(d.colVal - momentumScore) < 0.16
            ? '#fbbf24'
            : '#27272a';
        }
        return Math.abs(d.rowVal - strike) < safeSpot * 0.025 && Math.abs(d.colVal - dte) < 5
          ? '#fbbf24'
          : '#27272a';
      })
      .attr('stroke-width', (d) => {
        const isCurrent =
          matrixMode === 'time_momentum'
            ? Math.abs(d.rowVal - momentumScore) < 0.16 && Math.abs(d.colVal - dte) < 5
            : matrixMode === 'vol_momentum'
              ? Math.abs(d.rowVal - baseVol) < 0.045 && Math.abs(d.colVal - momentumScore) < 0.16
              : Math.abs(d.rowVal - strike) < safeSpot * 0.025 && Math.abs(d.colVal - dte) < 5;
        return isCurrent ? 2 : 1;
      });

    if (xScale.bandwidth() >= 44) {
      cellGroups
        .append('text')
        .attr('x', xScale.bandwidth() / 2)
        .attr('y', yScale.bandwidth() / 2 - 2)
        .attr('text-anchor', 'middle')
        .attr('dominant-baseline', 'middle')
        .attr('fill', '#f4f4f5')
        .attr('font-family', 'monospace')
        .attr('font-size', '10px')
        .attr('font-weight', '700')
        .text((d) => `$${d.tvmPrice.toFixed(2)}`);

      cellGroups
        .append('text')
        .attr('x', xScale.bandwidth() / 2)
        .attr('y', yScale.bandwidth() / 2 + 10)
        .attr('text-anchor', 'middle')
        .attr('dominant-baseline', 'middle')
        .attr('fill', (d) => (d.edgeDollar >= 0 ? '#6ee7b7' : '#fda4af'))
        .attr('font-family', 'monospace')
        .attr('font-size', '9px')
        .text((d) => `${d.edgeDollar >= 0 ? '+' : ''}${d.edgeDollar.toFixed(2)}`);
    }

    // Axis Title Labels
    g.append('text')
      .attr('x', innerW / 2)
      .attr('y', innerH + 32)
      .attr('text-anchor', 'middle')
      .attr('fill', '#71717a')
      .attr('font-size', '10px')
      .text(matrixMode === 'vol_momentum' ? 'Momentum Index (M)' : 'Days to Expiration (Time)');

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -innerH / 2)
      .attr('y', -48)
      .attr('text-anchor', 'middle')
      .attr('fill', '#71717a')
      .attr('font-size', '10px')
      .text(
        matrixMode === 'time_momentum'
          ? 'Momentum (M)'
          : matrixMode === 'vol_momentum'
            ? 'Volatility'
            : 'Strike Price'
      );
  }, [surfaceMatrix, heatmapWidth, matrixMode, momentumScore, dte, baseVol, strike, safeSpot]);

  // --- D3 Chart 2: DTE Time-Decay & Momentum Convergence ---
  useEffect(() => {
    if (!dteSvgRef.current || dteCurve.length === 0) return;

    const svg = d3.select(dteSvgRef.current);
    svg.selectAll('*').remove();

    const width = Math.max(300, dteWidth);
    const height = 240;
    const margin = { top: 18, right: 20, bottom: 34, left: 52 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const xScale = d3.scaleLinear().domain([1, 180]).range([0, innerW]);
    const allPrices = dteCurve.flatMap((d) => [d.tvmPrice, d.bsmPrice]);
    const yMax = Math.max(1, (d3.max(allPrices) || 10) * 1.12);
    const yScale = d3.scaleLinear().domain([0, yMax]).range([innerH, 0]);

    // Grid
    g.append('g')
      .call(d3.axisLeft(yScale).ticks(5).tickSize(-innerW).tickFormat(() => ''))
      .selectAll('line')
      .attr('stroke', '#27272a')
      .attr('stroke-dasharray', '2,2');

    // Area between BSM and TVM representing Momentum + Vol Term Edge
    const edgeArea = d3
      .area<TVMDteCurvePoint>()
      .x((d) => xScale(d.dte))
      .y0((d) => yScale(d.bsmPrice))
      .y1((d) => yScale(d.tvmPrice))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(dteCurve)
      .attr('d', edgeArea)
      .attr('fill', valuation.totalEdgeDollar >= 0 ? '#10b981' : '#f43f5e')
      .attr('opacity', 0.16);

    // BSM dashed baseline
    const bsmLine = d3
      .line<TVMDteCurvePoint>()
      .x((d) => xScale(d.dte))
      .y((d) => yScale(d.bsmPrice))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(dteCurve)
      .attr('d', bsmLine)
      .attr('fill', 'none')
      .attr('stroke', '#71717a')
      .attr('stroke-width', 1.75)
      .attr('stroke-dasharray', '4,3');

    // TVM primary curve
    const tvmLine = d3
      .line<TVMDteCurvePoint>()
      .x((d) => xScale(d.dte))
      .y((d) => yScale(d.tvmPrice))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(dteCurve)
      .attr('d', tvmLine)
      .attr('fill', 'none')
      .attr('stroke', '#34d399')
      .attr('stroke-width', 2.5);

    // Current active DTE marker
    const curX = xScale(Math.min(180, Math.max(1, dte)));
    g.append('line')
      .attr('x1', curX)
      .attr('x2', curX)
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', '#f59e0b')
      .attr('stroke-width', 1.25)
      .attr('stroke-dasharray', '3,3');

    g.append('circle')
      .attr('cx', curX)
      .attr('cy', yScale(valuation.tvmPrice))
      .attr('r', 4.5)
      .attr('fill', '#f59e0b')
      .attr('stroke', '#09090b')
      .attr('stroke-width', 1.5);

    // Axes
    g.append('g')
      .attr('transform', `translate(0,${innerH})`)
      .call(d3.axisBottom(xScale).ticks(6).tickFormat((d) => `${d}D`))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    g.append('g')
      .call(d3.axisLeft(yScale).ticks(5).tickFormat((d) => `$${d}`))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    const focusLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', '#e4e4e7')
      .attr('stroke-width', 1)
      .style('opacity', 0);

    g.append('rect')
      .attr('width', innerW)
      .attr('height', innerH)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mousemove', (event) => {
        const [mx] = d3.pointer(event);
        const targetDte = xScale.invert(mx);
        const nearest = dteCurve.reduce((prev, curr) =>
          Math.abs(curr.dte - targetDte) < Math.abs(prev.dte - targetDte) ? curr : prev
        );
        focusLine.attr('x1', xScale(nearest.dte)).attr('x2', xScale(nearest.dte)).style('opacity', 0.7);
        setHoveredDtePoint(nearest);
      })
      .on('mouseleave', () => {
        focusLine.style('opacity', 0);
        setHoveredDtePoint(null);
      });
  }, [dteCurve, dteWidth, dte, valuation.tvmPrice, valuation.totalEdgeDollar]);

  // --- D3 Chart 3: Spot Sensitivity Across Momentum Regimes ---
  useEffect(() => {
    if (!spotSvgRef.current || spotCurve.length === 0) return;

    const svg = d3.select(spotSvgRef.current);
    svg.selectAll('*').remove();

    const width = Math.max(300, spotWidth);
    const height = 240;
    const margin = { top: 18, right: 20, bottom: 34, left: 52 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const xExtent = d3.extent(spotCurve, (d) => d.spot) as [number, number];
    const xScale = d3.scaleLinear().domain(xExtent).range([0, innerW]);

    const yMax = Math.max(
      1,
      (d3.max(spotCurve, (d) => Math.max(d.bullMomentumPrice, d.bearMomentumPrice, d.activeTvmPrice)) || 10) * 1.08
    );
    const yScale = d3.scaleLinear().domain([0, yMax]).range([innerH, 0]);

    g.append('g')
      .call(d3.axisLeft(yScale).ticks(5).tickSize(-innerW).tickFormat(() => ''))
      .selectAll('line')
      .attr('stroke', '#27272a')
      .attr('stroke-dasharray', '2,2');

    // Envelope between Bear and Bull momentum regimes
    const envelopeArea = d3
      .area<TVMSpotCurvePoint>()
      .x((d) => xScale(d.spot))
      .y0((d) => yScale(Math.min(d.bullMomentumPrice, d.bearMomentumPrice)))
      .y1((d) => yScale(Math.max(d.bullMomentumPrice, d.bearMomentumPrice)))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(spotCurve)
      .attr('d', envelopeArea)
      .attr('fill', '#38bdf8')
      .attr('opacity', 0.10);

    const drawCurve = (
      accessor: (d: TVMSpotCurvePoint) => number,
      stroke: string,
      strokeWidth: number,
      dash?: string
    ) => {
      const lineGen = d3
        .line<TVMSpotCurvePoint>()
        .x((d) => xScale(d.spot))
        .y((d) => yScale(accessor(d)))
        .curve(d3.curveMonotoneX);

      const path = g
        .append('path')
        .datum(spotCurve)
        .attr('d', lineGen)
        .attr('fill', 'none')
        .attr('stroke', stroke)
        .attr('stroke-width', strokeWidth);
      if (dash) path.attr('stroke-dasharray', dash);
    };

    drawCurve((d) => d.expiryIntrinsic, '#52525b', 1.25, '2,2');
    drawCurve((d) => d.bearMomentumPrice, '#f43f5e', 1.4, '4,3');
    drawCurve((d) => d.bullMomentumPrice, '#10b981', 1.4, '4,3');
    drawCurve((d) => d.bsmPrice, '#a1a1aa', 1.5, '2,3');
    drawCurve((d) => d.activeTvmPrice, '#38bdf8', 2.6);

    // Current Spot marker
    const curSpotX = xScale(safeSpot);
    g.append('line')
      .attr('x1', curSpotX)
      .attr('x2', curSpotX)
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', '#f59e0b')
      .attr('stroke-width', 1.25)
      .attr('stroke-dasharray', '3,3');

    g.append('g')
      .attr('transform', `translate(0,${innerH})`)
      .call(d3.axisBottom(xScale).ticks(6).tickFormat((d) => `$${d}`))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    g.append('g')
      .call(d3.axisLeft(yScale).ticks(5).tickFormat((d) => `$${d}`))
      .selectAll('text')
      .attr('fill', '#a1a1aa')
      .attr('font-family', 'monospace')
      .attr('font-size', '10px');

    const focusLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', '#e4e4e7')
      .attr('stroke-width', 1)
      .style('opacity', 0);

    g.append('rect')
      .attr('width', innerW)
      .attr('height', innerH)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mousemove', (event) => {
        const [mx] = d3.pointer(event);
        const sTarget = xScale.invert(mx);
        const nearest = spotCurve.reduce((prev, curr) =>
          Math.abs(curr.spot - sTarget) < Math.abs(prev.spot - sTarget) ? curr : prev
        );
        focusLine.attr('x1', xScale(nearest.spot)).attr('x2', xScale(nearest.spot)).style('opacity', 0.7);
        setHoveredSpotPoint(nearest);
      })
      .on('mouseleave', () => {
        focusLine.style('opacity', 0);
        setHoveredSpotPoint(null);
      });
  }, [spotCurve, spotWidth, safeSpot]);

  const momentumTone =
    momentumScore >= 0.2
      ? 'text-emerald-400'
      : momentumScore <= -0.2
        ? 'text-rose-400'
        : 'text-zinc-200';

  return (
    <div className="space-y-6">
      {/* 1. Workspace Header & KPI Valuation Strip */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-zinc-800">
          <div className="space-y-1">
            <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Time, Volatility &amp; Momentum Options Pricing Model
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
              <span className="text-zinc-100 font-semibold">{ticker}</span>
              <span aria-hidden="true">·</span>
              <span>Spot ${safeSpot.toFixed(2)}</span>
              <span aria-hidden="true">·</span>
              <span>20D Realized Vol {(calibration.realizedVol20d * 100).toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>EWMA {(calibration.ewmaVol * 100).toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>RSI(14) {calibration.rsi14.toFixed(1)}</span>
              <span aria-hidden="true">·</span>
              <span className={momentumTone}>{calibration.regimeLabel}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Call / Put Segmented Switch */}
            <div className="flex items-center p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
              <button
                type="button"
                onClick={() => setOptionType('call')}
                className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  optionType === 'call'
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Call Option
              </button>
              <button
                type="button"
                onClick={() => setOptionType('put')}
                className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  optionType === 'put'
                    ? 'bg-rose-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Put Option
              </button>
            </div>

            <button
              type="button"
              onClick={handleSyncCalibrated}
              className="px-3.5 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5 text-emerald-400" />
              <span>Sync Market Calibration</span>
            </button>
          </div>
        </div>

        {/* 5-Column Single-Elevation KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 divide-y lg:divide-y-0 lg:divide-x divide-zinc-800">
          <div className="pt-2 lg:pt-0 lg:pr-4">
            <span className="text-xs text-zinc-400 block">TVM Model Fair Value</span>
            <div className="text-2xl font-bold text-white font-mono tabular-nums mt-0.5">
              ${valuation.tvmPrice.toFixed(2)}
            </div>
            <div className="text-xs font-mono tabular-nums mt-1 text-zinc-400">
              BSM ${valuation.bsmPrice.toFixed(2)} ·{' '}
              <span className={valuation.totalEdgeDollar >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                {valuation.totalEdgeDollar >= 0 ? '+' : ''}${valuation.totalEdgeDollar.toFixed(2)} ({valuation.totalEdgePct >= 0 ? '+' : ''}{valuation.totalEdgePct.toFixed(1)}%)
              </span>
            </div>
          </div>

          <div className="pt-3 lg:pt-0 lg:px-4">
            <span className="text-xs text-zinc-400 block">Effective Skew Vol</span>
            <div className="text-2xl font-bold text-cyan-400 font-mono tabular-nums mt-0.5">
              {(valuation.effectiveVol * 100).toFixed(2)}%
            </div>
            <div className="text-xs font-mono tabular-nums mt-1 text-zinc-400">
              Term {(valuation.termVol * 100).toFixed(1)}% · Base {(baseVol * 100).toFixed(1)}%
            </div>
          </div>

          <div className="pt-3 lg:pt-0 lg:px-4">
            <span className="text-xs text-zinc-400 block">Momentum Adjusted Drift</span>
            <div className={`text-2xl font-bold font-mono tabular-nums mt-0.5 ${valuation.adjustedDriftAnnual >= riskFreeRate ? 'text-emerald-400' : 'text-rose-400'}`}>
              {valuation.adjustedDriftAnnual >= 0 ? '+' : ''}
              {(valuation.adjustedDriftAnnual * 100).toFixed(2)}%
            </div>
            <div className="text-xs font-mono tabular-nums mt-1 text-zinc-400">
              Decay {(valuation.momentumDecayFactor * 100).toFixed(0)}% · Prob ITM{' '}
              <span className="text-zinc-200">{valuation.probItmTVM.toFixed(1)}%</span>
            </div>
          </div>

          <div className="pt-3 lg:pt-0 lg:px-4">
            <span className="text-xs text-zinc-400 block">Delta &amp; Daily Theta</span>
            <div className="text-2xl font-bold text-white font-mono tabular-nums mt-0.5">
              {valuation.greeks.delta.toFixed(3)} <span className="text-sm font-normal text-zinc-400">Δ</span>
            </div>
            <div className="text-xs font-mono tabular-nums mt-1 text-zinc-400">
              Theta <span className="text-rose-400">${valuation.greeks.theta.toFixed(3)}/d</span> · Gamma {valuation.greeks.gamma.toFixed(4)}
            </div>
          </div>

          <div className="pt-3 lg:pt-0 lg:pl-4 col-span-2 lg:col-span-1">
            <span className="text-xs text-zinc-400 block">Vega &amp; Momo (Ψ)</span>
            <div className={`text-2xl font-bold font-mono tabular-nums mt-0.5 ${valuation.greeks.momo >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {valuation.greeks.momo >= 0 ? '+' : ''}${valuation.greeks.momo.toFixed(3)}
            </div>
            <div className="text-xs font-mono tabular-nums mt-1 text-zinc-400">
              Per +0.10 Mom · Vega ${valuation.greeks.vega.toFixed(3)}/1%
            </div>
          </div>
        </div>

        {/* Additive Value Attribution Bridge */}
        <div className="pt-4 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-3 text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-3 text-zinc-300">
            <span className="font-sans font-medium text-zinc-400">Valuation Bridge:</span>
            <span>
              Intrinsic <strong className="text-white">${valuation.intrinsicValue.toFixed(2)}</strong>
            </span>
            <span className="text-zinc-600">+</span>
            <span>
              BSM Time·Vol <strong className="text-zinc-200">${valuation.bsmTimeValue.toFixed(2)}</strong>
            </span>
            <span className="text-zinc-600">+</span>
            <span>
              Vol Skew &amp; Term{' '}
              <strong className={valuation.volTermSkewContribution >= 0 ? 'text-cyan-400' : 'text-amber-400'}>
                {valuation.volTermSkewContribution >= 0 ? '+' : '-'}${Math.abs(valuation.volTermSkewContribution).toFixed(2)}
              </strong>
            </span>
            <span className="text-zinc-600">+</span>
            <span>
              Momentum &amp; Tail Skew{' '}
              <strong className={valuation.momentumContribution >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {valuation.momentumContribution >= 0 ? '+' : '-'}${Math.abs(valuation.momentumContribution).toFixed(2)}
              </strong>
            </span>
            <span className="text-zinc-600">=</span>
            <span className="text-white font-bold">
              ${valuation.tvmPrice.toFixed(2)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => applyPreset('calibrated')}
              className="px-2.5 py-1 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 font-sans transition-colors"
            >
              Calibrated
            </button>
            <button
              type="button"
              onClick={() => applyPreset('bull_breakout')}
              className="px-2.5 py-1 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-emerald-400 font-sans transition-colors"
            >
              Bull Breakout
            </button>
            <button
              type="button"
              onClick={() => applyPreset('bear_crash')}
              className="px-2.5 py-1 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-rose-400 font-sans transition-colors"
            >
              Crash Skew
            </button>
            <button
              type="button"
              onClick={() => applyPreset('pure_bsm')}
              className="px-2.5 py-1 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-400 font-sans transition-colors"
            >
              Pure BSM
            </button>
          </div>
        </div>
      </section>

      {/* 2. Interactive Three-Factor Controls (Time, Volatility, Momentum) */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 divide-y lg:divide-y-0 lg:divide-x divide-zinc-800">
          {/* Factor 1: Time Horizon & Strike */}
          <div className="space-y-4 lg:pr-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400" />
                <span>Time Horizon &amp; Contract</span>
              </h3>
              <button
                type="button"
                onClick={() => setStrike(Math.round(safeSpot))}
                className="text-xs font-mono text-amber-400 hover:underline"
              >
                Snap ATM (${Math.round(safeSpot)})
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Strike Price (K)</span>
                <span className="text-white font-semibold">
                  ${strike.toFixed(2)} ({(((strike - safeSpot) / safeSpot) * 100).toFixed(1)}%)
                </span>
              </div>
              <input
                type="range"
                min={Math.max(1, Number((safeSpot * 0.7).toFixed(1)))}
                max={Number((safeSpot * 1.3).toFixed(1))}
                step={safeSpot >= 100 ? 1 : 0.25}
                value={strike}
                onChange={(e) => setStrike(Number(e.target.value))}
                className="w-full accent-amber-500 cursor-pointer"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Days to Expiration (DTE)</span>
                <span className="text-white font-semibold">{dte} Days</span>
              </div>
              <input
                type="range"
                min={1}
                max={180}
                step={1}
                value={dte}
                onChange={(e) => setDte(Number(e.target.value))}
                className="w-full accent-amber-500 cursor-pointer"
              />
              <div className="flex items-center gap-1 pt-1">
                {[7, 14, 30, 45, 90, 180].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDte(d)}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                      dte === d
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 font-semibold'
                        : 'bg-zinc-950 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {d}D
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Momentum Decay Half-Life (τ)</span>
                <span className="text-white font-semibold">{momentumHalfLifeDays}D</span>
              </div>
              <input
                type="range"
                min={5}
                max={90}
                step={1}
                value={momentumHalfLifeDays}
                onChange={(e) => setMomentumHalfLifeDays(Number(e.target.value))}
                className="w-full accent-amber-500 cursor-pointer"
              />
            </div>
          </div>

          {/* Factor 2: Volatility Surface & Skew */}
          <div className="space-y-4 pt-5 lg:pt-0 lg:px-5">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              <span>Volatility &amp; Skew Structure</span>
            </h3>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Base Implied Volatility (σ)</span>
                <span className="text-cyan-400 font-semibold">{(baseVol * 100).toFixed(1)}%</span>
              </div>
              <input
                type="range"
                min={0.08}
                max={1.25}
                step={0.01}
                value={baseVol}
                onChange={(e) => setBaseVol(Number(e.target.value))}
                className="w-full accent-cyan-500 cursor-pointer"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Short-Term EWMA Vol</span>
                <span className="text-white font-semibold">{(ewmaVol * 100).toFixed(1)}%</span>
              </div>
              <input
                type="range"
                min={0.08}
                max={1.40}
                step={0.01}
                value={ewmaVol}
                onChange={(e) => setEwmaVol(Number(e.target.value))}
                className="w-full accent-cyan-500 cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono tabular-nums">
                  <span className="text-zinc-400">Skew Slope (β)</span>
                  <span className="text-white font-semibold">{skewBeta.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={-0.35}
                  max={0.20}
                  step={0.01}
                  value={skewBeta}
                  onChange={(e) => setSkewBeta(Number(e.target.value))}
                  className="w-full accent-cyan-500 cursor-pointer"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono tabular-nums">
                  <span className="text-zinc-400">Smile Convexity</span>
                  <span className="text-white font-semibold">{volConvexity.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.80}
                  step={0.02}
                  value={volConvexity}
                  onChange={(e) => setVolConvexity(Number(e.target.value))}
                  className="w-full accent-cyan-500 cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Factor 3: Momentum Drift & Conviction */}
          <div className="space-y-4 pt-5 lg:pt-0 lg:pl-5">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Zap className="w-4 h-4 text-emerald-400" />
              <span>Momentum Drift &amp; Tail Tilt</span>
            </h3>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Normalized Momentum (M)</span>
                <span className={`font-semibold ${momentumTone}`}>
                  {momentumScore >= 0 ? '+' : ''}{momentumScore.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={-1.0}
                max={1.0}
                step={0.05}
                value={momentumScore}
                onChange={(e) => setMomentumScore(Number(e.target.value))}
                className="w-full accent-emerald-500 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono text-zinc-500">
                <span>Bear -1.0</span>
                <span>Neutral 0.0</span>
                <span>Bull +1.0</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-zinc-400">Momentum Conviction (α)</span>
                <span className="text-white font-semibold">{momentumWeight.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={momentumWeight}
                onChange={(e) => setMomentumWeight(Number(e.target.value))}
                className="w-full accent-emerald-500 cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono tabular-nums">
                  <span className="text-zinc-400">Vol Mean-Rev (κ)</span>
                  <span className="text-white font-semibold">{volMeanReversionSpeed.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={8.0}
                  step={0.5}
                  value={volMeanReversionSpeed}
                  onChange={(e) => setVolMeanReversionSpeed(Number(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono tabular-nums">
                  <span className="text-zinc-400">Risk-Free Rate</span>
                  <span className="text-white font-semibold">{(riskFreeRate * 100).toFixed(2)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.08}
                  step={0.0025}
                  value={riskFreeRate}
                  onChange={(e) => setRiskFreeRate(Number(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Interactive D3 Pricing Surface Heatmap */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-400" />
              <span>Interactive TVM Pricing Matrix Surface</span>
            </h3>
            <p className="text-xs text-zinc-400 font-mono tabular-nums mt-0.5">
              Top value: TVM fair price · Bottom value: Edge vs. BSM · Click any cell to snap contract inputs
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
            {[
              { id: 'time_momentum', label: 'Time × Momentum' },
              { id: 'vol_momentum', label: 'Vol × Momentum' },
              { id: 'strike_time', label: 'Strike × Time' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMatrixMode(tab.id as MatrixMode)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  matrixMode === tab.id
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-6 flex items-center justify-between text-xs font-mono tabular-nums text-zinc-400">
          {hoveredCell ? (
            <div className="flex flex-wrap items-center gap-3 text-zinc-200">
              <span>
                TVM Price: <strong className="text-white">${hoveredCell.tvmPrice.toFixed(2)}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>BSM Baseline: ${hoveredCell.bsmPrice.toFixed(2)}</span>
              <span aria-hidden="true">·</span>
              <span className={hoveredCell.edgeDollar >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                Edge: {hoveredCell.edgeDollar >= 0 ? '+' : ''}${hoveredCell.edgeDollar.toFixed(2)} (
                {hoveredCell.edgePct >= 0 ? '+' : ''}
                {hoveredCell.edgePct.toFixed(1)}%)
              </span>
              <span aria-hidden="true">·</span>
              <span>Eff Vol: {hoveredCell.effectiveVolPct.toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>Prob ITM: {hoveredCell.probItmPct.toFixed(1)}%</span>
            </div>
          ) : (
            <span>Hover or click any matrix coordinate to inspect exact TVM vs. BSM spread</span>
          )}
        </div>

        <div ref={heatmapWrapRef} className="w-full overflow-hidden">
          <svg ref={heatmapSvgRef} className="w-full h-[276px]" />
        </div>
      </section>

      {/* 4. Dual D3 Analytical Charts: DTE Decay vs Spot Sensitivity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart A: Time Decay & Momentum Convergence */}
        <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2 border-b border-zinc-800 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Time Decay &amp; Momentum Convergence (1D–180D)
              </h3>
              <p className="text-xs text-zinc-400 font-mono tabular-nums">
                Green line: TVM · Dashed grey: BSM · Amber marker: {dte}D
              </p>
            </div>
            {hoveredDtePoint && (
              <div className="text-right text-xs font-mono tabular-nums">
                <div className="text-white font-semibold">
                  {hoveredDtePoint.dte}D · TVM ${hoveredDtePoint.tvmPrice.toFixed(2)}
                </div>
                <div className="text-zinc-400">
                  BSM ${hoveredDtePoint.bsmPrice.toFixed(2)} · Decay {hoveredDtePoint.decayFactorPct}%
                </div>
              </div>
            )}
          </div>
          <div ref={dteWrapRef} className="w-full overflow-hidden">
            <svg ref={dteSvgRef} className="w-full h-[240px]" />
          </div>
        </section>

        {/* Chart B: Spot Sensitivity Across Momentum Regimes */}
        <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2 border-b border-zinc-800 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Spot Sensitivity Across Momentum Regimes
              </h3>
              <p className="text-xs text-zinc-400 font-mono tabular-nums">
                Cyan: Active TVM · Green: Bull (+0.75) · Rose: Bear (-0.75)
              </p>
            </div>
            {hoveredSpotPoint && (
              <div className="text-right text-xs font-mono tabular-nums">
                <div className="text-white font-semibold">
                  Spot ${hoveredSpotPoint.spot.toFixed(2)} ({hoveredSpotPoint.pctMove >= 0 ? '+' : ''}
                  {hoveredSpotPoint.pctMove.toFixed(1)}%)
                </div>
                <div className="text-cyan-400">
                  TVM ${hoveredSpotPoint.activeTvmPrice.toFixed(2)} vs BSM ${hoveredSpotPoint.bsmPrice.toFixed(2)}
                </div>
              </div>
            )}
          </div>
          <div ref={spotWrapRef} className="w-full overflow-hidden">
            <svg ref={spotSvgRef} className="w-full h-[240px]" />
          </div>
        </section>
      </div>

      {/* 5. Strike Matrix Comparison Table */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Strike Valuation Ladder ({dte}D {optionType.toUpperCase()} · {ticker})
            </h3>
            <p className="text-xs text-zinc-400 font-mono tabular-nums">
              Click any strike row to inspect full attribution and surface sensitivities
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-zinc-400">
            Selected Strike: <strong className="text-white">${strike.toFixed(2)}</strong>
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-400">
                <th className="py-2.5 px-3 font-sans font-medium">Strike</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Moneyness</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Eff. Vol</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">BSM Price</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">TVM Fair Price</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Edge ($ / %)</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Prob ITM</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Delta (Δ)</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Theta (Θ)</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Vega (ν)</th>
                <th className="py-2.5 px-3 text-right font-sans font-medium">Momo (Ψ)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {strikeChain.map((row) => {
                const isSelected = Math.abs(row.strike - strike) < 0.01;
                return (
                  <tr
                    key={row.strike}
                    onClick={() => setStrike(row.strike)}
                    className={`h-10 cursor-pointer transition-colors ${
                      isSelected ? 'bg-emerald-500/10' : 'hover:bg-zinc-950/60'
                    }`}
                  >
                    <td className="py-2 px-3 font-semibold text-white">
                      ${row.strike.toFixed(2)}
                      {row.isATM && (
                        <span className="ml-2 text-[10px] text-amber-400 font-normal">ATM</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-400">
                      {row.moneynessPct >= 0 ? '+' : ''}
                      {row.moneynessPct.toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 text-right text-cyan-400">
                      {row.effectiveVolPct.toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-300">
                      ${row.bsmPrice.toFixed(2)}
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-white">
                      ${row.tvmPrice.toFixed(2)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        row.edgeDollar >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {row.edgeDollar >= 0 ? '+' : ''}${row.edgeDollar.toFixed(2)} ({row.edgePct >= 0 ? '+' : ''}
                      {row.edgePct.toFixed(1)}%)
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-300">
                      {row.probItmTVM.toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-200">{row.delta.toFixed(3)}</td>
                    <td className="py-2 px-3 text-right text-rose-400">${row.theta.toFixed(3)}</td>
                    <td className="py-2 px-3 text-right text-zinc-300">${row.vega.toFixed(3)}</td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        row.momo >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {row.momo >= 0 ? '+' : ''}${row.momo.toFixed(3)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

export default TimeVolMomentumOptionsEngine;
