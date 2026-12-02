// The backdrop library. A take or render picks one by name; `auto` picks one for the capture.
// Fields: mode (shader), bg/a/b/c colours (sRGB hex), p (recipe parameters), grain (film grain
// on the glass), grainSize (px at 1080 lines), chroma (0 luma grain, 1 colour grain), shadow.
// Metadata: family, energy (calm | medium | loud), suits (what content it flatters), and
// auto: false keeps a preset out of automatic choice. Measured brightness, chroma and hue
// come from stats.json (npm run measure-backdrops).
import { RECIPE_MODES as M } from './recipes.mjs';

export const FAMILIES = ['gradient', 'print', 'material', 'solid', 'graphic', 'dark', 'photo'];

export const BACKDROPS = {
  // Materials
  'cutting-mat': { mode: 4, bg: '#3c7a5e', a: '#f3e7b4', grain: .035, shadow: .9, family: 'material', energy: 'medium', weight: .25, suits: ['tools', 'design apps', 'Finder', 'light UI'] },
  walnut: { mode: 11, bg: '#3a2113', a: '#7a4a2a', b: '#1a0d07', grain: .03, shadow: 1, family: 'material', energy: 'calm', suits: ['light UI', 'writing apps', 'docs'] },
  pegboard: { mode: 7, bg: '#b88a5c', grain: .03, shadow: .85, family: 'material', energy: 'medium', suits: ['hardware', 'tools', 'dark UI'] },
  cork: { mode: M.cork, bg: '#b7834f', a: '#d9a86b', b: '#7a4f2b', grain: .03, shadow: .85, family: 'material', energy: 'medium', suits: ['dark UI', 'notes', 'boards'] },
  linoleum: { mode: M.lino, bg: '#2f6a50', a: '#4f9672', b: '#d8d0a8', grain: .03, shadow: .9, family: 'material', energy: 'medium', suits: ['light UI', 'Finder', 'docs'] },
  'anodised-orange': { mode: M.anodised, bg: '#e0662c', grain: .025, shadow: .9, family: 'material', energy: 'loud', suits: ['dark UI', 'terminals', 'launch posts'] },
  concrete: { mode: M.concrete, bg: '#a7a49b', a: '#d8d4ca', grain: .03, shadow: .9, family: 'material', energy: 'calm', suits: ['dark UI', 'colourful UI', 'architecture'] },
  'graph-paper': { mode: M.paper, bg: '#efe9d8', a: '#5f8fb0', b: '#7a6a50', p: [1, .25], grain: .025, shadow: .8, family: 'material', energy: 'calm', suits: ['dark UI', 'code', 'diagrams'] },
  felt: { mode: M.fabric, bg: '#2c5f45', a: '#3f7a5b', p: [3, 2], grain: .03, shadow: 1, family: 'material', energy: 'calm', suits: ['light UI', 'games', 'Finder'] },

  // Print
  halftone: { mode: 10, bg: '#f1d93a', a: '#161512', grain: .03, shadow: .75, family: 'print', energy: 'loud', weight: .25, suits: ['dark UI', 'light UI', 'launch posts'] },
  'halftone-red': { mode: 10, bg: '#f2ebdc', a: '#d63a2a', grain: .03, shadow: .75, family: 'print', energy: 'medium', suits: ['dark UI', 'neutral UI', 'launch posts'] },
  'riso-blue-orange': { mode: 3, bg: '#f1ebdd', a: '#2f6fc0', b: '#ff7a3d', grain: .03, shadow: .7, family: 'print', energy: 'medium', suits: ['dark UI', 'neutral UI'] },
  'riso-pink-green': { mode: M.riso, bg: '#f3eee2', a: '#ff5aa8', b: '#00956a', p: [0], grain: .03, shadow: .75, family: 'print', energy: 'loud', suits: ['dark UI', 'neutral UI', 'launch posts'] },
  'riso-bands': { mode: M.riso, bg: '#f3eee2', a: '#ff6c2f', b: '#2b4fd1', p: [1], grain: .03, shadow: .75, family: 'print', energy: 'loud', suits: ['dark UI', 'neutral UI'] },
  'dither-cobalt': { mode: M.dither, bg: '#efe8d8', a: '#2140c4', p: [7, 1.25, .38, .5], grain: .02, shadow: .75, family: 'print', energy: 'medium', suits: ['dark UI', 'code', 'neutral UI'] },
  'dither-lime': { mode: M.dither, bg: '#16171a', a: '#c6ef4e', p: [7, 1.25, .38, .5], grain: .03, shadow: 1, family: 'print', energy: 'loud', suits: ['light UI', 'terminals', 'launch posts'] },
  duotone: { mode: M.duotone, bg: '#f4efe3', a: '#ff4f9a', b: '#ffc21a', p: [14, 1.15, 3], grain: .025, shadow: .75, family: 'print', energy: 'loud', suits: ['dark UI', 'neutral UI', 'launch posts'] },

  // Grainy gradients, mixed in OKLab
  'acid-forest': { mode: 9, bg: '#e6ef4a', a: '#4f9a35', b: '#0d3523', grain: .07, shadow: .9, family: 'gradient', energy: 'loud', weight: .25, suits: ['light UI', 'neutral UI', 'launch posts'] },
  'tangerine-teal': { mode: M.gradient, bg: '#0c3f3d', a: '#1d7467', b: '#e8743b', c: '#f6c177', p: [4, 35, .55, 0], grain: .09, grainSize: 1.5, chroma: .25, shadow: .9, family: 'gradient', energy: 'loud', suits: ['light UI', 'neutral UI', 'launch posts'] },
  'clay-sage': { mode: M.gradient, bg: '#d9cdb3', a: '#b3b893', b: '#7d8f6c', p: [3, 60, .45, 0], grain: .05, shadow: .8, family: 'gradient', energy: 'calm', suits: ['dark UI', 'docs', 'busy UI'] },
  'tomato-blush': { mode: M.gradient, bg: '#e8361f', a: '#f27493', b: '#f8cfc8', p: [3, 25, .6, 1], grain: .09, grainSize: 1.5, chroma: .25, shadow: .85, family: 'gradient', energy: 'loud', suits: ['dark UI', 'neutral UI', 'launch posts'] },
  'mustard-oxide': { mode: M.gradient, bg: '#f2b630', a: '#c4532d', b: '#3a1d18', p: [3, 50, .5, 0], grain: .09, grainSize: 1.5, chroma: .2, shadow: .95, family: 'gradient', energy: 'medium', suits: ['light UI', 'neutral UI', 'blue UI'] },
  'lagoon-lime': { mode: M.gradient, bg: '#c9ec55', a: '#1d8a73', b: '#0a2f33', p: [3, 220, .55, 0], grain: .09, grainSize: 1.5, chroma: .2, shadow: .95, family: 'gradient', energy: 'loud', suits: ['light UI', 'neutral UI', 'launch posts'] },
  'peach-ink': { mode: M.gradient, bg: '#ffc9a3', a: '#ff7f50', b: '#7b2c2a', c: '#1f1418', p: [4, 70, .5, 1], grain: .09, grainSize: 1.5, chroma: .2, shadow: .95, family: 'gradient', energy: 'medium', suits: ['light UI', 'blue UI'] },

  // Solid inks with grain and a falloff
  'deep-green': { mode: 8, bg: '#0e5a42', grain: .055, shadow: 1, family: 'solid', energy: 'calm', suits: ['light UI', 'Finder', 'docs'] },
  'grain-terracotta': { mode: 2, bg: '#b5583b', grain: .07, shadow: .85, family: 'solid', energy: 'medium', suits: ['light UI', 'dark UI', 'blue UI'] },
  cobalt: { mode: 1, bg: '#2f4fd6', shadow: .8, family: 'solid', energy: 'medium', suits: ['light UI', 'warm UI'] },
  'safety-orange': { mode: M.solid, bg: '#ff5a1a', a: '#ffa040', p: [.6, .3, -.1, .05], grain: .06, shadow: .9, family: 'solid', energy: 'loud', suits: ['dark UI', 'neutral UI', 'blue UI', 'launch posts'] },
  bone: { mode: M.solid, bg: '#e4dccb', a: '#f6f1e6', p: [.5, .3, -.1, .04], grain: .045, shadow: .8, family: 'solid', energy: 'calm', suits: ['dark UI', 'busy UI', 'docs'] },
  oxblood: { mode: M.solid, bg: '#5e1a17', a: '#9c3326', p: [.6, .3, -.1, .06], grain: .06, shadow: 1, family: 'dark', energy: 'calm', suits: ['light UI', 'docs', 'busy UI'] },
  'ink-black': { mode: M.solid, bg: '#151515', a: '#34302b', p: [.5, .3, -.1, .06], grain: .06, shadow: 1, family: 'dark', energy: 'calm', suits: ['light UI', 'colourful UI', 'busy UI'] },
  'ink-ember': { mode: M.gradient, bg: '#141013', a: '#3a1510', b: '#d2471c', p: [3, 225, .45, 1], grain: .09, grainSize: 1.5, chroma: .2, shadow: 1, family: 'dark', energy: 'medium', suits: ['light UI', 'blue UI'] },

  // Graphic and loud
  sunburst: { mode: 12, bg: '#e2452c', a: '#a5261a', grain: .04, shadow: .9, family: 'graphic', energy: 'loud', suits: ['light UI', 'launch posts'] },
  'giant-88': { mode: 6, bg: '#c9d2b0', a: '#8f9c72', grain: .04, shadow: .7, family: 'graphic', energy: 'medium', suits: ['dark UI', 'timers', 'clocks'] },
  'candy-stripes': { mode: M.stripes, bg: '#f2ebdc', a: '#e23b2e', p: [.12, -30, 2], grain: .03, shadow: .8, family: 'graphic', energy: 'loud', suits: ['dark UI', 'neutral UI', 'launch posts'] },
  checker: { mode: M.checker, bg: '#efe8d6', a: '#2d6b45', p: [.075, 0, 1.6], grain: .03, shadow: .85, family: 'graphic', energy: 'loud', suits: ['dark UI', 'neutral UI', 'launch posts'] },
  topo: { mode: M.topo, bg: '#173a2c', a: '#b9d77a', p: [22, 1.2, 1.4], grain: .05, shadow: 1, family: 'dark', energy: 'medium', suits: ['light UI', 'maps', 'Finder'] },
  'topo-paper': { mode: M.topo, bg: '#f0e9d8', a: '#e0592a', p: [20, 1.1, 1.4], grain: .03, shadow: .8, family: 'graphic', energy: 'medium', suits: ['dark UI', 'maps', 'neutral UI'] },

  // Kept for compatibility, never picked by auto: plain steel, and a photo of one place.
  steel: { mode: 0, family: 'material', energy: 'calm', auto: false, suits: [] },
  'river-dusk': { mode: 5, image: 'river-dusk.jpg', bg: '#000000', dim: .92, grain: .05, shadow: .9, family: 'photo', energy: 'calm', auto: false, suits: [] },
};
