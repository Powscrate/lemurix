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
