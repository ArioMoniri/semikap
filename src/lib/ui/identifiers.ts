/**
 * Copy for free text that ends up in exports or the audit log (reader names,
 * stop-rule decision reasons) and for the identifier scan's warnings.
 */
import type { PhiKind, PhiWarning } from '../benchmark/network-log';

/** The hint next to a field whose text is kept or shared. */
export const NO_IDENTIFIERS_HINT = "Don't type patient names or IDs.";

/** Under a field that is checked: the check is a pattern match, not a guarantee. */
export const IDENTIFIER_CHECK_NOTE = 'A pattern check looks for names, dates and ID numbers, but it can miss some.';

const KIND: Record<PhiKind, string> = {
  mrn: 'record numbers',
  ssn: 'social security numbers',
  date: 'dates',
  'name-like': 'names',
  phone: 'phone numbers',
  email: 'email addresses',
  nhs: 'NHS-style numbers',
  labelled: 'labelled patient details',
};

/** "record numbers, names": what the scan found, in words. */
export function identifierKinds(warnings: readonly PhiWarning[]): string {
  return [...new Set(warnings.map((w) => KIND[w.kind]))].join(', ');
}
