import type { ReactNode } from "react";

export function Section({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel min-w-0 ${className}`}>
      {(title || right) && (
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-line">
          <h2 className="text-sm font-semibold">{title}</h2>
          <div className="flex flex-wrap items-center gap-2">{right}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Stat({ label, value, sub, className = "", big = false }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string; big?: boolean }) {
  return (
    <div className={className}>
      <div className="label">{label}</div>
      <div className={`num ${big ? "text-3xl md:text-4xl font-medium" : "text-lg"} mt-0.5 text-right`}>{value}</div>
      {sub && <div className="text-xs text-mute mt-0.5">{sub}</div>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-md border border-line p-0.5 text-xs" dir="ltr">
      {options.map((o) => (
        <button key={o.value} onClick={() => onChange(o.value)} className={`px-2.5 py-1 rounded ${value === o.value ? "bg-fg text-bg" : "text-mute hover:text-fg"}`}>{o.label}</button>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="text-[11px] text-mute">{hint}</span>}
    </label>
  );
}

export function NumInput({ value, onChange, step = 1, min, max, suffix }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <div className="relative">
      <input type="number" inputMode="decimal" dir="ltr" className="input num text-left pr-8" value={Number.isFinite(value) ? value : ""} step={step} min={min} max={max}
        onChange={(e) => onChange(e.target.value === "" ? NaN : +e.target.value)} />
      {suffix && <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-mute">{suffix}</span>}
    </div>
  );
}

export function Badge({ children, tone = "mute" }: { children: ReactNode; tone?: "up" | "down" | "warn" | "mute" | "info" }) {
  const c = { up: "text-up border-up/40", down: "text-down border-down/40", warn: "text-warn border-warn/40", mute: "text-mute border-line", info: "text-info border-info/40" }[tone];
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${c}`}>{children}</span>;
}

export function Loading({ label = "טוען נתונים…" }: { label?: string }) {
  return <div className="text-sm text-mute py-10 text-center">{label}</div>;
}
export function ErrorBox({ error }: { error: string }) {
  return <div className="panel border-down/40 text-down text-sm p-3">שגיאה: {error}</div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="text-sm text-mute py-8 text-center">{children}</div>;
}
