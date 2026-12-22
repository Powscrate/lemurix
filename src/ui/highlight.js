import { THEME } from './theme.js';

function langFamily(lang) {
  const l = String(lang || '').toLowerCase().trim();
  if (['js', 'javascript', 'jsx', 'mjs', 'cjs', 'ts', 'typescript', 'tsx'].includes(l)) return 'js';
  if (['json', 'jsonc', 'json5'].includes(l)) return 'json';
  if (['py', 'python', 'python3'].includes(l)) return 'py';
  if (['sh', 'bash', 'zsh', 'shell', 'console', 'shellscript'].includes(l)) return 'sh';
  if (['go', 'golang'].includes(l)) return 'go';
  if (['rs', 'rust'].includes(l)) return 'rust';
  if (['java', 'kotlin', 'kt', 'c', 'h', 'cpp', 'c++', 'cc', 'hpp', 'cs', 'csharp', 'php', 'swift', 'scala', 'dart'].includes(l)) return 'clike';
  if (['html', 'xml', 'svg', 'vue', 'svelte', 'astro'].includes(l)) return 'markup';
  if (['css', 'scss', 'sass', 'less'].includes(l)) return 'css';
  if (['yaml', 'yml', 'toml', 'ini', 'conf'].includes(l)) return 'yaml';
  if (l === 'sql') return 'sql';
  if (l === 'diff' || l === 'patch') return 'diff';
  return 'plain';
}

const JS_KEYWORDS =
  'const|let|var|function|return|if|else|for|while|do|class|extends|new|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|this|super|switch|case|break|continue|delete|void|yield|static|true|false|null|undefined|interface|type|enum|implements|public|private|protected|readonly|as|satisfies|declare|keyof|namespace|abstract';
const GO_KEYWORDS = 'package|import|func|return|if|else|for|range|go|defer|select|case|default|switch|type|struct|interface|map|chan|var|const|true|false|nil|break|continue|fallthrough|goto';
const RUST_KEYWORDS = 'fn|let|mut|const|static|struct|enum|trait|impl|pub|use|mod|crate|super|self|Self|return|if|else|match|for|while|loop|in|as|where|async|await|move|ref|type|unsafe|extern|true|false|Some|None|Ok|Err';
const C_KEYWORDS =
  'if|else|for|while|do|switch|case|default|break|continue|return|class|struct|enum|interface|extends|implements|public|private|protected|static|final|abstract|new|this|super|try|catch|finally|throw|throws|void|int|long|double|float|boolean|char|byte|short|string|String|var|val|fun|func|function|const|let|true|false|null|nil|nil|true|false|package|import|include|using|namespace|template|typename|auto|async|await|yield|record|sealed|override|open|data|when|object|companion';
const PY_KEYWORDS =
  'def|class|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|import|from|as|with|try|except|finally|raise|lambda|yield|async|await|pass|break|continue|global|nonlocal|assert|del|match|case|self|cls';

const MODES = {
  js: {
    regex: new RegExp(
      `(\\/\\/.*$)|(\\/\\*.*?(?:\\*\\/|$))|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b)|(\\b(?:${JS_KEYWORDS})\\b)|(\\b[A-Za-z_$][\\w$]*(?=\\s*\\())`,
      'g',
    ),
    groups: ['comment', 'comment', 'string', 'number', 'keyword', 'func'],
  },
  json: {
    regex: /("(?:\\.|[^"\\])*")|(\b-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)|(\b(?:true|false|null)\b)/g,
    groups: ['string', 'number', 'keyword'],
  },
  py: {
    regex: new RegExp(
      `(?:^|(?<=\\s))(#.*$)|("""[\\s\\S]*?"""|'''(?:[\\s\\S]*?)'''|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')|(\\b\\d[\\d_]*(?:\\.\\d+)?\\b)|(\\b(?:${PY_KEYWORDS})\\b)|(\\b[A-Za-z_]\\w*(?=\\s*\\())|(@[A-Za-z_]\\w*)`,
      'g',
    ),
    groups: ['comment', 'string', 'number', 'keyword', 'func', 'decorator'],
  },
  sh: {
    regex: /(?:^|(?<=\s))(#[^\n]*$)|("(?:\\.|[^"\\])*"|'[^']*')|(\$\{?[A-Za-z_]\w*\}?|\$[0-9@#?*!$-])|(\b\d+\b)|(\b(?:if|then|else|elif|fi|for|in|do|done|while|until|case|esac|function|select|time|echo|printf|export|local|readonly|return|exit|set|unset|cd|source|alias|sudo|fi)\b)/g,
    groups: ['comment', 'string', 'variable', 'number', 'keyword'],
  },
  go: {
    regex: new RegExp(
      `(\\/\\/.*$)|(\\/\\*.*?(?:\\*\\/|$))|("(?:\\\\.|[^"\\\\])*"|\`[^\`]*\`|'(?:\\\\.|[^'\\\\])*')|(\\b\\d[\\d_]*(?:\\.\\d+)?\\b)|(\\b(?:${GO_KEYWORDS})\\b)|(\\b[A-Za-z_]\\w*(?=\\s*\\())`,
      'g',
    ),
    groups: ['comment', 'comment', 'string', 'number', 'keyword', 'func'],
  },
  rust: {
    regex: new RegExp(
      `(\\/\\/.*$)|(\\/\\*.*?(?:\\*\\/|$))|("(?:\\\\.|[^"\\\\])*")|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:[a-z]+)?\\b)|(\\b(?:${RUST_KEYWORDS})\\b)|(\\b[A-Za-z_]\\w*!?|\\b[A-Z][A-Za-z0-9_]*\\b)(?=\\s*[(!])`,
      'g',
    ),
    groups: ['comment', 'comment', 'string', 'number', 'keyword', 'func'],
  },
  clike: {
    regex: new RegExp(
      `(\\/\\/.*$)|(\\/\\*.*?(?:\\*\\/|$))|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')|(\\b\\d[\\d_]*(?:\\.\\d+)?[fFlLuU]*\\b)|(\\b(?:${C_KEYWORDS})\\b)|(\\b[A-Za-z_]\\w*(?=\\s*\\())`,
      'g',
    ),
    groups: ['comment', 'comment', 'string', 'number', 'keyword', 'func'],
  },
  markup: {
    regex: /(<!--.*?(?:-->|$))|(<\/?[\w:-]+)|(\/?>)|([\w:-]+)(?==)|("[^"]*"|'[^']*')/g,
    groups: ['comment', 'tag', 'tag', 'attr', 'string'],
  },
  css: {
    regex: /(\/\*.*?(?:\*\/|$))|("[^"]*"|'[^']*')|(#[0-9a-fA-F]{3,8}\b)|(\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg)?\b)|([a-zA-Z-]+)(?=\s*:)|([.#][\w-]+)|(@[\w-]+)/g,
    groups: ['comment', 'string', 'number', 'number', 'attr', 'func', 'keyword'],
  },
  yaml: {
    regex: /(?:^|(?<=\s))(#[^\n]*$)|("(?:\\.|[^"\\])*"|'[^']*')|(^\s*[\w.-]+(?=\s*:))|(\b(?:true|false|null|yes|no|on|off)\b)|(\b\d+(?:\.\d+)?\b)/g,
    groups: ['comment', 'string', 'attr', 'keyword', 'number'],
  },
  sql: {
    regex: /(--.*$)|('(?:''|[^'])*')|(\b\d+(?:\.\d+)?\b)|(\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|INDEX|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|AND|OR|NOT|NULL|IS|IN|LIKE|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|UNION|ALL|DISTINCT|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|COUNT|SUM|AVG|MIN|MAX)\b)/gi,
    groups: ['comment', 'string', 'number', 'keyword'],
  },
  diff: {
    regex: /(^\+.*$)|(^-.*$)|(^@@.*$)/g,
    groups: ['add', 'del', 'hunk'],
  },
};

/**
 * Highlight a single line of code. Returns an ANSI-styled string.
 */
export function highlightCodeLine(line, lang, P, theme = THEME) {
  const src = String(line ?? '').replace(/\t/g, '    ');
  const family = langFamily(lang);
  if (family === 'plain') return P.fg(theme.codeText, src);
  const mode = MODES[family];
  if (!mode) return P.fg(theme.codeText, src);
  const regex = new RegExp(mode.regex.source, mode.regex.flags);
  const colors = {
    comment: { fg: theme.codeComment, italic: true },
    string: { fg: theme.codeString },
    number: { fg: theme.codeNumber },
    keyword: { fg: theme.codeKeyword },
    func: { fg: theme.codeFunc },
    variable: { fg: theme.codeVar },
    decorator: { fg: theme.codeAttr },
    tag: { fg: theme.codeTag },
    attr: { fg: theme.codeAttr },
    add: { fg: theme.green },
    del: { fg: theme.red },
    hunk: { fg: theme.blue },
  };
  let out = '';
  let last = 0;
  let m;
  let guard = 0;
  while ((m = regex.exec(src)) !== null && guard++ < 5000) {
    if (m[0] === '') {
      regex.lastIndex++;
      continue;
    }
    if (m.index > last) out += P.fg(theme.codeText, src.slice(last, m.index));
    let style = { fg: theme.codeText };
    for (let g = 1; g < m.length; g++) {
      if (m[g] !== undefined) {
        style = colors[mode.groups[g - 1]] || style;
        break;
      }
    }
    out += P.style(m[0], style);
    last = m.index + m[0].length;
  }
  if (last < src.length) out += P.fg(theme.codeText, src.slice(last));
  return out;
}

export { langFamily };
