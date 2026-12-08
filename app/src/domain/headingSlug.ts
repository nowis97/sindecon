/** Genera un identificador URL/DOM seguro para encabezados Markdown en español. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Construye el ID de ancla DOM `#reader-sec-...` removiendo marcas de división `(Parte N)`. */
export function buildSectionAnchorId(headingTitle: string): string {
  const withoutPartSuffix = headingTitle
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+\(Parte\s+\d+\)\s*$/i, '')
    .trim()
  const slug = slugifyHeading(withoutPartSuffix)
  return slug ? `reader-sec-${slug}` : 'reader-sec-inicio'
}
