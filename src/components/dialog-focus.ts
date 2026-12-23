/**
 * Próximo índice de foco dentro do diálogo (puro, testável).
 * Tab avança e volta ao primeiro; Shift+Tab recua e vai ao último.
 * Foco fora do diálogo (índice -1) entra pelo primeiro (ou último, com Shift).
 * Sem elementos focáveis: -1 (o painel recebe o foco).
 */
export function nextFocusIndex(
  count: number,
  current: number,
  back: boolean,
): number {
  if (count <= 0) return -1;
  if (current < 0) return back ? count - 1 : 0;
  return back ? (current - 1 + count) % count : (current + 1) % count;
}
