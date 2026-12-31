// The pathology export panel's save: every derived file goes through the
// de-identification check (derived.ts) just before it is written (#378).

import { saveBytes as saveFile } from '../../fs/filesystem';
import { asBytes, type Bytes } from '../../../types';
import { scrubDerived } from './derived';

export function saveBytes(bytes: Bytes, suggestedName: string, description: string, acceptExt: string): Promise<boolean> {
  return saveFile(asBytes(scrubDerived(bytes, suggestedName)), suggestedName, description, acceptExt);
}
