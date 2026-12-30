import { expect, it } from 'vitest';
import { sameBuild } from '../client/fresh.ts';

it('tells a page from another build by the name of its script', () => {
  const page = '<script type="module" crossorigin src="/assets/index-Ab12Cd34.js"></script>';
  expect(sameBuild('https://game.test/assets/index-Ab12Cd34.js', page)).toBe(true);
  expect(sameBuild('https://game.test/assets/index-Zz99Yy88.js', page)).toBe(false);
});
