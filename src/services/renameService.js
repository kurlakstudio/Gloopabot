'use strict';

// Переименования за монеты казны (GDD §4.2): слайм, род и владения по титулу (§3.8.3).
// Все изменения — внутри транзакции вызывающего: ошибка откатывает и имя, и оплату.

const { RENAME } = require('../constants/renames');
const { SLIME_NAME } = require('../constants/sim');
const treasury = require('../repositories/treasury');
const names = require('../repositories/names');
const { normalizeSlimeName } = require('./playerService');
const worldFeed = require('./worldFeedService');

class RenameError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

/** Цена следующего имени: 0 — первое, бесплатное. */
const slimePrice = (slime) => (Number(slime.renames) < RENAME.free ? 0 : RENAME.slime);
const housePrice = (house) => (Number(house.renames) < RENAME.free ? 0 : RENAME.house);
const buildingPrice = (building) => (Number(building.renames) < RENAME.free ? 0 : RENAME.building);
const landPrice = (kind) => RENAME.land[kind];

/** Правила и цена для экрана: { min, max, price, have }. */
async function rules(db, houseId, price) {
  return { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength, price, have: await treasury.count(db, houseId, RENAME.coin) };
}

function clean(raw) {
  const name = normalizeSlimeName(raw);
  if (!name) throw new RenameError('invalid', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength });
  return name;
}

async function pay(db, houseId, price) {
  if (!(await treasury.take(db, houseId, RENAME.coin, price))) throw new RenameError('no_money', { n: price });
}

/** @returns {Promise<{ name, price }>} то же имя — без оплаты и без счёта */
async function renameSlime(db, houseId, slimeId, raw) {
  const name = clean(raw);
  const slime = await names.lockSlime(db, houseId, slimeId);
  if (!slime) throw new RenameError('not_yours');
  if (slime.name === name) return { name, price: 0 };
  const price = slimePrice(slime);
  if (!(await names.setSlimeName(db, slimeId, name))) throw new RenameError('taken', { name });
  await pay(db, houseId, price);
  return { name, price };
}

async function renameHouse(db, houseId, raw) {
  const name = clean(raw);
  const house = await names.lockHouse(db, houseId);
  if (!house) throw new RenameError('not_yours');
  if (house.name === name) return { name, price: 0 };
  const price = housePrice(house);
  if (!(await names.setHouseName(db, houseId, name))) throw new RenameError('taken', { name });
  await pay(db, houseId, price);
  return { name, price };
}

/** Владения рода, которые он может назвать, от старшего титула: [{ kind, id, name_ru, name_en, price }]. */
async function lands(db, houseId) {
  return (await names.holdings(db, houseId)).map((u) => ({ ...u, id: Number(u.id), price: landPrice(u.kind) }));
}

async function landOf(db, houseId, kind, unitId) {
  const land = (await lands(db, houseId)).find((u) => u.kind === kind && u.id === Number(unitId));
  if (!land) throw new RenameError('not_yours');
  return land;
}

/** Назвать владение: имя видят все, на обоих языках — одно; остаётся и у следующего владельца. */
async function renameLand(db, houseId, kind, unitId, raw) {
  const name = clean(raw);
  await names.lockLands(db); // два игрока с одним именем — по очереди
  const land = await landOf(db, houseId, kind, unitId);
  if (land.name_ru === name && land.name_en === name) return { name, kind, price: 0 };
  if (await names.landNameTaken(db, kind, land.id, name)) throw new RenameError('taken', { name });
  await names.setLandName(db, kind, land.id, name);
  await pay(db, houseId, land.price);
  await worldFeed.onLandRenamed(db, houseId, land, name); // летопись: у земли новое имя (GDD §8.2.3)
  return { name, kind, price: land.price };
}

module.exports = { RenameError, slimePrice, housePrice, buildingPrice, landPrice, rules, renameSlime, renameHouse, lands, landOf, renameLand };
