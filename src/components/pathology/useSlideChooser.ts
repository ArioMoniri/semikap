import { useCallback } from 'react';
import { pickDirectoryFiles, pickFile, type PickedFile } from '../../lib/fs/filesystem';
import { slideFromFiles } from '../../lib/pathology/slide-files';
import type { PickedSlide } from '../../types';

const SLIDE_ACCEPT: Record<string, string[]> = {
  'image/tiff': ['.tif', '.tiff'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/jp2': ['.jp2', '.j2k'],
  'application/octet-stream': ['.svs', '.ndpi', '.scn', '.mrxs', '.czi'],
};

export interface SlideChoice {
  onPicked(slide: PickedSlide): void;
  /** A selection that is not one slide (several MRXS slides at once). */
  onError(message: string): void;
}

/**
 * Choosing a slide: one file, or for MRXS the folder that holds it. Shared by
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
    // Any file: the loader detects the format from the file header.
    const file = await pickFile(SLIDE_ACCEPT, { anyFile: true });
    if (file) choose([file]);
  }, [choose]);

  // MRXS slides are a .mrxs file and a folder: pick the folder holding both.
  const pickFolder = useCallback(async () => {
    choose(await pickDirectoryFiles());
  }, [choose]);

  return { choose, pick, pickFolder };
}
