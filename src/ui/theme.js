// Visual identity for Lemurix: glassmorphism TUI with frosted glass surfaces
// and Catppuccin Mocha-inspired pastel palette. Inspired by Lunar file manager's
// native GTK glass design, adapted for terminal ANSI rendering.

export const THEME = {
  // surfaces - glassmorphism base
  bg: '#0d0f1a',       // deep night background
  panel: '#1a1d29',    // main panel with slight transparency feel
  panelAlt: '#161b22', // alternate panel row
  panelHi: '#212536',  // highlighted panel area
  border: '#494d64',   // glass border - muted mauve
  borderSoft: '#3b3f5c', // soft border for disabled states
  // text
  text: '#c0caf5',      // snow - main text on glass
  textDim: '#565f89',   // muted text
  textFaint: '#414868', // faint text
  // brand + accents - glassmorphism palette (Catppuccin Mocha inspired)
  accent: '#cba6f7',   // mauve - primary accent
  accentHi: '#b7bdf8', // light mauve
  accent2: '#f5c2e7',  // pink
  accent3: '#f2a9ef',  // rose
  teal: '#a6e3a1',    // green
  blue: '#89b4fa',    // sky blue
  purple: '#c9a9fb',  // lavender
  pink: '#f5a97f',    // rose water
  green: '#a6e3a1',   // mint
  red: '#f38ba8',     // red
  yellow: '#f9e2af',  // yellow
  orange: '#fab387',  // peach
  white: '#eff1f5',   // text white
  // semantic
  user: '#ffb454',
  assistant: '#e9f1ec',
  tool: '#6cb6ff',
  success: '#7ee787',
  error: '#ff7b72',
  warn: '#f2cc60',
  info: '#6cb6ff',
  // code
  codeText: '#d9e4de',
  codeBorder: '#23423a',
  codeLang: '#8fa79f',
  codeKeyword: '#c792ea',
  codeString: '#a5d6a7',
  codeNumber: '#f78c6c',
  codeComment: '#6b8279',
  codeFunc: '#82aaff',
  codeTag: '#ff8a80',
  codeAttr: '#ffcb6b',
  codeVar: '#ffcb6b',
  // markdown
  mdHeading: '#ffb454',
  mdHeading2: '#ff8a65',
  mdCode: '#ffd27a',
  mdCodeBg: '#12231e',
  mdLink: '#6cb6ff',
  mdQuote: '#8fa79f',
  mdBullet: '#ffb454',
};

export const GRADIENT = ['#cba6f7', '#b7bdf8', '#a5adce', '#c6d0f7', '#89b4fa'];

export const MODE_COLORS = {
  plan: { fg: '#07110f', bg: '#89b4fa' },
  ask: { fg: '#07110f', bg: '#cba6f7' },
  auto: { fg: '#07110f', bg: '#a6e3a1' },
};

export const PROVIDER_COLORS = {
  openrouter: '#c9a9fb',   // lavender
  kilo: '#f38ba8',        // red
  vaaya: '#a6e3a1',       // green
  zai: '#f5a97f',         // rose water
  gemini: '#89b4fa',      // sky blue
  groq: '#f5c2e7',        // pink
  cerebras: '#cba6f7',    // mauve
  sambanova: '#f38ba8',   // red
  ovh: '#89b4fa',         // sky blue
  mistral: '#f5a97f',     // rose water
  cohere: '#a6e3a1',      // green
  nvidia: '#f5a97f',      // rose water
  cloudflare: '#f9e2af',  // yellow
  ollama: '#e8ecf4',      // slate
  lmstudio: '#f78fb3',    // pink
};

export function providerColor(id) {
  return PROVIDER_COLORS[id] || '#ffb454';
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
  think: '✻',
  branchSep: '⌁',
  scrollTrack: '┆',
  scrollThumb: '┃',
  dash: '─',
  bulletList: '•',
  checkboxOff: '☐',
  checkboxOn: '☑',
  // Box drawing
  tl: '╭',
  tr: '╮',
  bl: '╰',
  br: '╯',
  h: '─',
  v: '│',
  // Spinner
  spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  spinnerDots: ['·', '•', '●', '•'],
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
};

export function getGlyphs(config) {
  return config?.ui?.ascii ? ASCII_GLYPHS : GLYPHS;
}
