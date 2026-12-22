// Visual identity for Lemurix: night-forest surfaces with amber lemur-eye
// accents (amber → coral), leafy greens for free/ready states.

export const THEME = {
  // surfaces
  bg: '#07110f',
  panel: '#0d1a17',
  panelAlt: '#12231e',
  panelHi: '#193029',
  border: '#274a40',
  borderSoft: '#18332c',
  // text
  text: '#e9f1ec',
  textDim: '#9db1aa',
  textFaint: '#647c74',
  // brand + accents
  accent: '#ffb454',
  accentHi: '#ffd27a',
  accent2: '#ff7a59',
  accent3: '#ff9d7a',
  teal: '#5eead4',
  blue: '#6cb6ff',
  purple: '#c792ea',
  pink: '#f78fb3',
  green: '#7ee787',
  red: '#ff7b72',
  yellow: '#f2cc60',
  orange: '#ffa657',
  white: '#ffffff',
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

export const GRADIENT = ['#ffd27a', '#ffb454', '#ff9a5c', '#ff7a59', '#f2607a'];

export const MODE_COLORS = {
  plan: { fg: '#07110f', bg: '#6cb6ff' },
  ask: { fg: '#07110f', bg: '#ffb454' },
  auto: { fg: '#07110f', bg: '#7ee787' },
};

export const PROVIDER_COLORS = {
  openrouter: '#c792ea',
  gemini: '#6cb6ff',
  groq: '#ff7a59',
  cerebras: '#ffb454',
  sambanova: '#ff6b6b',
  mistral: '#ffa657',
  cohere: '#5eead4',
  nvidia: '#7ee787',
  cloudflare: '#f2cc60',
  ollama: '#e8ecf4',
  lmstudio: '#f78fb3',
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
