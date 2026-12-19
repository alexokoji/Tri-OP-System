/** Client records: the columns read, the profile shaped for output (identification masked), and a profile merged from what was sent. */
import { decryptJson, encryptJson } from '../../common/crypto';

export const CLIENT_COLS = `c.id, c.name, c.phone, c.phone_norm, c.email, c.assigned_officer_id, c.created_at, coalesce(c.kyc->'docs', '{}'::jsonb) AS kyc, c.kyc->>'address' AS address, c.profile, c.payment_status, c.hni, c.residency, c.last_contact_at, c.product_interest, c.import_plan, c.import_next_due, c.import_balance_kobo`;
export const mask = (v?: string | null) => (v ? '*'.repeat(Math.max(0, v.length - 4)) + v.slice(-4) : null);
/** What leaves the server: the profile without the encrypted identification numbers, which are shown masked (full values: GET clients/:id/identity). */
export function shapeClient<T extends { profile?: any }>(row: T | null | undefined): T | null {
  if (!row) return null;
  const { nin_enc, id_number_enc, ...rest } = (row.profile ?? {}) as Record<string, any>;
  const read = (blob?: string) => { try { return blob ? String(decryptJson(blob)) : null; } catch { return null; } };
  return { ...row, profile: { ...rest, has_nin: !!nin_enc, nin_masked: mask(read(nin_enc)), id_number_masked: mask(read(id_number_enc)) } };
}
/** Merges what was sent into the stored profile. Empty text clears a field; the identification numbers are encrypted before they are stored. */
export function mergeProfile(stored: Record<string, any>, sent: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...stored };
  for (const [k, v] of Object.entries(sent)) {
    if (v === undefined) continue;
    if (k === 'nin' || k === 'id_number') { const col = k + '_enc'; if (v === '') delete out[col]; else out[col] = encryptJson(v); continue; }
    if (k === 'next_of_kin') { const nok = { ...(out.next_of_kin ?? {}) }; for (const [nk, nv] of Object.entries(v as Record<string, any>)) { if (nv === '' || nv == null) delete nok[nk]; else nok[nk] = nv; } out.next_of_kin = nok; continue; }
    if (k === 'website_form') {
      // The subscription form: the signature, the terms and the extra answers merge field by field, so saving one answer never wipes the rest
      const wf = { ...(out.website_form ?? {}) }; const { extra, ...flat } = v as Record<string, any>;
      for (const [fk, fv] of Object.entries(flat)) { if (fv === undefined) continue; if (fv === '' || fv == null) delete wf[fk]; else wf[fk] = fv; }
      if (extra && typeof extra === 'object') { const ex = { ...(wf.extra ?? {}) }; for (const [ek, ev] of Object.entries(extra)) { if (ev === '' || ev == null) delete ex[ek]; else ex[ek] = ev; } wf.extra = ex; }
      out.website_form = wf; continue;
    }
    if (v === '' || v == null) delete out[k]; else out[k] = v;
  }
  return out;
}


/** What a client's record still lacks before they can buy: used by the website and Tri-Pay to know what to ask for. */
export function registrationChecklist(p: Record<string, any> | null | undefined) {
  const x = p ?? {};
  return { client_registered: true, identification: !!(x.has_nin || x.id_number_masked), next_of_kin: !!x.next_of_kin?.name, passport_photo: !!x.photo_file_id, id_document: !!x.nin_doc, terms_signed: !!x.website_form?.terms_accepted };
}
