import { REGISTER_SPECS } from "@soilmon/shared";

/** Indeks register (urutan REGISTER_SPECS) yang tampil besar di kartu node, dalam urutan tampil. */
export const PRIMARY_REGISTERS = [0, 1, 3, 2] as const;
/** N, P, K: tampil lebih kecil di bawah metrik utama. */
export const SECONDARY_REGISTERS = [4, 5, 6] as const;

/** Semua register dalam urutan tampil, untuk pemilih metrik di grafik. */
export const CHART_REGISTERS = [...PRIMARY_REGISTERS, ...SECONDARY_REGISTERS];

export function registerLabel(index: number): string {
  return REGISTER_SPECS[index]?.label ?? `R${index + 1}`;
}
