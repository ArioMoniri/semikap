import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  OffthreadVideo,
  Sequence,
  continueRender,
  delayRender,
  interpolate,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import edit from './edit.json';
import { APP, FPS, SCENES, cameraAt, cameraKeys, cursorAt, type Scene } from './timeline';

const W = 1920;
const H = 1080;
/** The app's window on the canvas: 1440 × 900 shown at 1536 × 960. */
const WIN = { x: 192, y: 26, width: 1536, height: 960 };
const K = WIN.width / APP.width;
const INK = '#0B1D3A';
const MUTED = '#5B6678';
const BG = '#EEF1F5';
const FONT = "'Inter Variable', 'Inter', system-ui, sans-serif";

const INTRO = Math.round(edit.introSeconds * FPS);
const OUTRO = Math.round(edit.outroSeconds * FPS);
const FADE = 8;

function useFont(): void {
  const [handle] = useState(() => delayRender('Inter'));
  useEffect(() => {
    const face = new FontFace('Inter Variable', `url(${staticFile('fonts/inter-latin-wght-normal.woff2')}) format('woff2')`, { weight: '100 900' });
    face
      .load()
      .then((f) => {
        document.fonts.add(f);
        continueRender(handle);
      })
      .catch(() => continueRender(handle));
  }, [handle]);
}

const fadeInOut = (frame: number, frames: number, edge = FADE) =>
  interpolate(frame, [0, edge, frames - edge, frames], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

function Logo({ width }: { width: number }) {
  return <Img src={staticFile('logo/tamias-lockup-horizontal.svg')} style={{ width }} />;
}

/** Plain title card: the logo, a line, and "Research use only". */
function Card({ frames, lines, small }: { frames: number; lines: string[]; small: string }) {
  const frame = useCurrentFrame();
  const o = fadeInOut(frame, frames, 14);
  const rise = interpolate(frame, [0, 18], [8, 0], { extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: o, fontFamily: FONT }}>
      <div style={{ transform: `translateY(${rise}px)`, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 34 }}>
        <Logo width={520} />
        {lines.map((l) => (
          <div key={l} style={{ fontSize: 36, color: INK, fontWeight: 450, letterSpacing: -0.2 }}>
            {l}
          </div>
        ))}
      </div>
      <div style={{ position: 'absolute', bottom: 64, fontSize: 24, color: MUTED }}>{small}</div>
    </AbsoluteFill>
  );
}

function Cursor({ x, y, press }: { x: number; y: number; press: number }) {
  const s = 1 - 0.18 * press;
  return (
    <svg
      width={34}
      height={34}
      viewBox="0 0 24 24"
      style={{ position: 'absolute', left: x - 6, top: y - 3, transform: `scale(${s})`, transformOrigin: '6px 3px', filter: 'drop-shadow(0 1px 1.5px rgba(0,0,0,0.25))' }}
    >
      <path d="M5.5 3.2 L5.5 19.6 L9.6 15.7 L12.4 21.6 L15.1 20.4 L12.4 14.6 L18.2 14.6 Z" fill="#111" stroke="#fff" strokeWidth={1.4} strokeLinejoin="round" />
    </svg>
  );
}

/** One flow: its kept clips, the camera on the clicks, the cursor, its caption. */
function SceneView({ scene, zoom }: { scene: Scene; zoom: boolean }) {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const keys = zoom ? cameraKeys(scene.clicks, scene.frames / FPS) : [{ t: 0, s: 1, x: APP.width / 2, y: APP.height / 2 }];
  const cam = cameraAt(keys, t);
  const cur = cursorAt(scene.clicks, t);
  const tx = WIN.width / 2 - cam.x * K * cam.s;
  const ty = WIN.height / 2 - cam.y * K * cam.s;
  const caption = [...scene.captions].reverse().find((c) => c.t <= t + 0.01) ?? scene.captions[0];
  const capStart = caption ? Math.round(caption.t * FPS) : 0;
  const capO = interpolate(frame - capStart, [0, 9], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const o = fadeInOut(frame, scene.frames);
  return (
    <AbsoluteFill style={{ opacity: o }}>
      <div style={{ position: 'absolute', left: WIN.x, top: WIN.y, width: WIN.width, height: WIN.height, overflow: 'hidden', borderRadius: 12 }}>
        <div style={{ position: 'absolute', left: 0, top: 0, width: WIN.width, height: WIN.height, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${cam.s})` }}>
          {scene.clips.map((c, i) => (
            <Sequence key={i} from={c.start} durationInFrames={c.frames} layout="none">
              <OffthreadVideo
                src={staticFile(`capture/edit/${scene.name}.mp4`)}
                muted
                trimBefore={Math.round(c.from * FPS)}
                playbackRate={c.rate}
                style={{ position: 'absolute', left: 0, top: 0, width: WIN.width, height: WIN.height }}
              />
            </Sequence>
          ))}
        </div>
        <Cursor x={(cur.x - cam.x) * K * cam.s + WIN.width / 2} y={(cur.y - cam.y) * K * cam.s + WIN.height / 2} press={cur.press} />
      </div>
      {caption && (
        <div style={{ position: 'absolute', left: 0, right: 0, top: WIN.y + WIN.height + 22, textAlign: 'center', fontFamily: FONT, fontSize: 30, fontWeight: 500, color: INK, opacity: capO }}>
          {caption.text}
        </div>
      )}
    </AbsoluteFill>
  );
}

/** The window's edge, under the scenes. */
function Frame({ children }: { children?: ReactNode }) {
  const style: CSSProperties = {
    position: 'absolute',
    left: WIN.x - 1,
    top: WIN.y - 1,
    width: WIN.width + 2,
    height: WIN.height + 2,
    borderRadius: 13,
    background: '#fff',
    border: '1px solid #D5DAE1',
    boxShadow: '0 18px 44px rgba(11, 29, 58, 0.10)',
  };
  return <div style={style}>{children}</div>;
}

const SCENE_FRAMES = SCENES.reduce((n, s) => n + s.frames, 0);
const TOTAL = INTRO + SCENE_FRAMES + OUTRO;

function WindowFrame() {
  const frame = useCurrentFrame();
  const o = fadeInOut(frame, SCENE_FRAMES, 10);
  return <AbsoluteFill style={{ opacity: o }}><Frame /></AbsoluteFill>;
}

/** `zoom: false` keeps the camera still: the README's GIF preview, whose frames then differ only where the app changes. */
export function Launch({ zoom = true }: { zoom?: boolean }) {
  useFont();
  let at = INTRO;
  return (
    <AbsoluteFill style={{ background: BG }}>
      <Sequence durationInFrames={INTRO}>
        <Card frames={INTRO} lines={['Test medical imaging AI on your own images, on your own computer.']} small="Research use only" />
      </Sequence>
      <Sequence from={INTRO} durationInFrames={SCENE_FRAMES}>
        <WindowFrame />
      </Sequence>
      {SCENES.map((s) => {
        const from = at;
        at += s.frames;
        return (
          <Sequence key={s.name} from={from} durationInFrames={s.frames}>
            <SceneView scene={s} zoom={zoom} />
          </Sequence>
        );
      })}
      <Sequence from={INTRO + SCENE_FRAMES} durationInFrames={OUTRO}>
        <Card frames={OUTRO} lines={['Your images never leave the device.', 'Free and open source, Apache-2.0.']} small="Research use only. Not for clinical use." />
      </Sequence>
    </AbsoluteFill>
  );
}

/** The README's GIF preview (render.mjs keeps three flows of it): the video at 1280 × 720 with the camera still. */
export function Preview() {
  return (
    <AbsoluteFill style={{ width: W, height: H, transform: `scale(${1280 / W})`, transformOrigin: '0 0' }}>
      <Launch zoom={false} />
    </AbsoluteFill>
  );
}

/** The README poster: the chest CT with its mask, the logo and a plain play mark. */
export function Poster() {
  useFont();
  const review = SCENES.find((s) => s.name === 'review')!;
  const last = review.clips[review.clips.length - 1]!;
  return (
    <AbsoluteFill style={{ background: BG }}>
      <Frame />
      <div style={{ position: 'absolute', left: WIN.x, top: WIN.y, width: WIN.width, height: WIN.height, overflow: 'hidden', borderRadius: 12 }}>
        <OffthreadVideo src={staticFile('capture/edit/review.mp4')} muted trimBefore={Math.round((last.to - 0.3) * FPS)} style={{ width: WIN.width, height: WIN.height }} />
      </div>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 132, height: 132, borderRadius: 66, background: 'rgba(11, 29, 58, 0.82)', display: 'grid', placeItems: 'center' }}>
          <svg width={52} height={52} viewBox="0 0 24 24">
            <path d="M8 5 L19 12 L8 19 Z" fill="#fff" />
          </svg>
        </div>
      </AbsoluteFill>
      <div style={{ position: 'absolute', left: 0, right: 0, top: WIN.y + WIN.height + 22, textAlign: 'center', fontFamily: FONT, fontSize: 30, fontWeight: 500, color: INK }}>
        TAMIAS in about a minute · Research use only
      </div>
    </AbsoluteFill>
  );
}

export function Root() {
  return (
    <>
      <Composition id="Launch" component={Launch} durationInFrames={TOTAL} fps={FPS} width={W} height={H} />
      <Composition id="Preview" component={Preview} durationInFrames={TOTAL} fps={FPS} width={1280} height={720} />
      <Composition id="Poster" component={Poster} durationInFrames={1} fps={FPS} width={W} height={H} />
    </>
  );
}
