// Visual identity for Lemurix: "Night Instrument" — a precision-instrument
// interface for the terminal. Carbon-black surfaces, warm paper-white text,
// hairline borders, and one hero accent: signal amber (the lemur's eye).
// Phosphor mint is reserved for live/success states, steel cyan for tooling.
// Deliberately NOT a pastel gradient: few colors, used with discipline,
// uppercase micro-labels and square corners like real hardware.

export const THEME = {
  // surfaces - stepped carbon panels (subtle, never glassy)
  bg: '#0a0c0b',        // carbon black, faint green undertone
  panel: '#111413',     // header / raised surface
  panelAlt: '#161a18',  // chips, inactive pills, alternating rows
  panelHi: '#1e2421',   // selected row / hovered surface
  accentSoft: '#5c430f', // warm amber tint for text selection
  border: '#39413d',    // hairline border
  borderSoft: '#242b27', // faint hairline for separators
  // text - warm paper white down to quiet metadata greys
  text: '#ece9e0',
  textDim: '#9aa39c',
  textFaint: '#626b64',
  // brand - signal amber, the lemur's eye
  accent: '#ffb000',
  accentHi: '#ffd25e',
  accent2: '#ff8a00',
  accent3: '#7bd9a4',
  teal: '#45d6b5',
  blue: '#6fc3df',
  purple: '#a79beb',
  pink: '#e58aa5',
  green: '#3ecf8e',
  red: '#f2555a',
  yellow: '#ffc53d',
  orange: '#ff8a3d',
  white: '#f4f1e8',
  // semantic
  user: '#ffb000',
  assistant: '#ece9e0',
  tool: '#6fc3df',
  success: '#3ecf8e',
  error: '#f2555a',
  warn: '#ffc53d',
  info: '#6fc3df',
  // code - warm editor palette: peach keywords, mint strings, steel functions
  codeText: '#dcdcd2',
  codeBorder: '#2b332e',
  codeLang: '#626b64',
  codeKeyword: '#ffa657',
  codeString: '#8fd6a4',
  codeNumber: '#ffd25e',
  codeComment: '#5f6b62',
  codeFunc: '#6fc3df',
  codeTag: '#f27d72',
  codeAttr: '#ffd25e',
  codeVar: '#ffc98a',
  // markdown
  mdHeading: '#ffd25e',
  mdHeading2: '#ffb000',
  mdCode: '#ffd25e',
  mdCodeBg: '#171207',
  mdLink: '#6fc3df',
  mdQuote: '#8a948a',
  mdBullet: '#ffb000',
};

// Alternate palettes for /theme (persisted as config.ui.theme). Both spread
// the Night Instrument base and override every visible token.
const PAPER = {
  ...THEME,
  bg: '#f5f1e8', panel: '#ede8da', panelAlt: '#e6e0ce', panelHi: '#dbd2b6',
  accentSoft: '#f0d48f', border: '#b3a888', borderSoft: '#d5ccb2',
  text: '#22262d', textDim: '#4d5560', textFaint: '#87909b',
  accent: '#b35c00', accentHi: '#8f4a00', accent2: '#c46a00', accent3: '#1e8a57',
  teal: '#0f8a6d', blue: '#1c7ea6', purple: '#5f54c9', pink: '#bc4669',
  green: '#178a56', red: '#c62f36', yellow: '#997300', orange: '#bc5a1a',
  white: '#22262d', user: '#b35c00', assistant: '#22262d', tool: '#1c7ea6',
  success: '#178a56', error: '#c62f36', warn: '#997300', info: '#1c7ea6',
  codeText: '#2b3038', codeBorder: '#c9c0a4', codeLang: '#87909b',
  codeKeyword: '#bc5608', codeString: '#1e7d46', codeNumber: '#8f6500',
  codeComment: '#9aa1ab', codeFunc: '#1c6ea6', codeTag: '#bc3838',
  codeAttr: '#8f6500', codeVar: '#9a5a12',
  mdHeading: '#8a5200', mdHeading2: '#a35400', mdCode: '#8a5200',
  mdCodeBg: '#efe7d0', mdLink: '#1c6ea6', mdQuote: '#7a828c', mdBullet: '#b35c00',
};

const OCEAN = {
  ...THEME,
  bg: '#070d16', panel: '#0d1725', panelAlt: '#122335', panelHi: '#1b3049',
  accentSoft: '#134a63', border: '#2a435c', borderSoft: '#1c2f45',
  text: '#e3eef7', textDim: '#95aabd', textFaint: '#5f7690',
  accent: '#38bdf8', accentHi: '#7dd3fc', accent2: '#0284c7', accent3: '#34d399',
  teal: '#2dd4bf', blue: '#38bdf8', purple: '#93a5ff', pink: '#f0a6c0',
  green: '#34d399', red: '#fb5e6b', yellow: '#facc15', orange: '#fb923c',
  white: '#eef6fb', user: '#38bdf8', assistant: '#e3eef7', tool: '#2dd4bf',
  success: '#34d399', error: '#fb5e6b', warn: '#facc15', info: '#38bdf8',
  codeText: '#d7e5f2', codeBorder: '#22405c', codeLang: '#5f7690',
  codeKeyword: '#7dd3fc', codeString: '#6ee7b7', codeNumber: '#fde68a',
  codeComment: '#647d96', codeFunc: '#38bdf8', codeTag: '#fda4af',
  codeAttr: '#fde68a', codeVar: '#fdba74',
  mdHeading: '#7dd3fc', mdHeading2: '#38bdf8', mdCode: '#7dd3fc',
  mdCodeBg: '#0a1a2c', mdLink: '#2dd4bf', mdQuote: '#7d97ad', mdBullet: '#38bdf8',
};

export const THEME_CHOICES = [
  { id: 'night', label: 'Night Instrument', desc: 'carbon + signal amber', accent: '#ffb000' },
  { id: 'paper', label: 'Paper', desc: 'light warm paper for bright terminals', accent: '#b35c00' },
  { id: 'ocean', label: 'Ocean', desc: 'deep blue + sky', accent: '#38bdf8' },
];

const THEME_MAP = { night: THEME, paper: PAPER, ocean: OCEAN };

/** Resolve a theme name ('night' | 'paper' | 'ocean'), or null if unknown. */
export function getTheme(name) {
  const key = String(name || '').trim().toLowerCase();
  return THEME_MAP[key] || null;
}

// The lemur-eye spectrum: burnt orange -> signal amber -> pale gold.
// Used for the wordmark and short display strings only — never body text.
export const GRADIENT = ['#ff8a00', '#ffb000', '#ffcf5c', '#ffe9b0', '#ffb000'];

export const MODE_COLORS = {
  plan: { fg: '#0a0c0b', bg: '#6fc3df' },
  ask: { fg: '#0a0c0b', bg: '#ffb000' },
  auto: { fg: '#0a0c0b', bg: '#3ecf8e' },
};

export const PROVIDER_COLORS = {
  openrouter: '#ffcf5c',  // gold
  kilo: '#f2555a',        // signal red
  vaaya: '#3ecf8e',       // phosphor mint
  zai: '#ff8a3d',         // burnt orange
  gemini: '#6fc3df',      // steel cyan
  groq: '#ffa657',        // peach
  cerebras: '#ffb000',    // signal amber
  sambanova: '#e58aa5',   // muted rose
  ovh: '#5fa8d3',         // deep steel blue
  mistral: '#ff6b4a',     // coral
  cohere: '#7bd9a4',      // pale mint
  nvidia: '#8fd6a4',      // soft green
  cloudflare: '#ffc53d',  // warm yellow
  ollama: '#ece9e0',      // paper white
  lmstudio: '#f2a65a',    // apricot
  requesty: '#ffd25e',    // pale gold
  'opencode-zen': '#d8d3c3', // warm bone
  novita: '#7cc7ff',      // sky
  modelscope: '#9b8cff',  // violet
  chatanywhere: '#ff9d5c', // tangerine
  pollinations: '#ff8fb2', // blossom
  siliconflow: '#5fd4c0', // mint-teal
  deepinfra: '#4cc38a',   // green
  fireworks: '#ff7a59',   // ember
  scaleway: '#6f9bff',    // periwinkle
  vercel: '#ece9e0',      // paper white
  huggingface: '#ffbe3d', // honey
  qwen: '#b48cff',        // lavender
  mimo: '#f28bb4',        // pink
  stepfun: '#6fc3df',     // steel cyan
  hyperbolic: '#8fd6a4',  // soft green
  upstage: '#45d6b5',     // teal
  deepseek: '#6fc3df',    // steel cyan
  moonshot: '#ece9e0',    // paper white
  minimax: '#ff8a3d',     // burnt orange
  llamacpp: '#ece9e0',    // paper white
  localai: '#7bd9a4',     // pale mint
  vllm: '#45d6b5',        // teal
  sglang: '#6f9bff',      // periwinkle
  aphrodite: '#b48cff',   // lavender
  koboldcpp: '#9b8cff',   // violet
  textgen: '#f2a65a',     // apricot
  gpt4all: '#8fd6a4',     // soft green
  jan: '#ffd25e',         // pale gold
  xinference: '#5fd4c0',  // mint-teal
  lmdeploy: '#7cc7ff',    // sky
  litellm: '#ffbe3d',     // honey
  puter: '#ffa94d',        // warm orange
  llm7: '#51cf66',         // green
  aihubmix: '#4dd0e1',     // cyan
  tokenhub: '#ff8787',     // soft red
  volcengine: '#b197fc',   // violet
  bytez: '#38d9a9',        // mint
  gonka: '#f8b84e',        // amber
  ai302: '#ced4da',        // silver
  'ollama-cloud': '#a5d8ff', // ice blue
};

export function providerColor(id) {
  return PROVIDER_COLORS[id] || '#ffb000';
}

export function tierColor(tier) {
  switch (tier) {
    case 'free':
    case 'free-tier':
      return THEME.green;
    case 'trial':
    case 'credits':
      return THEME.blue;
    case 'freemium':
      return THEME.yellow;
    case 'local':
      return THEME.teal;
    default:
      return THEME.textDim;
  }
}

export function tierBadge(provider, model) {
  if (model?.free === true || provider.tier === 'local') return { text: 'FREE', color: THEME.green };
  if (provider.tier === 'freemium') return { text: 'FREEMIUM', color: THEME.yellow };
  if (provider.tier === 'credits') return { text: 'CREDITS', color: THEME.blue };
  if (provider.tier === 'trial') return { text: 'TRIAL', color: THEME.blue };
  if (provider.tier === 'free-tier') return { text: 'FREE TIER', color: THEME.green };
  return { text: 'CUSTOM', color: THEME.textDim };
}

/** Badge for a model row (more precise than tierBadge when availability is known). */
export function modelBadge(provider, model) {
  if (model?.free === true || provider.tier === 'local') return { text: 'FREE', color: THEME.green };
  if (model?.free === false) return tierBadge(provider, model);
  if (provider.tier === 'free-tier') return { text: 'FREE TIER', color: THEME.green };
  if (provider.tier === 'trial') return { text: 'TRIAL', color: THEME.blue };
  if (provider.tier === 'credits') return { text: 'CREDITS', color: THEME.blue };
  if (provider.tier === 'freemium') return { text: 'FREEMIUM', color: THEME.yellow };
  return { text: 'LIVE', color: THEME.textDim };
}

export const GLYPHS = {
  brand: '◆',
  brandAlt: '◇',
  prompt: '❯',
  bullet: '●',
  circle: '○',
  check: '✓',
  cross: '✗',
  tool: '▸',
  arrow: '›',
  bar: '▌',
  cursor: '▍',
  dot: '·',
  pointer: '❯',
  think: '◎',
  branchSep: '⌁',
  scrollTrack: '┆',
  scrollThumb: '┃',
  dash: '─',
  bulletList: '•',
  checkboxOff: '☐',
  checkboxOn: '☑',
  // Square instrument corners (precision hardware, not app chrome)
  tl: '┌',
  tr: '┐',
  bl: '└',
  br: '┘',
  h: '─',
  v: '│',
  // Orbit spinner: a quarter-block travelling clockwise around a 2x2 cell.
  // Reads as a scanning eye, not a generic loading wheel.
  spinner: ['▘', '▝', '▗', '▖'],
  spinnerDots: ['·', '•', '●', '•'],
  // Audio-meter scan used for live "thinking" states.
  scan: ['▁', '▂', '▃', '▄', '▅', '▄', '▃', '▂'],
  live: '●',
};

export const ASCII_GLYPHS = {
  brand: '*',
  brandAlt: 'o',
  prompt: '>',
  bullet: '*',
  circle: 'o',
  check: '+',
  cross: 'x',
  tool: '>',
  arrow: '>',
  bar: '|',
  cursor: '_',
  dot: '-',
  pointer: '>',
  think: '*',
  branchSep: '|',
  scrollTrack: ':',
  scrollThumb: '#',
  dash: '-',
  bulletList: '-',
  checkboxOff: '[ ]',
  checkboxOn: '[x]',
  tl: '+',
  tr: '+',
  bl: '+',
  br: '+',
  h: '-',
  v: '|',
  spinner: ['|', '/', '-', '\\'],
  spinnerDots: ['.', 'o', 'O', 'o'],
  scan: ['.', ':', ';', ':', '.'],
  live: '*',
};

export function getGlyphs(config) {
  return config?.ui?.ascii ? ASCII_GLYPHS : GLYPHS;
}
