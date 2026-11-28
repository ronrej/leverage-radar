import { useEffect, useRef } from "react";
import {
  createChart, ColorType, CrosshairMode, LineStyle, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type Range,
} from "lightweight-charts";

export interface SeriesSpec {
  type: "line" | "area" | "candle" | "histogram" | "zones";
  data: { time: string; value?: number; open?: number; high?: number; low?: number; close?: number; color?: string }[];
  color?: string; title?: string; lineWidth?: 1 | 2 | 3;
  priceLines?: { price: number; color?: string; title?: string }[];
  markers?: SeriesMarker<Time>[];
  priceFormat?: "percent" | "price" | "x" | "usd0";
  step?: boolean;
}

const css = (v: string) => `rgb(${getComputedStyle(document.documentElement).getPropertyValue(v).trim().replace(/ /g, ",")})`;
const fmt = (k?: SeriesSpec["priceFormat"]) =>
  k === "percent" ? { type: "custom" as const, formatter: (p: number) => `${(p * 100).toFixed(0)}%`, minMove: 0.001 }
  : k === "usd0" ? { type: "custom" as const, formatter: (p: number) => `$${Math.round(p).toLocaleString("en-US")}`, minMove: 1 }
  : k === "x" ? { type: "custom" as const, formatter: (p: number) => `${p.toFixed(2)}x`, minMove: 0.01 }
  : { type: "price" as const, precision: 2, minMove: 0.01 };

// Simple cross-chart sync bus
const listeners = new Set<(r: Range<Time> | null, src: IChartApi) => void>();

export function TimeChart({ series, height = 260, range, sync = false, logScale = false }: { series: SeriesSpec[]; height?: number; range?: { from: string; to: string } | null; sync?: boolean; logScale?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const build = () => {
      chartRef.current?.remove();
      const chart = createChart(el.current!, {
        autoSize: true,
        layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: css("--mute"), fontFamily: "JetBrains Mono, monospace", fontSize: 11 },
        grid: { vertLines: { color: css("--line") }, horzLines: { color: css("--line") } },
        rightPriceScale: { borderColor: css("--line"), mode: logScale ? 1 : 0 },
        timeScale: { borderColor: css("--line"), timeVisible: false },
        crosshair: { mode: CrosshairMode.Normal },
        localization: { locale: "en-US" },
      });
      chartRef.current = chart;
      for (const s of series) {
        let api: ISeriesApi<"Line" | "Area" | "Candlestick" | "Histogram">;
        const color = s.color ?? css("--fg");
        if (s.type === "candle") {
          api = chart.addCandlestickSeries({ upColor: css("--up"), downColor: css("--down"), wickUpColor: css("--up"), wickDownColor: css("--down"), borderVisible: false });
        } else if (s.type === "area") {
          api = chart.addAreaSeries({ lineColor: color, topColor: color.replace("rgb", "rgba").replace(")", ",0.25)"), bottomColor: "transparent", lineWidth: s.lineWidth ?? 2, priceFormat: fmt(s.priceFormat), title: s.title });
        } else if (s.type === "histogram") {
          api = chart.addHistogramSeries({ color, priceFormat: fmt(s.priceFormat), title: s.title });
        } else if (s.type === "zones") {
          api = chart.addHistogramSeries({ priceScaleId: "zones", priceLineVisible: false, lastValueVisible: false });
          chart.priceScale("zones").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
        } else {
          api = chart.addLineSeries({ color, lineWidth: s.lineWidth ?? 2, priceFormat: fmt(s.priceFormat), title: s.title, lineType: s.step ? 1 : 0, priceLineVisible: false });
        }
        api.setData(s.data as never);
        s.priceLines?.forEach((p) => api.createPriceLine({ price: p.price, color: p.color ?? css("--mute"), lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: p.title ?? "" }));
        if (s.markers?.length) api.setMarkers(s.markers);
      }
      if (range) chart.timeScale().setVisibleRange({ from: range.from as Time, to: range.to as Time });
      else chart.timeScale().fitContent();
      if (sync) {
        // sync by TIME (not bar index) so charts with different data lengths stay aligned
        let lock = false;
        const mine = (r: Range<Time> | null, src: IChartApi) => { if (src === chart || !r || lock) return; lock = true; try { chart.timeScale().setVisibleRange(r); } catch { /* empty chart */ } lock = false; };
        listeners.add(mine);
        chart.timeScale().subscribeVisibleTimeRangeChange((r) => { if (lock) return; lock = true; listeners.forEach((l) => l(r, chart)); lock = false; });
        return () => listeners.delete(mine);
      }
    };
    let cleanup = build();
    const onTheme = () => { cleanup?.(); cleanup = build(); };
    window.addEventListener("lr-theme", onTheme);
    return () => { window.removeEventListener("lr-theme", onTheme); cleanup?.(); chartRef.current?.remove(); chartRef.current = null; };
  }, [series, range, sync, logScale]);

  return <div dir="ltr" ref={el} style={{ height }} className="w-full" />;
}

export const themeColor = css;
