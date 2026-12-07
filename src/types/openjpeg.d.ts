// @cornerstonejs/codec-openjpeg ships an Emscripten build of OpenJPEG without
// TypeScript types. Only the decode-only factory is imported by the app
// (src/lib/pathology/tilesources/jp2k.ts); this is the part of its surface
// that module uses.
declare module '@cornerstonejs/codec-openjpeg/decodewasmjs' {
  interface OpenJpegFrameInfo {
    width: number;
    height: number;
    bitsPerSample: number;
    componentCount: number;
    isSigned: boolean;
  }
  interface J2KDecoder {
    getEncodedBuffer(length: number): Uint8Array;
    decode(): void;
    decodeSubResolution(decompositionLevel: number, layer: number): void;
    getFrameInfo(): OpenJpegFrameInfo;
    getDecodedBuffer(): Uint8Array;
    getNumDecompositions(): number;
    delete(): void;
  }
  interface OpenJpegModule {
    J2KDecoder: new () => J2KDecoder;
  }
  interface OpenJpegOptions {
    locateFile?: (path: string, scriptDirectory: string) => string;
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }
  const factory: (options?: OpenJpegOptions) => Promise<OpenJpegModule>;
  export default factory;
}
