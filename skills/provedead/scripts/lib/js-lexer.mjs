/**
 * Zero-dependency JS/TS lexer: strips comments (`stripped`) and masks string/template/regex literal
 * bodies (`codeOnly`) while preserving every newline so reported line numbers stay exact.
 *
 * Part of provedead (skills/provedead/scripts/provedead.mjs). Zero dependencies; pure functions only,
 * so they can be unit-tested directly (tests/unit/).
 */

export const REGEX_PREFIX_WORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'new',
  'else',
  'do',
  'instanceof'
]);

export const CONTROL_PAREN_WORDS = new Set(['if', 'while', 'for', 'with']);

export function lexJsSource(source) {
  const len = source.length;
  let out = '';
  let code = '';
  let i = 0;
  let lastSig = '';
  let lastWord = '';
  let prevWord = '';
  let canRegexAfterParen = false;
  const parenControlStack = [];
  const templateBraceDepths = [];

  const canStartRegex = () => {
    if (!lastSig) return true;
    if (lastSig === ')' && canRegexAfterParen) return true;
    if ('(,=:[!&|?;{}+-*%^~<>'.includes(lastSig)) return true;
    if (REGEX_PREFIX_WORDS.has(lastWord)) return true;
    return false;
  };

  const scanTemplateBody = () => {
    while (i < len) {
      const ch = source[i];
      if (ch === '\\' && source[i + 1] === '\r' && source[i + 2] === '\n') {
        out += '\\\r\n';
        code += ' \r\n';
        i += 3;
        continue;
      }
      if (ch === '\\' && i + 1 < len) {
        const nxt = source[i + 1];
        out += ch + nxt;
        code += nxt === '\n' ? ' \n' : '  ';
        i += 2;
        continue;
      }
      if (ch === '`') {
        out += ch;
        code += ch;
        i += 1;
        lastSig = '`';
        prevWord = lastWord;
        lastWord = '';
        canRegexAfterParen = false;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        out += '${';
        code += '${';
        i += 2;
        lastSig = '{';
        prevWord = lastWord;
        lastWord = '';
        canRegexAfterParen = false;
        templateBraceDepths.push(0);
        return;
      }
      out += ch;
      code += ch === '\n' ? '\n' : ' ';
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single- or double-quoted string literal (handles CRLF line continuations)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const quoteStart = i;
      const codeStart = code.length;
      out += ch;
      code += ch;
      i += 1;
      let closed = false;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && source[i + 1] === '\r' && source[i + 2] === '\n') {
          out += '\\\r\n';
          code += ' \r\n';
          i += 3;
          continue;
        }
        if (c === '\\' && i + 1 < len) {
          const nxt = source[i + 1];
          out += c + nxt;
          code += nxt === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        out += c;
        code += c === quote || c === '\n' ? c : ' ';
        i += 1;
        if (c === quote) {
          closed = true;
          break;
        }
        if (c === '\n') break;
      }
      if (!closed) {
        // A JS string cannot span a raw newline, so an unclosed quote is not a string at all
        // (e.g. the apostrophe in JSX text `<p>Don't</p>`). Unmask that span in `codeOnly` so
        // declarations later on the same line are still seen. Every source char maps to exactly
        // one `code` char here, so lengths (and line numbers) stay identical. `stripped` keeps
        // its previous behavior so reference lookups are unchanged.
        code = code.slice(0, codeStart) + ' ' + source.slice(quoteStart + 1, i);
      }
      lastSig = quote;
      prevWord = lastWord;
      lastWord = '';
      canRegexAfterParen = false;
      continue;
    }

    // Template literal
    if (ch === '`') {
      out += ch;
      code += ch;
      i += 1;
      scanTemplateBody();
      continue;
    }

    // Track braces inside template literal `${ ... }`
    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      } else if (ch === '}') {
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          out += '}';
          code += '}';
          i += 1;
          scanTemplateBody();
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      }
    }

    // Line comment `// ...` (preserve newline)
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment `/* ... */` (preserve newlines so line numbers remain exact)
    if (ch === '/' && next === '*') {
      out += ' ';
      code += ' ';
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        if (source[i] === '\n') {
          out += '\n';
          code += '\n';
        }
        i += 1;
      }
      continue;
    }

    // Regex literal `/.../flags` (never treat JSX closing `</Tag>`, `</>` or self-closing `/>` as regex)
    if (ch === '/' && next && next !== '/' && next !== '*' && next !== '>' && source[i - 1] !== '<' && canStartRegex()) {
      out += ch;
      code += ch;
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && i + 1 < len) {
          const nxt = source[i + 1];
          out += c + nxt;
          code += nxt === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        out += c;
        const closing = (c === '/' && !inClass) || c === '\n';
        code += closing ? c : ' ';
        i += 1;
        if (closing) break;
      }
      lastSig = '/';
      prevWord = lastWord;
      lastWord = '';
      canRegexAfterParen = false;
      continue;
    }

    // Identifiers (property names after `.` like `obj.in` are NOT keyword regex prefixes)
    if (/[A-Za-z_$]/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) {
        word += source[i];
        i += 1;
      }
      out += word;
      code += word;
      const isMemberProp = lastSig === '.';
      prevWord = lastWord;
      lastWord = isMemberProp ? '' : word;
      lastSig = word[word.length - 1];
      canRegexAfterParen = false;
      continue;
    }

    out += ch;
    code += ch;
    if (!/\s/.test(ch)) {
      if (ch === '(') {
        const isControlParen =
          CONTROL_PAREN_WORDS.has(lastWord) || (lastWord === 'await' && prevWord === 'for');
        parenControlStack.push(isControlParen);
        canRegexAfterParen = false;
      } else if (ch === ')') {
        canRegexAfterParen = Boolean(parenControlStack.pop());
      } else {
        canRegexAfterParen = false;
      }
      lastSig = ch;
      prevWord = lastWord;
      lastWord = '';
    }
    i += 1;
  }

  return { stripped: out, codeOnly: code };
}

export function stripJsComments(source) {
  return lexJsSource(source).stripped;
}

// Splits the body of an object literal (starting right after its `{`) into top-level entries.
// Expects `codeOnly` text, where string/template/regex bodies are already masked, so only
// real `{[(` / `)]}` brackets affect depth.
export function splitTopLevelObjectEntries(text, start) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{' || ch === '[' || ch === '(') {
      // Brackets never belong to a key: `method() {}` must read as `method`, not `method)`.
      if (depth === 0) current += ' ';
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      if (depth === 0) {
        parts.push(current);
        return parts;
      }
      depth -= 1;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    // Only depth-0 text matters: an entry's key always sits before any nested bracket.
    if (depth === 0) current += ch;
  }
  parts.push(current);
  return parts;
}
