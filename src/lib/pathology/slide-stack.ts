// Slides that hold more than the one image shown (#284): several channels
// (fluorescence MRXS, CZI, OME-TIFF) or several focal planes (CZI, OME-TIFF,
// NDPI). The viewer shows one channel or plane, and says which; a model runs
// on such a slide only when its manifest names the channel or plane it takes.
// Choosing another channel or plane is not possible yet.

import type { PathologyManifest, SlideChannels, SlideFocalPlanes, SlideMetadata } from '../../types';

type Stack = Pick<SlideMetadata, 'channels' | 'focalPlanes'>;

function channelNote(c: SlideChannels): string {
  if (c.shown.length === 1) {
    const i = c.shown[0]!;
    return `Channel ${i + 1} of ${c.names.length} (${c.names[i]}) shown`;
  }
  return `${c.names.length} channels (${c.names.join(', ')}) shown together in one colour image`;
}

/** The same, inside a sentence. */
function shownPhrase(c: SlideChannels): string {
  if (c.shown.length > 1) return 'they are shown together in one colour image';
  const i = c.shown[0]!;
  return `only channel ${i + 1} (${c.names[i]}) is shown`;
}

const planeNote = (p: SlideFocalPlanes): string => `Focal plane ${p.shown + 1} of ${p.count} shown`;

/** What the slide details say: "Channel 1 of 3 (DAPI) shown", "Focal plane 1 of 5 shown". */
export function slideStackNotes(meta: Stack): string[] {
  return [
    ...(meta.channels ? [channelNote(meta.channels)] : []),
    ...(meta.focalPlanes ? [planeNote(meta.focalPlanes)] : []),
  ];
}

/** "DAPI" matches "DAPI 02" and "dapi"; "FITC" does not match "FITC2". */
function sameChannel(slideName: string, wanted: string): boolean {
  const a = slideName.trim().toLowerCase();
  const b = wanted.trim().toLowerCase();
  return a === b || (a.startsWith(b) && /^[^a-z0-9]/.test(a.slice(b.length)));
}

/**
 * Why a model is not run on this slide, or null when it may be. A slide with
 * several channels or focal planes needs a model that names the one it takes
 * (manifest `inputChannel`, `inputFocalPlane`), and that one must be the one
 * shown, since no other can be chosen yet.
 */
export function slideStackRefusal(
  meta: Stack,
  manifest: Pick<PathologyManifest, 'inputChannel' | 'inputFocalPlane'>
): string | null {
  const c = meta.channels;
  if (c) {
    const has = `This slide has ${c.names.length} channels (${c.names.join(', ')}).`;
    const wanted = manifest.inputChannel;
    if (wanted === undefined) {
      return (
        `${has} The model does not say which channel it takes, so it is not run. ` +
        'A model for such slides names it in its manifest ("inputChannel").'
      );
    }
    const together = c.shown.length > 1;
    if (wanted.toLowerCase() === 'all') {
      if (!together) {
        return `${has} The model takes all channels together, but ${shownPhrase(c)}.`;
      }
    } else if (together || !sameChannel(c.names[c.shown[0]!]!, wanted)) {
      return `${has} The model takes channel "${wanted}", but ${shownPhrase(c)}; choosing a channel is not possible yet.`;
    }
  }
  const p = meta.focalPlanes;
  if (p) {
    const has = `This slide has ${p.count} focal planes.`;
    const wanted = manifest.inputFocalPlane;
    if (wanted === undefined) {
      return (
        `${has} The model does not say which focal plane it takes, so it is not run. ` +
        'A model for such slides names it in its manifest ("inputFocalPlane").'
      );
    }
    if (wanted !== 'any' && wanted !== p.shown + 1) {
      return `${has} The model takes focal plane ${wanted}, but plane ${p.shown + 1} is shown; choosing a plane is not possible yet.`;
    }
  }
  return null;
}
