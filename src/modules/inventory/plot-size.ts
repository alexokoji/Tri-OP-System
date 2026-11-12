/** Plot size classes. A plot inside the company's standard range (inclusive) is standard; smaller is mini; larger is premium.
 *  The range is a company setting (Admin > Settings); until it is set it is 450 to 465 sqm. */
export const DEFAULT_STANDARD_PLOT = { min: 450, max: 465 };
export type SizeClass = 'mini' | 'standard' | 'premium';

export function standardBand(settings: any): { min: number; max: number } {
  const min = Number(settings?.standard_plot_min_sqm), max = Number(settings?.standard_plot_max_sqm);
  return Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min ? { min, max } : { ...DEFAULT_STANDARD_PLOT };
}
export function sizeClass(sqm: number | string, band: { min: number; max: number }): SizeClass {
  const n = Number(sqm);
  return n < band.min ? 'mini' : n > band.max ? 'premium' : 'standard';
}
