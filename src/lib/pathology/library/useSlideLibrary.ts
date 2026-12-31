import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { useBenchmarkStore } from '../../state/benchmarkStore';
import { LIBRARY_EVENT, listLibrary, updateLibrary, type LibrarySlide } from './library';

/** The profile's slide library, read again whenever it changes. */
export function useSlideLibrary() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [slides, setSlides] = useState<LibrarySlide[] | null>(null);
  useEffect(() => {
    if (!profileId) {
      setSlides([]);
      return;
    }
    let live = true;
    const load = () => void listLibrary(profileId).then((l) => live && setSlides(l));
    load();
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === profileId) load();
    };
    globalThis.addEventListener(LIBRARY_EVENT, on);
    return () => {
      live = false;
      globalThis.removeEventListener(LIBRARY_EVENT, on);
    };
  }, [profileId]);
  const update = useCallback(
    async (fn: (l: LibrarySlide[]) => LibrarySlide[]) => {
      if (!profileId) throw new Error('Open a profile first.');
      await updateLibrary(profileId, fn);
    },
    [profileId]
  );
  return { slides, update, profileId };
}

/** The slide chosen in the library to open next in Pathology, checked by SHA-256 when it opens. */
export const useExpectedSlide = create<{ expected: { sha256: string; name: string } | null; expect(s: { sha256: string; name: string } | null): void }>((set) => ({
  expected: null,
  expect: (expected) => set({ expected }),
}));
