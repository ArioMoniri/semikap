// jpegxr (BSD-3-Clause wrapper of Microsoft's jxrlib, BSD 2-Clause) ships an
// Emscripten build without TypeScript types. This is the part of its
// surface src/lib/pathology/tilesources/jpegxr.ts uses.
declare module 'jpegxr' {
  export interface JpegXrImage {
    width: number;
    height: number;
    pixelInfo: {
      channels: number;
      colorFormat: string;
      bitDepth: string;
      bitsPerPixel: number;
      hasAlpha: boolean;
      bgr: boolean;
    };
    bytes: Uint8Array;
  }
  export interface JpegXrCodec {
    decode(bytes: Uint8Array): JpegXrImage;
  }
  const factory: () => Promise<JpegXrCodec>;
  export default factory;
}
