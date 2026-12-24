/**
 * Puts the real values back into a model's reply, inside the gateway.
 *
 * Allius returns a map from each stand-in to the real value it replaced. The
 * reply is restored here from that map, so neither the reply nor the map is
 * sent back to Allius.
 */

const WORD = /^\p{L}+(?:['-]\p{L}+)*$/u;

const sameCase = (like: string, real: string): string => {
  if (like === like.toLowerCase() && like !== like.toUpperCase())
    return real.toLowerCase();
  if (like === like.toUpperCase() && like !== like.toLowerCase())
    return real.toUpperCase();
  return real;
};

/**
 * A first or last name written alone, when the stand-in and the real value are
 * both two-word names: a model told about "Sylvie Nakashima" often writes
 * "Sylvie". A half that is the same in both names, that appears in any real
 * name, or that two stand-ins share with different real halves is left out.
 */
const halfNames = (map: Record<string, string>): Record<string, string> => {
  const realWords = new Set(
    Object.values(map).flatMap((real) => real.toLowerCase().split(/\s+/))
  );
  const halves = new Map<string, string | null>();
  for (const [standIn, real] of Object.entries(map)) {
    const fake = standIn.split(/\s+/);
    const actual = real.split(/\s+/);
    if (fake.length !== 2 || actual.length !== 2) continue;
    if (![...fake, ...actual].every((part) => WORD.test(part))) continue;
    fake.forEach((half, i) => {
      if (half === actual[i] || realWords.has(half.toLowerCase())) return;
      const seen = halves.get(half);
      halves.set(
        half,
        seen === undefined || seen === actual[i] ? actual[i] : null
      );
    });
  }
  const out: Record<string, string> = {};
  for (const [half, real] of halves) if (real !== null) out[half] = real;
  return out;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const restore = (text: string, map: Record<string, string>): string => {
  const whole: Record<string, string> = {};
  for (const [standIn, real] of Object.entries(map)) {
    if (standIn && standIn !== real && !(standIn in whole))
      whole[standIn] = real;
  }
  for (const [standIn, real] of Object.entries({ ...whole })) {
    for (const form of [standIn.toLowerCase(), standIn.toUpperCase()]) {
      if (!(form in whole)) whole[form] = sameCase(form, real);
    }
  }
  const halves = Object.fromEntries(
    Object.entries(halfNames(map)).filter(([half]) => !(half in whole))
  );

  const alternatives = [
    ...Object.keys(whole).map((key) => ({ key, source: escape(key) })),
    ...Object.keys(halves).map((key) => ({
      key,
      source: `(?<![\\p{L}\\p{N}])${escape(key)}(?![\\p{L}\\p{N}])`,
    })),
  ].sort((a, b) => b.key.length - a.key.length);
  if (alternatives.length === 0) return text;

  // Longest first, so a full name wins over the half it starts with.
  const pattern = new RegExp(alternatives.map((a) => a.source).join('|'), 'gu');
  return text.replace(pattern, (found) => whole[found] ?? halves[found]);
};
