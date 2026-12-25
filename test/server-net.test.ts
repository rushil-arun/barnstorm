import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { publicCandidate } from '../server/rtc.ts';
import { resolveFile } from '../server/static.ts';

describe('static files', () => {
  const root = path.resolve('dist/client');
  it('serves only files inside the client folder', () => {
    expect(resolveFile(root, '/')).toBe(path.join(root, 'index.html'));
    expect(resolveFile(root, '/assets/a.js?v=1')).toBe(path.join(root, 'assets/a.js'));
    for (const url of ['/../server.js', '/%2e%2e/%2e%2e/package.json', '/a/../../x', '/..%2f..%2fx', '//etc/passwd'])
      expect(resolveFile(root, url)?.startsWith(root + path.sep) ?? true).toBe(true);
    for (const url of ['/%', '/a%00.html']) expect(resolveFile(root, url)).toBeNull();
  });
});
describe('public address for WebRTC', () => {
  it('rewrites private IPv4 host candidates only', () => {
    const host = 'candidate:1 1 UDP 2122317823 172.31.5.9 7777 typ host';
    expect(publicCandidate(host, '203.0.113.7')).toBe('candidate:19 1 UDP 2122317823 203.0.113.7 7777 typ host');
    expect(publicCandidate(host.replace('172.31.5.9', 'fe80::1'), '203.0.113.7')).toBeNull();
    expect(publicCandidate(host.replace('172.31.5.9', '127.0.0.1'), '203.0.113.7')).toBeNull();
    expect(publicCandidate(host.replace('typ host', 'typ srflx'), '203.0.113.7')).toBeNull();
  });
});
