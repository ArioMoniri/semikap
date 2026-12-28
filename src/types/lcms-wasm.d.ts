// lcms-wasm (LittleCMS 2.16 in WebAssembly, MIT) ships no TypeScript types.
// This is the part of its surface the slide colour profile uses
// (src/lib/pathology/colour-profile.ts).
declare module 'lcms-wasm' {
  type Handle = number;
  interface Lcms {
    cmsOpenProfileFromMem(bytes: Uint8Array, size: number): Handle;
    cmsCreate_sRGBProfile(): Handle;
    cmsCloseProfile(profile: Handle): void;
    cmsCreateTransform(input: Handle, inputFormat: number, output: Handle, outputFormat: number, intent: number, flags: number): Handle;
    cmsDoTransform(transform: Handle, input: ArrayLike<number>, pixels: number): Uint8Array;
    cmsDeleteTransform(transform: Handle): void;
  }
  export function instantiate(opts?: { locateFile?: (name: string, prefix: string) => string }): Promise<Lcms>;
  export const TYPE_RGBA_8: number;
  export const cmsFLAGS_COPY_ALPHA: number;
  export const LCMS_VERSION: number;
}

declare module 'lcms-wasm/dist/lcms.wasm?url' {
  const url: string;
  export default url;
}
