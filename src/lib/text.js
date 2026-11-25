export const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Lowercase, ascii-only, dash-separated identifier. */
export const slugify = (s) =>
  collapse(s)
    .toLowerCase()
    .replace(/[‡†§*]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Aggressive normalisation used to match names across Azure pages. */
export const normalizeName = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export const truncate = (s, max) => {
  const t = collapse(s);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.-]+$/, '')}…`;
};

export const escapeXml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
