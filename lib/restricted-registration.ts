// WhatsApp and other mobile clipboard sources can introduce casing and whitespace.
export function normalizeRestrictedCode(raw:string):string|null {
  const code=raw.replace(/\s/g,"").toLowerCase();
  return /^[a-f0-9]{32}$/.test(code)?code:null;
}
