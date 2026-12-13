// Horizontal training FOV at 16:9. The weapon has its own existing projection.
const limits={fov:[90,115,103],distance:[0,25,0]};
function value(key,input) {
  const [min,max,fallback]=limits[key];
  return input==null || input==='' || !Number.isFinite(+input) ? fallback :
    Math.max(min,Math.min(max,Math.round(+input)));
}

export const firstPerson={};
for (const key of Object.keys(limits)) {
  let saved;
  try { saved=globalThis.localStorage?.getItem('aim-first-person-'+key); } catch {}
  firstPerson[key]=value(key,saved);
}

export function setFirstPerson(key,input) {
  const next=firstPerson[key]=value(key,input);
  try { globalThis.localStorage?.setItem('aim-first-person-'+key,String(next)); } catch {}
  return next;
}

export function cameraZoom(zoom,ads) {
  // The scene computes horizontal degrees as 103 / zoom. Fade back to
  // its authored magnification on ADS so the sight remains aligned.
  const degrees=103+(firstPerson.fov-103)*(1-ads);
  return degrees===103 ? zoom : zoom*103/degrees;
}
