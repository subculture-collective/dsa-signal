import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['./**/*.{ts,tsx,css}', '!./**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });

const literal = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|oklch)\(/i;
const paletteClass = /\b(?:bg|text|border(?:-[trblxy])?|outline|ring|shadow|fill|stroke|accent|caret|decoration|divide|from|via|to)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)\b/;

describe('colors', () => {
  // Colors come from the @dsaslate/ui tokens, so that a deployment's theme reaches every page.
  it('has no hard-coded color in the sources', () => {
    expect(sources['./styles.css']).toContain('@dsaslate/ui/theme.css');
    expect(Object.entries(sources).filter(([, text]) => literal.test(text) || paletteClass.test(text)).map(([file]) => file)).toEqual([]);
  });
});
