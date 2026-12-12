/**
 * Small regex and text helpers shared by the scanner modules.
 *
 * Part of provedead (skills/provedead/scripts/provedead.mjs). Zero dependencies; pure functions only,
 * so they can be unit-tested directly (tests/unit/).
 */

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function identifierRegex(name, flags = '') {
  return new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`, flags);
}

export function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}
