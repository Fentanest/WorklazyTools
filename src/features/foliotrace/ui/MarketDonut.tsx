import type { MarketSegment } from "./markets";

const CENTER = 50;
const RADIUS = 40;
const RING = 14;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Point on the ring at a circle fraction, measured clockwise from 12 o'clock. */
function point(fraction: number, radius: number): [number, number] {
  const angle = fraction * 2 * Math.PI - Math.PI / 2;
  return [CENTER + radius * Math.cos(angle), CENTER + radius * Math.sin(angle)];
}

/**
 * Decorative ring for the market shares. Sizes come from `marketSegments`; every
 * value it encodes is read from the visible legend, so the drawing stays hidden
 * from assistive technology. With no segments (shares unavailable) nothing is drawn.
 */
export function MarketDonut({ segments, center }: { segments: readonly MarketSegment[]; center: { label: string; value: string } | null }) {
  if (segments.length === 0) return null;
  const boundaries = segments.length > 1 ? segments.map(segment => segment.start) : [];
  return (
    <div className="foliotrace-market-donut">
      <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <circle className="foliotrace-market-donut-track" cx={CENTER} cy={CENTER} r={RADIUS} strokeWidth={RING} />
        {segments.map(({ market, start, end }) => (
          <circle key={market} data-market-slice={market} cx={CENTER} cy={CENTER} r={RADIUS} strokeWidth={RING}
            strokeDasharray={`${(end - start) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={-start * CIRCUMFERENCE} transform={`rotate(-90 ${CENTER} ${CENTER})`} />
        ))}
        {boundaries.map(fraction => {
          const [x1, y1] = point(fraction, RADIUS - RING / 2 - 0.5);
          const [x2, y2] = point(fraction, RADIUS + RING / 2 + 0.5);
          return <line key={fraction} className="foliotrace-market-donut-gap" x1={x1} y1={y1} x2={x2} y2={y2} />;
        })}
      </svg>
      {center && (
        <p className="foliotrace-market-donut-center" aria-hidden="true">
          <small>{center.label}</small>
          <strong className="foliotrace-num">{center.value}</strong>
        </p>
      )}
    </div>
  );
}
