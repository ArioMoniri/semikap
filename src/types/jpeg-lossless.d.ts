// jpeg-lossless-decoder-js names a types file it does not ship. This is the
// part of its Decoder that src/lib/pathology/tilesources/frame-codecs.ts uses.
declare module 'jpeg-lossless-decoder-js' {
  export class Decoder {
    xDim: number;
    yDim: number;
    numComp: number;
    precision: number | undefined;
    decode(buffer: ArrayBuffer, offset?: number, length?: number, numBytes?: number): Uint8Array | Uint16Array;
  }
}
