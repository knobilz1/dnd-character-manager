import { getClassStartingEquipment } from '../data/startingEquipment';
import { getBackground } from '../data/backgrounds';
import { getItemByName, getPackContents } from '../data/items';
import type { InventoryItem, ItemCategory } from '../types';

/**
 * Starting equipment + gold from a class's package choices and a background's
 * kit — the ONE builder both paths share. It used to live inline inside
 * StepEquipment's effect, which meant it only ran when the player walked
 * through that step: "make one for me" skipped it, and every generated
 * character arrived with an empty pack and 0 gp.
 */

function defaultId(): string {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export type Coins = { cp: number; sp: number; ep: number; gp: number; pp: number };

export interface StartingLoadout {
  inventory: InventoryItem[];
  /** Background coin + coin bundled into the chosen class package (PHB 2024's "... + 15 gp"). */
  coins: Coins;
}

const DENOM: Record<string, keyof Coins> = {
  cp: 'cp', copper: 'cp',
  sp: 'sp', silver: 'sp',
  ep: 'ep', electrum: 'ep',
  gp: 'gp', gold: 'gp',
  pp: 'pp', platinum: 'pp',
};

/**
 * Coin amounts in a background's equipment line, in every wording the books actually use:
 * a bare "15 gp", "a belt pouch containing 5 gp (Azorius 1-zino coins)", "30 gold pieces
 * recovered from the ruin of your ship", "1 sp".
 *
 * `worth` is the discriminator between money and a valuable. "a gem worth 10 gp" and "a
 * freshly-caught prize catch worth 5 gp" are OBJECTS, and counting them would hand out coin
 * the character does not have — while "10 gp worth of mixed coins" is money and must count,
 * which is why the test is `worth` BEFORE the number, not anywhere in the line.
 */
const COIN_RE = /(worth\s+)?(\d+)\s*(cp|sp|ep|gp|pp|copper|silver|electrum|gold|platinum)\b/gi;

/** A line that is nothing but money: "15 gp", or the pouch it came in. */
const COIN_ONLY_RE = /^\s*(an?\s+)?((belt\s+)?pouch|purse)\s+(containing|with|of)\b|^\s*\d+\s*(cp|sp|ep|gp|pp)\b/i;
/** Leading bare coin plus a conjunction: "5 gp and a gem worth 10 gp" -> keeps the gem. */
const LEADING_COIN_RE = /^\s*\d+\s*(cp|sp|ep|gp|pp|copper|silver|electrum|gold|platinum)\b(\s+pieces)?\s*(and\s+)?/i;

export function buildStartingLoadout(
  classId: string | undefined,
  backgroundId: string | undefined,
  equipmentChoices: Record<number, number>,
  takeGold: boolean,
  makeId: () => string = defaultId,
): StartingLoadout {
  const items: InventoryItem[] = [];

  function pushItem(name: string, quantity: number, category: string | undefined, weight: number | undefined, source: 'class' | 'background') {
    const contents = getPackContents(name);
    if (contents) {
      for (const entry of contents) {
        const tpl = getItemByName(entry.name);
        items.push({
          id: makeId(),
          name: entry.name,
          quantity: entry.quantity,
          category: tpl?.category ?? 'gear',
          weight: tpl?.weight,
          description: tpl?.description,
          source,
        });
      }
    } else {
      const template = getItemByName(name);
      items.push({
        id: makeId(),
        name,
        quantity,
        category: (category ?? template?.category ?? 'other') as ItemCategory,
        weight: weight ?? template?.weight,
        description: template?.description,
        source,
      });
    }
  }

  // Coin bundled into the chosen package (PHB 2024 packages read "... + 15 gp"). Distinct from
  // the 2014 either/or `startingGold`, which the takeGold branch skips entirely.
  const coins: Coins = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };

  const classEq = classId ? getClassStartingEquipment(classId) : undefined;
  if (classEq && !takeGold) {
    for (const f of classEq.fixed) {
      pushItem(f.name, f.quantity ?? 1, f.category, f.weight, 'class');
    }
    classEq.choices.forEach((choice, idx) => {
      const optIdx = equipmentChoices[idx];
      if (optIdx == null) return;
      const opt = choice.options[optIdx];
      if (!opt) return;
      for (const it of opt.items) {
        pushItem(it.name, it.quantity ?? 1, it.category, it.weight, 'class');
      }
      coins.gp += opt.gold ?? 0;
    });
  }

  // Background equipment (always — bg equipment is a flat list of strings).
  const bg = backgroundId ? getBackground(backgroundId) : undefined;
  if (bg) {
    for (const raw of bg.equipment) {
      const eqStr = raw.trim();

      // Coin first. The old rule matched ONLY a bare "N gp", so the 24 backgrounds that phrase
      // it as "a belt pouch containing 10 gp" handed the character zero money and an inventory
      // item literally named "a belt pouch containing 10 gp".
      let found = false;
      COIN_RE.lastIndex = 0;
      for (let m = COIN_RE.exec(eqStr); m; m = COIN_RE.exec(eqStr)) {
        if (m[1]) continue; // "worth N gp" — a valuable's price tag, not coin
        coins[DENOM[m[3].toLowerCase()]] += parseInt(m[2], 10);
        found = true;
      }

      // What, if anything, is left to carry.
      let rest = eqStr;
      if (found && COIN_ONLY_RE.test(eqStr)) {
        const stripped = eqStr.replace(LEADING_COIN_RE, '');
        // Nothing stripped means the line led with the pouch, not the number, so the whole
        // line was the money. Otherwise whatever follows the coin is a real item.
        rest = stripped === eqStr ? '' : stripped;
      }
      if (!rest) continue;

      // "20 Arrows" is twenty arrows, not one item called "20 Arrows". The 2024 background
      // kits list counts inline, so the leading number becomes the quantity and the weight
      // and encumbrance follow from it.
      const counted = rest.match(/^(\d+)\s+(.+)$/);
      pushItem(counted ? counted[2] : rest, counted ? parseInt(counted[1], 10) : 1,
        undefined, undefined, 'background');
    }
  }

  return { inventory: items, coins };
}
