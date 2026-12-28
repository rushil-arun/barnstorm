import { describe, expect, it } from 'vitest';
import { rng } from '../shared/math.ts';
import { parseClientMsg } from '../shared/parse.ts';
describe('parseClientMsg', () => {
  it('accepts valid messages and normalises them', () => {
    expect(parseClientMsg('{"t":"join","name":" a\\u0000  b ","mode":2,"how":"code","code":"abcd"}')).toEqual({
      t: 'join',
      name: 'a b',
      mode: 2,
      how: 'code',
      code: 'ABCD',
    });
    expect(parseClientMsg('{"t":"team","team":1,"extra":5}')).toEqual({ t: 'team', team: 1 });
  });
  it('rejects malformed ones', () => {
    for (const bad of [
      '',
      '[]',
      'null',
      '{"t":"join","name":"x","mode":4,"how":"quick"}',
      '{"t":"join","name":"x","mode":1,"how":"code"}',
      '{"t":"team","team":2}',
      '{"t":"ping","c":"1","rtt":1}',
      '{"t":"__proto__"}',
    ])
      expect(parseClientMsg(bad), bad).toBeNull();
  });
  it('never throws on 20,000 mutated messages', () => {
    const R = rng(3),
      seeds = [
        '{"t":"join","name":"abc","mode":1,"how":"create"}',
        '{"t":"rtc","kind":"answer","data":"v=0"}',
        '{"t":"ping","c":1,"rtt":2}',
      ];
    // One assertion for all of them: 20,000 cost seconds and hit the time limit on a busy CI machine.
    const threw: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const s = [...seeds[(R() * seeds.length) | 0]];
      for (let k = 0; k < 1 + R() * 4; k++) s[(R() * s.length) | 0] = String.fromCharCode(32 + R() * 95);
      try {
        parseClientMsg(s.join(''));
      } catch {
        threw.push(s.join(''));
      }
    }
    expect(threw).toEqual([]);
  });
});
