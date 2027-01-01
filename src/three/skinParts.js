// Which of a character's materials are skin, for the Skin glow slider (Look > Lighting). Models don't
// say, so it goes by names: the name the user gave the part, else the material's, else the part's own.
const NOT_SKIN = /\b(hair|bangs?|fringe|ponytail|brows?|eyebrows?|lash(es)?|eyelash(es)?|eyes?|iris|pupils?|cornea|teeth|tooth|tongue|cloth(es|ing)?|outfit|suit|armou?r|shirt|tops?|bottoms?|onepiece|dress|skirt|trousers|pants|shorts|jeans|jacket|coat|hood(ie)?|socks?|stockings?|shoes?|boots?|gloves?|hat|helmet|cap|mask|glasses|belt|strap|bag|cape|scarf|access?or(y|ies)|outline|metal)\b/
const SKIN = /\b(skin|body|face|head|neck|torso|chest|arms?|hands?|legs?|foot|feet|ears?|nose|fingers?|toes?|nails?)\b/

// true = skin, false = something else, null = the name doesn't say
export function skinFromName(name) {
  const words = String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z]+/g, ' ')
    .toLowerCase()
  if (NOT_SKIN.test(words)) return false
  return SKIN.test(words) ? true : null
}

export function skinKind(materialName, meshName, givenName) {
  return skinFromName(givenName) ?? skinFromName(materialName) ?? skinFromName(meshName)
}

// Once anything on the character is named as skin, only that counts. When nothing is (a one-piece model
// called "Mesh_0"), everything not named as something else does, so the slider still works.
export function isSkin(kind, anyNamedSkin) {
  return anyNamedSkin ? kind === true : kind !== false
}
