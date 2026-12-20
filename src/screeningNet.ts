// Which network a Screening Room viewer is on, so "3 viewers" means 3 different networks, not one person posting as
// three made-up viewer tokens. Only a coarse prefix (IPv4 /24, IPv6 /48) is used, and the store keeps it only as a
// per-screening salted hash; no IP address is ever written down.

import { BlockList, isIP } from 'node:net';

// Cloudflare's published edge ranges (https://www.cloudflare.com/ips/, 2026-12-20). The service sits behind Cloudflare,
// so the viewer's address is in CF-Connecting-IP, which is trusted ONLY when the connection really came from one of
// these ranges. Anyone reaching the origin directly can't choose their network by setting that header.
const CF_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const CF_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

const cloudflare = new BlockList();
for (const c of CF_V4) { const [a, p] = c.split('/'); cloudflare.addSubnet(a, Number(p), 'ipv4'); }
for (const c of CF_V6) { const [a, p] = c.split('/'); cloudflare.addSubnet(a, Number(p), 'ipv6'); }

const fam = (ip: string) => (isIP(ip) === 6 ? 'ipv6' : 'ipv4');
const one = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h)?.trim();
/** An IPv4-mapped IPv6 address (any case) as plain IPv4; anything else unchanged. */
const unmap = (ip: string) => { const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); return m && isIP(m[1]) === 4 ? m[1] : ip; };

/**
 * The viewer's IP. `edge` is the address that connected to the web proxy (nginx passes it as X-LP-Edge on the join
 * routes; the socket address when there's no proxy, as in tests). CF-Connecting-IP is used only when the edge is a
 * Cloudflare address.
 */
export function clientIp(headers: Record<string, string | string[] | undefined>, socketAddr: string | undefined): string | null {
  const raw = one(headers['x-lp-edge']) || socketAddr;
  const edge = raw ? unmap(raw) : undefined;
  if (!edge || !isIP(edge)) return null;
  const cf = one(headers['cf-connecting-ip']);
  if (cf && isIP(cf) && cloudflare.check(edge, fam(edge))) return unmap(cf);
  return edge;
}

/** The viewer's coarse network and its address family, as the store takes it. */
export function viewerNet(ip: string | null): { prefix: string; family: 'v4' | 'v6' } | null {
  return ip ? { prefix: network(ip), family: isIP(ip) === 4 ? 'v4' : 'v6' } : null;
}

/** The coarse network an IP belongs to: its IPv4 /24 or IPv6 /48. A household or office counts once. */
export function network(ip: string): string {
  if (isIP(ip) === 4) return ip.split('.').slice(0, 3).join('.') + '.0/24';
  const full = expand6(ip);
  return full.slice(0, 3).join(':') + '::/48';
}

function expand6(ip: string): string[] {
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((x) => x.replace(/^0+(?=.)/, ''));
}
