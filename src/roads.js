// Riferimenti stradali in forma unica: "S.S. 10" / "SS10" / "ss 10 bis" → "SS10BIS".
// Deve restare allineato con normRef() in scripts/build-data.mjs.
export function normRef(ref) {
  if (!ref) return null;
  const r = String(ref).toUpperCase().replace(/[.\s-]/g, '').replace(/^([A-Z]+)0+(\d)/, '$1$2'); // SP04 → SP4
  return /^(A|SS|SP|SR|SRT|SPR|SGC|RA|T)\d+[A-Z]*$/.test(r) ? r : null;
}

// Etichetta leggibile: "SS10" → "SS 10", "A1" → "A1".
export function roadLabel(ref) {
  if (!ref) return '';
  return ref.startsWith('A') && /^A\d/.test(ref) ? ref : ref.replace(/^([A-Z]+)(\d)/, '$1 $2');
}
