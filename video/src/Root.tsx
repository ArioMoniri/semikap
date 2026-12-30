import { useEffect, useState, type ReactNode } from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  OffthreadVideo,
  Sequence,
  continueRender,
  delayRender,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import edit from './edit.json';
import { BAR, FPS, H, SCENES, W, WIN, cameraAt, cameraKeys, cursorAt, ease, onCanvas, type Cam, type Scene } from './timeline';

const INK = '#0B1D3A';
const MUTED = '#526075';
const BLUE = '#2F6FD6';
const FONT = "'Inter Variable', 'Inter', system-ui, sans-serif";

const INTRO = Math.round(edit.introSeconds * FPS);
const OUTRO = Math.round(edit.outroSeconds * FPS);
/** Frames two scenes overlap while one fades into the next. */
const XFADE = 10;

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

const clamp01 = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

/** The desk under the window: a soft light gradient with two blurred washes of colour. Still, so it never competes. */
function Backdrop() {
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(140deg, #DCE5F3 0%, #E9ECF4 48%, #F3ECE4 100%)', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: -260, top: -320, width: 1100, height: 900, borderRadius: '50%', background: 'rgba(47, 111, 214, 0.20)', filter: 'blur(140px)' }} />
      <div style={{ position: 'absolute', right: -300, bottom: -380, width: 1150, height: 900, borderRadius: '50%', background: 'rgba(231, 160, 120, 0.20)', filter: 'blur(150px)' }} />
    </AbsoluteFill>
  );
}

/** A desktop window: rounded, a quiet title bar, a soft two-layer shadow. */
function Window({ children }: { children?: ReactNode }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: WIN.x,
        top: WIN.y,
        width: WIN.width,
        height: WIN.height + BAR,
        borderRadius: 14,
        overflow: 'hidden',
        background: '#fff',
        boxShadow: '0 0 0 1px rgba(11, 29, 58, 0.10), 0 10px 24px rgba(11, 29, 58, 0.10), 0 36px 90px rgba(11, 29, 58, 0.20)',
      }}
    >
      <div style={{ height: BAR, background: '#F4F5F8', borderBottom: '1px solid #E2E5EB', display: 'flex', alignItems: 'center', position: 'relative' }}>
        <div style={{ display: 'flex', gap: 8, marginLeft: 14 }}>
          {['#FF5F57', '#FEBC2E', '#28C840'].map((c) => (
            <div key={c} style={{ width: 12, height: 12, borderRadius: 6, background: c, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,0.12)' }} />
          ))}
        </div>
        <div style={{ position: 'absolute', left: 0, right: 0, textAlign: 'center', fontFamily: FONT, fontSize: 14, fontWeight: 500, color: '#5B6678' }}>TAMIAS</div>
      </div>
      <div style={{ position: 'relative', width: WIN.width, height: WIN.height, overflow: 'hidden' }}>{children}</div>
    </div>
  );
}

/** A pointer drawn a little larger than the system one, with a soft shadow. */
function Cursor({ x, y, press, size }: { x: number; y: number; press: number; size: number }) {
  const s = 1 - 0.14 * press;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={{
        position: 'absolute',
        left: x - size * 0.235,
        top: y - size * 0.13,
        transform: `scale(${s})`,
        transformOrigin: `${size * 0.235}px ${size * 0.13}px`,
        filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.28))',
        overflow: 'visible',
      }}
    >
      <path d="M5.6 3.1 L5.6 19.4 L9.7 15.6 L12.5 21.5 L15.2 20.3 L12.5 14.5 L18.3 14.5 Z" fill="#111827" stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

/** A ring that grows and fades where a click lands. */
function Ripple({ x, y, age }: { x: number; y: number; age: number }) {
  const u = Math.min(1, age / 0.5);
  const r = 10 + 34 * ease(u);
  return (
    <div
      style={{
        position: 'absolute',
        left: x - r,
        top: y - r,
        width: r * 2,
        height: r * 2,
        borderRadius: '50%',
        border: `3px solid rgba(47, 111, 214, ${0.75 * (1 - u)})`,
        background: `rgba(47, 111, 214, ${0.16 * (1 - u)})`,
      }}
    />
  );
}

/** A caption in the lower third, under the window: a few plain words on a dark pill. */
function Caption({ text, age, left }: { text: string; age: number; left: number }) {
  const o = Math.min(interpolate(age, [0, 0.3], [0, 1], clamp01), interpolate(left, [0, 0.25], [0, 1], clamp01));
  const rise = interpolate(age, [0, 0.35], [10, 0], clamp01);
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, top: WIN.y + BAR + WIN.height + 30, display: 'flex', justifyContent: 'center', opacity: o, transform: `translateY(${rise}px)` }}>
      <div
        style={{
          fontFamily: FONT,
          fontSize: 31,
          fontWeight: 500,
          letterSpacing: -0.2,
          color: '#fff',
          background: 'rgba(11, 29, 58, 0.88)',
          padding: '13px 30px 14px',
          borderRadius: 999,
          boxShadow: '0 8px 24px rgba(11, 29, 58, 0.18)',
        }}
      >
        {text}
      </div>
    </div>
  );
}

const view = (cam: Cam) => `translate(${W / 2 - cam.x * cam.s}px, ${H / 2 - cam.y * cam.s}px) scale(${cam.s})`;

/** One flow: its kept clips in the window, the camera on the work, the cursor, the ripples, the caption. */
function SceneView({ scene, frames, zoom, enter, exit }: { scene: Scene; frames: number; zoom: boolean; enter: 'fade' | 'rise' | 'none'; exit: 'fade' | 'none' }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / FPS;
  const keys = zoom ? cameraKeys(scene) : [{ t: 0, s: 1, x: W / 2, y: H / 2 }];
  const cam = cameraAt(keys, t);
  const before = cameraAt(keys, Math.max(0, t - 1 / FPS));
  // A little blur while the camera moves fast, none when it holds.
  const speed = Math.hypot((cam.x - before.x) * cam.s, (cam.y - before.y) * cam.s) + Math.abs(cam.s - before.s) * 900;
  const blur = interpolate(speed, [18, 60], [0, 0.6], clamp01);

  const cur = cursorAt(scene, t);
  const p = onCanvas(cur.x, cur.y);
  const screen = (q: { x: number; y: number }) => ({ x: W / 2 + (q.x - cam.x) * cam.s, y: H / 2 + (q.y - cam.y) * cam.s });
  const cp = screen(p);

  // While two scenes overlap, neither shows a caption: the first one's goes out before, the next one's comes in after.
  const capFrom = enter === 'fade' ? XFADE / FPS : 0;
  const caption = [...scene.captions].reverse().find((c) => Math.max(c.t, capFrom) <= t + 0.01);
  const capStart = caption ? Math.max(caption.t, capFrom) : 0;
  const nextCaption = caption ? scene.captions.find((c) => c.t > caption.t) : undefined;
  const capEnd = nextCaption ? Math.max(nextCaption.t, capFrom) : (frames - (exit === 'fade' ? 4 : XFADE)) / FPS;

  const fadeIn = enter === 'fade' ? interpolate(frame, [0, XFADE], [0, 1], clamp01) : 1;
  const fadeOut = exit === 'fade' ? interpolate(frame, [frames - XFADE, frames], [1, 0], clamp01) : 1;
  const rise = enter === 'rise' ? spring({ frame, fps, config: { damping: 200, mass: 0.9 } }) : 1;
  const stage = enter === 'rise' ? `translateY(${(1 - rise) * 70}px) scale(${0.94 + 0.06 * rise})` : '';

  return (
    <AbsoluteFill style={{ opacity: Math.min(fadeIn, fadeOut, enter === 'rise' ? rise * 1.4 : 1) }}>
      <AbsoluteFill style={{ transform: stage, transformOrigin: '50% 60%' }}>
        <AbsoluteFill style={{ transformOrigin: '0 0', transform: view(cam), filter: blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : undefined }}>
          <Window>
            {scene.clips.map((c, i) => (
              <Sequence key={i} from={c.start} durationInFrames={c.frames} layout="none">
                <OffthreadVideo
                  src={staticFile(`capture/${scene.name}.mp4`)}
                  muted
                  trimBefore={Math.round(c.from * FPS)}
                  playbackRate={c.rate}
                  style={{ position: 'absolute', left: 0, top: 0, width: WIN.width, height: WIN.height }}
                />
              </Sequence>
            ))}
          </Window>
        </AbsoluteFill>
        {scene.clicks.map((c, i) => {
          const age = t - c.t;
          if (age < 0 || age > 0.5) return null;
          const q = screen(onCanvas(c.x, c.y));
          return <Ripple key={i} x={q.x} y={q.y} age={age} />;
        })}
        <Cursor x={cp.x} y={cp.y} press={cur.press} size={34 * Math.pow(cam.s, 0.35)} />
      </AbsoluteFill>
      {caption && <Caption text={caption.text} age={t - capStart} left={capEnd - t} />}
    </AbsoluteFill>
  );
}

function Logo({ width }: { width: number }) {
  return <Img src={staticFile('logo/tamias-lockup-horizontal.svg')} style={{ width }} />;
}

function TitleCard({ frames }: { frames: number }) {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 12, frames - 12, frames], [0, 1, 1, 0], clamp01);
  const y = interpolate(frame, [0, 20], [12, 0], { ...clamp01, easing: ease });
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: o, fontFamily: FONT }}>
      <div style={{ transform: `translateY(${y}px)`, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 30 }}>
        <Logo width={500} />
        <div style={{ fontSize: 38, color: INK, fontWeight: 450, letterSpacing: -0.3 }}>Test medical imaging AI on your own computer.</div>
      </div>
    </AbsoluteFill>
  );
}

function EndCard({ frames }: { frames: number }) {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 14, frames - 8, frames], [0, 1, 1, 1], clamp01);
  const y = interpolate(frame, [0, 22], [14, 0], { ...clamp01, easing: ease });
  const hint = interpolate(frame, [14, 30], [0, 1], clamp01);
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: o, fontFamily: FONT }}>
      <div style={{ transform: `translateY(${y}px)`, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 34 }}>
        <Logo width={520} />
        <div style={{ fontSize: 46, color: INK, fontWeight: 600, letterSpacing: -0.6 }}>Free, local, open source</div>
        <div style={{ opacity: hint, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <div style={{ fontSize: 27, color: '#fff', background: BLUE, fontWeight: 550, padding: '14px 32px', borderRadius: 12, boxShadow: '0 8px 22px rgba(47, 111, 214, 0.28)' }}>
            Download for macOS, Windows and Linux
          </div>
          <div style={{ fontSize: 25, color: MUTED }}>github.com/ArioMoniri/semikap</div>
        </div>
      </div>
      <div style={{ position: 'absolute', bottom: 56, fontSize: 22, color: MUTED }}>Research use only. Not for clinical use.</div>
    </AbsoluteFill>
  );
}

/** Where each scene starts on the output timeline: scenes overlap by XFADE frames. */
function layout() {
  const starts: number[] = [];
  let at = INTRO;
  for (const s of SCENES) {
    starts.push(at);
    at += s.frames - XFADE;
  }
  const end = at + XFADE;
  return { starts, end, total: end + OUTRO };
}

const LAYOUT = layout();

export function Launch() {
  useFont();
  return (
    <AbsoluteFill>
      <Backdrop />
      <Sequence durationInFrames={INTRO + 6}>
        <TitleCard frames={INTRO + 6} />
      </Sequence>
      {SCENES.map((s, i) => (
        <Sequence key={s.name} from={LAYOUT.starts[i]} durationInFrames={s.frames}>
          <SceneView scene={s} frames={s.frames} zoom enter={i === 0 ? 'rise' : 'fade'} exit={i === SCENES.length - 1 ? 'fade' : 'none'} />
        </Sequence>
      ))}
      <Sequence from={LAYOUT.end - 4} durationInFrames={OUTRO + 4}>
        <EndCard frames={OUTRO + 4} />
      </Sequence>
    </AbsoluteFill>
  );
}

/** The README poster: the chest CT with its mask in the window, and a plain play mark. */
export function Poster() {
  useFont();
  const review = SCENES.find((s) => s.name === 'review')!;
  const last = review.clips[review.clips.length - 1]!;
  return (
    <AbsoluteFill>
      <Backdrop />
      <Window>
        <OffthreadVideo src={staticFile('capture/review.mp4')} muted trimBefore={Math.round((last.to - 0.3) * FPS)} style={{ width: WIN.width, height: WIN.height }} />
      </Window>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 136, height: 136, borderRadius: 68, background: 'rgba(11, 29, 58, 0.80)', display: 'grid', placeItems: 'center', boxShadow: '0 10px 30px rgba(0,0,0,0.25)' }}>
          <svg width={54} height={54} viewBox="0 0 24 24">
            <path d="M8.5 5.5 L19 12 L8.5 18.5 Z" fill="#fff" />
          </svg>
        </div>
      </AbsoluteFill>
      <Caption text={edit.posterCaption} age={1} left={1} />
    </AbsoluteFill>
  );
}

export function Root() {
  return (
    <>
      <Composition id="Launch" component={Launch} durationInFrames={LAYOUT.total} fps={FPS} width={W} height={H} />
      <Composition id="Poster" component={Poster} durationInFrames={1} fps={FPS} width={W} height={H} />
    </>
  );
}
