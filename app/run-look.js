// A run can carry a cosmetic snapshot without exposing unrelated local preferences.
// Recorded cosmetics are optional and untrusted. Older recordings retain the viewer's look.
"use strict";
const WEAPONS = Object.freeze(["classic", "shorty", "frenzy", "ghost", "bandit", "sheriff",
  "stinger", "spectre", "bucky", "judge", "bulldog", "guardian", "warden", "phantom", "vandal",
  "marshal", "outlaw", "operator", "ares", "odin", "melee"]);
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CHROMAS = ["green", "white", "blue"];
const PRELUDE = "prelude-vandal", CHROMA = "es-prelude-chroma", LEVELS = "es-skin-levels";
const plain = v => !!v && typeof v === "object" && !Array.isArray(v);
const validId = v => typeof v === "string" && ID.test(v);
const stock = weapon => weapon === "vandal" ? "default-vandal" : "default";

function clean(look) {
  if (!plain(look) || !plain(look.skins)) return null;
  const skins = Object.fromEntries(WEAPONS.flatMap(weapon => {
    const id = look.skins[weapon];
    return validId(id) && id !== "default" && id !== "default-vandal" ? [[weapon, id]] : [];
  }));
  const levels = Object.fromEntries(Object.entries(plain(look.levels) ? look.levels : {})
    .filter(([id, level]) => validId(id) && Number.isInteger(level) && level >= 1 && level <= 9).slice(0, 128));
  return { skins, levels };
}
function of(settings) {
  const skins = Object.fromEntries(WEAPONS.map(weapon => {
    const id = settings["es-" + weapon + "-skin"];
    return [weapon, weapon === "vandal" && id === PRELUDE && CHROMAS.includes(settings[CHROMA])
      ? id + "-" + settings[CHROMA] : id];
  }));
  let levels = {};
  try { levels = JSON.parse(settings[LEVELS]); } catch {}
  return clean({ skins, levels });
}
function wear(settings, look) {
  const next = { ...settings };
  if (!look) return next;
  // Explicit stock choices matter: native preferences keep the prior value if a key is absent.
  for (const weapon of WEAPONS) next["es-" + weapon + "-skin"] = look.skins[weapon] || stock(weapon);
  const vandal = look.skins.vandal, chroma = CHROMAS.find(c => vandal === PRELUDE + "-" + c);
  next[CHROMA] = chroma || "standard";
  if (chroma) next["es-vandal-skin"] = PRELUDE;
  next[LEVELS] = JSON.stringify(look.levels);
  return next;
}
module.exports = { WEAPONS, clean, of, wear };
