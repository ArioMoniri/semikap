/**
 * The desktop app's native runtime over stdin and stdout (src-tauri/examples/ort_stdio.rs), as a
 * NativeTransport: the same Rust functions the app's ort_* commands call, the same wire formats.
 * `provider` sets TAMIAS_NATIVE_EP for the process (cpu, webgpu, coreml, directml, ...).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { decodeTensor, type NativeOp, type NativeTransport } from '../../src/lib/inference/native-backend';

export class Harness implements NativeTransport {
  private child: ChildProcessWithoutNullStreams;
  private buf = Buffer.alloc(0);
  private waiting: Array<(status: number, payload: Buffer) => void> = [];
  readonly stderr: string[] = [];

  constructor(path: string, provider?: string) {
    const env = { ...process.env };
    if (provider) env.TAMIAS_NATIVE_EP = provider;
    else delete env.TAMIAS_NATIVE_EP;
    this.child = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'], env });
    this.child.stderr.on('data', (d: Buffer) => this.stderr.push(d.toString()));
    this.child.stdout.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      while (this.buf.length >= 5) {
        const len = this.buf.readUInt32LE(1);
        if (this.buf.length < 5 + len) break;
        const status = this.buf[0]!;
        const payload = Buffer.from(this.buf.subarray(5, 5 + len));
        this.buf = this.buf.subarray(5 + len);
        this.waiting.shift()?.(status, payload);
      }
    });
  }

  private send(header: object, body: Uint8Array = new Uint8Array(0)): Promise<Buffer> {
    const h = Buffer.from(JSON.stringify(header));
    const frame = Buffer.alloc(8 + h.length + body.byteLength);
    frame.writeUInt32LE(h.length, 0);
    h.copy(frame, 4);
    frame.writeUInt32LE(body.byteLength, 4 + h.length);
    Buffer.from(body.buffer, body.byteOffset, body.byteLength).copy(frame, 8 + h.length);
    return new Promise((resolve, reject) => {
      this.waiting.push((status, payload) => (status === 0 ? resolve(payload) : reject(new Error(payload.toString()))));
      this.child.stdin.write(frame);
    });
  }

  async call<T>(op: NativeOp): Promise<T> {
    const json = async (p: Promise<Buffer>) => JSON.parse((await p).toString()) as T;
    const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    switch (op.op) {
      case 'available':
        return json(this.send({ op: 'available' }));
      case 'create':
        return json(this.send({ op: 'create', ...(op.cpuOnly ? { cpu_only: true } : {}) }, op.model));
      case 'run': {
        const bytes = new Uint8Array(op.data.buffer, op.data.byteOffset, op.data.byteLength);
        return decodeTensor(ab(await this.send({ op: 'run', id: op.id, input: op.input, dims: op.dims }, bytes))) as T;
      }
      case 'runNamed':
        return ab(await this.send({ op: 'run_named', id: op.id }, op.body)) as T;
      case 'report':
        return json(this.send({ op: 'report', id: op.id }));
      case 'release':
        await this.send({ op: 'release', id: op.id });
        return undefined as T;
    }
  }

  async open(): Promise<number> {
    return (JSON.parse((await this.send({ op: 'sessions' })).toString()) as { open: number }).open;
  }

  close(): void {
    this.child.stdin.end();
  }
}
