// Выносливость в бою с монстром (GDD §3.12.2): ход дороже остатка ⚡ заменяется блоком.

/** Выносливости хватает только на блок: любая атака дороже остатка. Нет цен (старый ответ) — false. */
export function onlyBlock(stamina: number, cost: { melee: number; ranged: number } | undefined): boolean {
  return Boolean(cost) && stamina < Math.min(cost!.melee, cost!.ranged);
}
