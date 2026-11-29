// The map data: Natural Earth countries at 1:10m (the `world-atlas` package), loaded only when a map preview is drawn.
export const loadTopology = () => import('world-atlas/countries-10m.json').then((m) => m.default as unknown)
