// Watches a live broadcast the way a viewer does: a receive-only WHEP session to the channel's playback URL.
// The video RTP packets are passed to a local UDP port, where ffmpeg (frames.ts) decodes them.
//
// This is what makes Live Proof hard to fool: it checks the picture viewers actually get, not anything the
// streamer's own computer reports about itself.

import { createSocket } from 'node:dgram';
import { RTCPeerConnection, useH264, useVP8, useNACK, usePLI } from 'werift';

export interface WhepSession {
  /** the negotiated video codec, as the answer SDP names it */
  codec: { payloadType: number; name: string; clockRate: number; fmtp?: string };
  close(): Promise<void>;
}

/** Pick the first video payload type the server answered with, and its rtpmap/fmtp lines. */
export function negotiatedCodec(answerSdp: string): WhepSession['codec'] {
  const lines = answerSdp.split(/\r?\n/);
  const m = lines.find((l) => l.startsWith('m=video'));
  if (!m) throw new Error('the broadcast offered no video');
  const pt = Number(m.split(' ')[3]);
  const map = lines.find((l) => l.startsWith(`a=rtpmap:${pt} `));
  if (!map) throw new Error(`no rtpmap for payload type ${pt}`);
  const [name, clock] = map.split(' ')[1].split('/');
  const fmtp = lines.find((l) => l.startsWith(`a=fmtp:${pt} `))?.slice(`a=fmtp:${pt} `.length);
  return { payloadType: pt, name: name.toUpperCase(), clockRate: Number(clock), fmtp };
}

/**
 * Opens a WHEP session to `whepUrl` and forwards its video RTP to 127.0.0.1:`udpPort`.
 * Asks for a fresh keyframe every 2 s until decoding has something to start from.
 */
export async function watch(whepUrl: string, udpPort: number, opts: { timeoutMs?: number } = {}): Promise<WhepSession> {
  const fb = [useNACK(), usePLI()];
  const pc = new RTCPeerConnection({
    codecs: { video: [useH264({ rtcpFeedback: fb }), useVP8({ rtcpFeedback: fb })], audio: [] },
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
  });
  const udp = createSocket('udp4');
  const transceiver = pc.addTransceiver('video', { direction: 'recvonly' });
  let pli: NodeJS.Timeout | undefined;
  let resourceUrl: string | undefined;

  transceiver.onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe((rtp) => udp.send(rtp.serialize(), udpPort, '127.0.0.1'));
    const askKeyframe = () => { if (track.ssrc) transceiver.receiver.sendRtcpPLI(track.ssrc).catch(() => {}); };
    askKeyframe();
    pli = setInterval(askKeyframe, 2000);
  });

  const close = async () => {
    if (pli) clearInterval(pli);
    if (resourceUrl) await fetch(resourceUrl, { method: 'DELETE' }).catch(() => {});
    await pc.close().catch(() => {});
    udp.close();
  };

  try {
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const t = setTimeout(resolve, 3000); // send what we have after 3 s
      pc.iceGatheringStateChange.subscribe((s) => { if (s === 'complete') { clearTimeout(t); resolve(); } });
    });
    const res = await fetch(whepUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/sdp' },
      body: pc.localDescription!.sdp,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    if (res.status !== 201 && res.status !== 200) throw new Error(`the broadcast refused to play (HTTP ${res.status})`);
    const loc = res.headers.get('location');
    if (loc) resourceUrl = new URL(loc, whepUrl).toString();
    const answer = await res.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    return { codec: negotiatedCodec(answer), close };
  } catch (e) {
    await close();
    throw e;
  }
}
