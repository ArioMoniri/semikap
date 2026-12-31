import { useCallback } from 'react';
import { pickDirectoryFiles, pickFiles, type PickedFile } from '../../lib/fs/filesystem';
import { slideFromFiles } from '../../lib/pathology/slide-files';
import type { PickedSlide } from '../../types';

const SLIDE_ACCEPT: Record<string, string[]> = {
  'image/tiff': ['.tif', '.tiff'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/jp2': ['.jp2', '.j2k'],
  'application/octet-stream': ['.svs', '.ndpi', '.scn', '.mrxs', '.czi', '.bif'],
  'application/dicom': ['.dcm'],
};

export interface SlideChoice {
  onPicked(slide: PickedSlide): void;
  /** A selection that is not one slide (several MRXS slides at once). */
  onError(message: string): void;
}

/**
 * Choosing a slide: one file, the files of a DICOM whole-slide image (one per
 * level), or for MRXS or DICOM the folder that holds it. Shared by
 * the Open panel and the empty viewer's "Choose a slide", which opens the
 * file picker itself, as Radiology's "Choose files" does (#270).
 */
export function useSlideChooser({ onPicked, onError }: SlideChoice) {
  const choose = useCallback(
    (files: PickedFile[]) => {
      let slide: PickedSlide | null;
      try {
        slide = slideFromFiles(files);
      } catch (e) {
        onError((e as Error).message);
        return;
      }
      if (slide) onPicked(slide);
    },
    [onPicked, onError]
  );

  const pick = useCallback(async () => {
    // Any file: the loader detects the format from the file header. Several
    // files are one DICOM whole-slide image (one file per level).
    const picked = await pickFiles(SLIDE_ACCEPT, { anyFile: true });
    if (picked.length) choose(picked);
  }, [choose]);

  // MRXS slides are a .mrxs file and a folder: pick the folder holding both.
  // A DICOM whole-slide image's folder holds its levels.
  const pickFolder = useCallback(async () => {
    choose(await pickDirectoryFiles());
  }, [choose]);

  return { choose, pick, pickFolder };
}
