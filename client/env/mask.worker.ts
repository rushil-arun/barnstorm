import { buildMap } from '../../shared/map.ts';
import { paintMask } from './paint.ts';

const out = paintMask(buildMap());
(self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(out, [out.buffer]);
