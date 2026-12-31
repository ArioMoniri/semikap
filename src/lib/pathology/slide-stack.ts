// Slides that hold more than the one image shown (#284): several channels
// (fluorescence MRXS, CZI, OME-TIFF, DICOM) or several focal planes (CZI,
// OME-TIFF, NDPI, DICOM). The viewer says which channels and plane are shown;
// the channel panel chooses them (A1, stack-view.ts). A model runs on such a
// slide only when its manifest names the channel or plane it takes and that
// one is shown.

import type { PathologyManifest, SlideChannels, SlideFocalPlanes, SlideMetadata } from '../../types';

type Stack = Pick<SlideMetadata, 'channels' | 'focalPlanes'>;

function channelNote(c: SlideChannels): string {
  if (c.shown.length === 1) {
    const i = c.shown[0]!;
    return `Channel ${i + 1} of ${c.names.length} (${c.names[i]}) shown`;
  }
  const names = c.shown.map((i) => c.names[i]);
  if (c.shown.length === c.names.length) {
    return `${c.names.length} channels (${names.join(', ')}) shown together in one colour image`;
  }
  return `${c.shown.length} of ${c.names.length} channels (${names.join(', ')}) shown together in one colour image`;
}

/** The same, inside a sentence. */
function shownPhrase(c: SlideChannels): string {
  if (c.shown.length > 1) return 'channels are shown together in one colour image';
  const i = c.shown[0]!;
  return `only channel ${i + 1} (${c.names[i]}) is shown`;
}

const planeNote = (p: SlideFocalPlanes): string =>
  p.projection === 'extended-focus'
    ? `Extended focus of ${p.count} focal planes shown`
    : `Focal plane ${p.shown + 1} of ${p.count} shown`;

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
 * shown (chosen in the channel panel). "any" plane accepts the extended focus.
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
      if (c.shown.length !== c.names.length) {
        return `${has} The model takes all channels together, but ${shownPhrase(c)}. Turn every channel on under Channels.`;
      }
    } else if (together || !sameChannel(c.names[c.shown[0]!]!, wanted)) {
      return `${has} The model takes channel "${wanted}", but ${shownPhrase(c)}. Show that channel alone under Channels.`;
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
    if (wanted !== 'any' && p.projection === 'extended-focus') {
      return `${has} The model takes focal plane ${wanted}, but the extended focus of every plane is shown. Choose plane ${wanted} under Focal plane.`;
    }
    if (wanted !== 'any' && wanted !== p.shown + 1) {
      return `${has} The model takes focal plane ${wanted}, but plane ${p.shown + 1} is shown. Choose plane ${wanted} under Focal plane.`;
    }
  }
  return null;
}
