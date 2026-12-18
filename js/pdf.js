// Minimal multi-page PDF that embeds one JPEG per page (no dependencies).
// pages: [{ jpeg: Uint8Array, w, h }]. Object ids: 1 catalog, 2 page tree, then (page, image, content) per page.
export function pagesToPdf(pages) {
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const add = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
  const obj = (n, body) => { offs[n] = len; add(`${n} 0 obj\n${body}\nendobj\n`); };

  add('%PDF-1.4\n');
  obj(1, '<</Type/Catalog/Pages 2 0 R>>');
  obj(2, `<</Type/Pages/Kids[${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}]/Count ${pages.length}>>`);
  pages.forEach(({ jpeg, w, h }, i) => {
    const pg = 3 + 3 * i, im = pg + 1, ct = pg + 2;
    const k = Math.min(595 / w, 842 / h);               // fit within A4, keep aspect
    const pw = +(w * k).toFixed(2), ph = +(h * k).toFixed(2);
    obj(pg, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pw} ${ph}]/Resources<</XObject<</Im0 ${im} 0 R>>>>/Contents ${ct} 0 R>>`);
    offs[im] = len;
    add(`${im} 0 obj\n<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>\nstream\n`);
    add(jpeg);
    add('\nendstream\nendobj\n');
    const c = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(ct, `<</Length ${c.length}>>\nstream\n${c}\nendstream`);
  });
  const size = 3 + 3 * pages.length, xref = len;
  let x = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) x += `${String(offs[n]).padStart(10, '0')} 00000 n \n`;
  add(`${x}trailer\n<</Size ${size}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
