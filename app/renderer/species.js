export const DEFAULT_SPECIES = 'maodou';

export const SPECIES = [
  { id: 'daer', name: '大耳帽兜', model: 'daermaodou', manifest: 'pet://app/data/manifest.json' },
  { id: 'maodou', name: '帽兜娃娃', model: 'maodou', manifest: 'pet://app/data/manifest_maodou.json' },
  { id: 'xueying', name: '雪影娃娃', model: 'xueying', manifest: 'pet://app/data/manifest_xueying.json' },
  { id: 'bingling', name: '雪影冰灵', tag: '首领形态', model: 'bingling', manifest: 'pet://app/data/manifest_bingling.json' },
];

export function speciesInfo(id) {
  return SPECIES.find((s) => s.id === id) || SPECIES.find((s) => s.id === DEFAULT_SPECIES) || SPECIES[0];
}
