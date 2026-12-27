/**
 * The objective a scan resolution corresponds to, for people who think in
 * objectives rather than µm/px (#263). By the usual scanner convention a 40×
 * objective gives about 0.25 µm/px, so the equivalent is 10 / mpp. Values
 * within 15 % of a standard objective are shown as that objective; others are
 * rounded. It is an equivalent, not the lens the slide was scanned with.
 */

const OBJECTIVES = [1.25, 2.5, 5, 10, 20, 40, 60, 80, 100];

export function objectiveEquivalent(mpp: number): string | null {
  if (!(mpp > 0) || !Number.isFinite(mpp)) return null;
  const mag = 10 / mpp;
  const near = OBJECTIVES.find((o) => Math.abs(mag - o) / o <= 0.15);
  const v = near ?? (mag >= 10 ? Math.round(mag) : Math.round(mag * 10) / 10);
  return `≈ ${v}× objective`;
}

/** "4.000 µm/px (≈ 2.5× objective)" with the given decimals. */
export function mppText(mpp: number, digits: number): string {
  const eq = objectiveEquivalent(mpp);
  return `${mpp.toFixed(digits)} µm/px${eq ? ` (${eq})` : ''}`;
}
