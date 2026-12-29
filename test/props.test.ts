/** Models of loose objects must fill the box that physics uses, or they float and overlap. */
import * as THREE from 'three';
import { expect, it } from 'vitest';
import { buildProp } from '../client/actors/propgen.ts';
import type { Assets } from '../client/api.ts';
import { PROPS } from '../shared/props.ts';

it('a hay bale touches the ground with its whole underside, not with a few straws', () => {
  const none = new THREE.Texture(),
    assets = { tex: () => ({ map: none, normalMap: none, arm: none }) } as unknown as Assets,
    bale = buildProp('hay', assets).children[0] as THREE.Mesh,
    p = bale.geometry.attributes.position;
  let under = 0;
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i) + PROPS.hay.h[1]) < 0.012) under++;
  expect(under / p.count).toBeGreaterThan(0.03);
});
