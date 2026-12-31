// @cornerstonejs/codec-charls ships an Emscripten build of CharLS without
// TypeScript types. Only the decode-only factory is imported by the app
// (src/lib/pathology/tilesources/frame-codecs.ts); this is the part of its
// surface that module uses.
declare module '@cornerstonejs/codec-charls/decodewasmjs' {
  interface CharlsFrameInfo {
    width: number;
    height: number;
    bitsPerSample: number;
    componentCount: number;
  }
  interface JpegLSDecoder {
    getEncodedBuffer(length: number): Uint8Array;
    decode(): void;
    getFrameInfo(): CharlsFrameInfo;
    /** 0 none (one plane per component), 1 line, 2 sample. */
    getInterleaveMode(): number;
    getNearLossless(): number;
    getDecodedBuffer(): Uint8Array;
    delete(): void;
  }
  interface CharlsModule {
    JpegLSDecoder: new () => JpegLSDecoder;
  }
  interface CharlsOptions {
    locateFile?: (path: string, scriptDirectory: string) => string;
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }
  const factory: (options?: CharlsOptions) => Promise<CharlsModule>;
  export default factory;
}
