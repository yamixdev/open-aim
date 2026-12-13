import {isKuronamiVandal} from './kuronami-vandal-materials.mjs';
import {isSigilSkin, sigilFamily} from './vct-sigil-materials.mjs';

// Chroma manifests can point to the same packed geometry and animations.
export function skinBinary(id) {
  if (/^legion-vandal-v[123]$/.test(id)) return 'legion-vandal';
  if (isSigilSkin(id)) return sigilFamily(id);
  if (isKuronamiVandal(id)) return 'kuronami-vandal-white';
  if (/^holo-meridian(-level-2)?(-v[123])?$/.test(id)) return 'holo-meridian';
  if (id==='gaia-vandal-blue') return 'gaia-vandal-white';
  if (id==='champions-vandal-mvp') return 'champions-vandal';
  if (id.startsWith('mystbloom-phantom')) return 'mystbloom-phantom';
  if (id.startsWith('ayakashi-phantom')) return 'ayakashi-phantom';
  return id;
}
