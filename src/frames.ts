// Decodes video into raw RGB frames for SmartSpectra, with ffmpeg.
// Two inputs: the RTP that whep.ts forwards from a live broadcast, or a video file (for tests and the demo).

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WhepSession } from './whep.ts';

/** SmartSpectra needs a steady, real-time frame rate (it stops a session whose rate stays too low): 30 fps. */
export const FRAME = { width: 640, height: 360, fps: 30 } as const;

export interface FrameStream {
  /** called with each RGB frame (width*height*3 bytes) and its time in microseconds from the first frame */
  onFrame(cb: (rgb: Buffer, tsUs: number) => void): void;
  onEnd(cb: (err?: Error) => void): void;
  stop(): void;
}

/** The SDP ffmpeg needs to read RTP from a local UDP port. */
export function rtpSdp(codec: WhepSession['codec'], port: number): string {
  return [
    'v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=live-proof', 'c=IN IP4 127.0.0.1', 't=0 0',
    `m=video ${port} RTP/AVP ${codec.payloadType}`,
    `a=rtpmap:${codec.payloadType} ${codec.name}/${codec.clockRate}`,
    ...(codec.fmtp ? [`a=fmtp:${codec.payloadType} ${codec.fmtp}`] : []),
    '',
  ].join('\n');
}

const OUT = ['-vf', `fps=${FRAME.fps},scale=${FRAME.width}:${FRAME.height}:force_original_aspect_ratio=decrease,pad=${FRAME.width}:${FRAME.height}:(ow-iw)/2:(oh-ih)/2`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];

function stream(args: string[], cleanup = () => {}): FrameStream {
  const size = FRAME.width * FRAME.height * 3;
  const frameUs = Math.round(1_000_000 / FRAME.fps);
  const ff: ChildProcess = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, ...OUT], { stdio: ['ignore', 'pipe', 'pipe'] });
  let frameCb: (rgb: Buffer, tsUs: number) => void = () => {};
  let endCb: (err?: Error) => void = () => {};
  let pending: Buffer = Buffer.alloc(0);
  let n = 0;
  let stderr = '';
  let stopping = false;
  ff.stdout!.on('data', (chunk: Buffer) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= size) {
      frameCb(pending.subarray(0, size), n++ * frameUs);
      pending = pending.subarray(size);
    }
  });
  ff.stderr!.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  ff.on('close', (code, signal) => {
    cleanup();
    endCb(code === 0 || stopping ? undefined : new Error(`video decoding stopped (ffmpeg ${code ?? signal}): ${stderr.trim().split('\n').pop() ?? ''}`));
  });
  return { onFrame: (cb) => { frameCb = cb; }, onEnd: (cb) => { endCb = cb; }, stop: () => { stopping = true; ff.kill('SIGTERM'); } };
}

/** Frames from the RTP a WHEP session forwards to `port`. */
export function fromRtp(codec: WhepSession['codec'], port: number): FrameStream {
  const dir = mkdtempSync(join(tmpdir(), 'live-proof-'));
  const sdp = join(dir, 'in.sdp');
  writeFileSync(sdp, rtpSdp(codec, port));
  // ffmpeg's SDP input listens on 0.0.0.0:<port> and takes RTP from any sender (its filter_src flag also drops our own
  // 127.0.0.1 packets, so it can't be used). Run this only behind a firewall that denies inbound UDP from outside;
  // the production host's firewall allows only TCP 22/80/443.
  return stream(['-protocol_whitelist', 'file,udp,rtp', '-fflags', '+genpts', '-i', sdp], () => rmSync(dir, { recursive: true, force: true }));
}

/** Frames from a video file, read in real time (-re) so timing matches a live broadcast. */
export function fromFile(path: string, realtime = true): FrameStream {
  return stream([...(realtime ? ['-re'] : []), '-i', path]);
}
