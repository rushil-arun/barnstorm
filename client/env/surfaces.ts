/** Surface detail that only one building needs, painted in the shader so that it costs no geometry and no textures.
 *  Spliced into boxes.ts after its shared weathering: wuv = wall coordinates in metres, nw = world normal, n1/n2 = noise. */
import { HOUSE, SILO } from '../../shared/map.ts';

const f = (n: number) => n.toFixed(3);
/** Partition between the papered parlour (west) and the hall. */
const PARLOUR = HOUSE.x + 0.6,
  IN_X = HOUSE.w / 2 - 0.13,
  IN_Z = HOUSE.l / 2 - 0.13;

/** Old lime plaster: cracks, water stains, fallen patches over lath or brick, and a papered parlour with a wainscot. */
const house = /* glsl */ `
if (abs(nw.y) < .5) {
  float up = step(3.0, vWp.y), y = vWp.y - up*3.07, skin = step(24.0, vInst.x);
  vec2 rel = abs(vWp.xz - vec2(${f(HOUSE.x)}, ${f(HOUSE.z)}));
  vec4 a = texture2D(uNoise, wuv*.17 + .37), b = texture2D(uNoise, wuv*.83), c = texture2D(uNoise, wuv*4.1);
  vec3 lime = diffuseColor.rgb * mix(vec3(1.02,1.0,.95), vec3(.93,1.0,.94), up);
  float parlour = step(vWp.x, ${f(PARLOUR)})*(1.0-up);
  float px = fwidth(wuv.x) + fwidth(wuv.y);
  // Water has come down from the ceiling and dried in rings.
  float st = texture2D(uNoise, vec2(wuv.x*.31, wuv.y*.10 + .2)).b*.75 + b.g*.25 + .10*smoothstep(1.2,2.9,y) - .06*smoothstep(1.6,0.0,y);
  float stain = smoothstep(.56,.74,st)*.55 + .55*smoothstep(.015,.0,abs(st-.575)) + .3*smoothstep(.010,.0,abs(st-.64));
  if (parlour > .5) {
    float strip = floor(wuv.x/.53), h = fract(sin(strip*12.99)*4375.5), sx = wuv.x/.53 - strip;
    vec2 q = vec2(wuv.x/.265, wuv.y/.36); q.y += .5*mod(floor(q.x), 2.0); vec2 g = fract(q) - .5; float an = atan(g.y*1.2, g.x), rr = length(g*vec2(.8,1.2));
    float flower = smoothstep(.02,-.02, rr - (.13+.05*cos(an*6.0))) - .7*smoothstep(.02,-.02, rr - .05), vine = smoothstep(.035,.012, abs(g.x - .16*sin(g.y*6.283)))*step(.17,rr), leaf = smoothstep(.02,-.01, length(vec2(abs(g.x)-.27, abs(g.y)-.26)*vec2(1.0,2.2)) - .085);
    float soft = smoothstep(.02,.004,px); // the pattern melts to its average before it can shimmer
    vec3 paper = mix(vec3(.40,.34,.21), vec3(.19,.22,.125), (max(vine*.75, leaf*.8))*.62*soft + .16*(1.0-soft)); paper = mix(paper, vec3(.34,.13,.085), max(flower,0.0)*.62*soft);
    paper *= (.80+.4*n1.g)*(.93+.14*b.r)*(1.0-.25*smoothstep(.02,.0,min(sx,1.0-sx)));
    float peel = step(.55,h)*smoothstep(-.01,.01, y - (2.62 - 1.35*h*a.g - .10*c.g)) + smoothstep(.615,.625, b.r*.55+a.b*.45); peel = min(peel,1.0);
    float edge = step(.55,h)*smoothstep(.05,.0,abs(y - (2.62 - 1.35*h*a.g - .10*c.g)));
    lime = mix(paper*(1.0-.35*edge*(1.0-peel)), lime*(1.0-.3*edge*peel), peel);
    if (y < .84) { float bw = fract(wuv.x/.115), gr = smoothstep(.07,.0,min(bw,1.0-bw)); vec3 pnt = vec3(.155,.185,.135)*(.75+.5*texture2D(uNoise, wuv*vec2(2.2,.16)).r); float chip = smoothstep(.61,.64, c.r*.35+b.a*.4+a.r*.25 + .10*smoothstep(.25,.0,y)); lime = mix(pnt, vec3(.20,.125,.07)*(.6+.8*c.g), chip)*(1.0-.6*gr); stain *= .4; }
  }
  if (up > .5) { // distemper: a dark band to elbow height in the big room, faded rose in the bedroom
    float bed = step(vWp.z, ${f(HOUSE.z - 0.6)})*step(vWp.x, ${f(PARLOUR)}), flake = smoothstep(.60,.63, b.a*.45+a.r*.35+c.r*.2);
    float band = step(y,1.18)*(1.0-bed); lime *= mix(vec3(1.0), vec3(1.0,.90,.86), bed*(1.0-flake));
    lime = mix(lime, vec3(.105,.150,.135)*(.7+.6*n1.g)*(.85+.3*b.g), band*(1.0-flake)*.92); lime = mix(lime, vec3(.20,.085,.05), smoothstep(.022,.016,abs(y-1.20))*(1.0-bed)*(1.0-flake));
  }
  vec3 wall = lime * mix(vec3(1.0), vec3(.60,.44,.27), stain);
  // Hairline cracks follow the noise's contours, thinned out by a second octave.
  float cr = smoothstep(max(.0035,px*.10), .0, abs(texture2D(uNoise, wuv*.29+.11).a + (c.r-.5)*.035 - .5))*smoothstep(.42,.58,a.r);
  wall *= 1.0 - .55*cr*step(.84, y + (1.0-parlour));
  // Fallen plaster: a bright broken edge, then lath nailed across the studs (or the bare brick behind a skin).
  float fall = a.g*.58 + b.b*.26 + c.b*.13 + .05*smoothstep(2.0,2.9,y) + .06*smoothstep(.5,.0,y), cut = parlour > .5 ? .685 : .655;
  if (parlour > .5 && y < .86) fall = 0.0;
  if (skin > .5 && fall > cut) discard;
  float rim = smoothstep(cut-.016, cut-.002, fall);
  wall = mix(wall, vec3(.40,.35,.27)*(.7+.5*c.g), rim*.6);
  if (fall > cut) {
    float s = fract(wuv.y/.046), id = floor(wuv.y/.046), wood = texture2D(uNoise, vec2(wuv.x*.9+id*.37, wuv.y*9.0)).r, gap = smoothstep(.74,.80,s)+smoothstep(.06,.0,s);
    wall = vec3(.235,.150,.085)*(.45+1.1*wood)*(.55+.6*sin(s*3.6))*(1.0-.88*min(gap,1.0)); wall *= .55+.45*smoothstep(cut,cut+.03,fall); gWet = .1;
  }
  // Corners hold soot and shadow that the light volume is too coarse to see.
  float dc = abs(nw.x) > .5 ? ${f(IN_Z)} - rel.y : min(${f(IN_X)} - rel.x, abs(vWp.x - ${f(PARLOUR)}) + up);
  wall *= mix(.66, 1.0, smoothstep(0.0,.55,max(dc,0.0)))*mix(.74,1.0,smoothstep(0.0,.35,y))*(up > .5 ? 1.0 : mix(.62,1.0,smoothstep(0.0,.45,2.93-y)));
  diffuseColor.rgb = wall;
}`;

/** Cast staves: joints, form marks, rust running down from every hoop, black algae from the rim and moss at the foot. */
const silo = /* glsl */ `
{ vec2 rd = vWp.xz - vec2(${f(SILO.x)}, ${f(SILO.z)});
if (dot(rd,rd) < 12.0 && dot(rd,rd) > 5.0 && abs(nw.y) < .5) {
  float an = atan(rd.x, rd.y), u = an*${f(SILO.r)}, y = vWp.y, out1 = step(0.0, dot(rd, nw.xz));
  vec4 a = texture2D(uNoise, vec2(u*.16, y*.09)), b = texture2D(uNoise, vec2(u*.9, y*.55)), run = texture2D(uNoise, vec2(u*1.7, y*.05+.3)), fine = texture2D(uNoise, vec2(u*5.3, y*.13+.6)), c = texture2D(uNoise, vec2(u,y)*3.7);
  vec3 col = diffuseColor.rgb*mix(vec3(.60,.57,.52), vec3(1.04,1.0,.93), smoothstep(.3,.72,a.r*.6+b.g*.4));
  float st = u/.354, si = floor(st), sx = abs(fract(st)-.5)*.354, row = (y + mod(si,2.0)*.40)/.80, sy = abs(fract(row)-.5)*.80;
  float id = fract(sin(si*7.13+floor(row)*3.7)*437.5); col *= .86+.28*id;
  float px = fwidth(y)+fwidth(u), jv = smoothstep(.012+px, .002, .177-sx), jh = smoothstep(.012+px,.002,.40-sy); col *= 1.0-.55*max(jv,jh*.8)*(.5+.5*b.r);
  float hoop = (y-.5)/(${f((SILO.h - 0.8) / 8)}), below = (1.0-fract(hoop))*${f((SILO.h - 0.8) / 8)};
  float rust = smoothstep(.47,.70, run.g*.45+fine.r*.55)*smoothstep(1.0,.0,below)*step(y,${f(SILO.h - 0.3)}) + .7*smoothstep(.09,.0,below);
  col = mix(col, vec3(.17,.080,.036)*(.6+.8*c.r), min(rust,1.0)*.78*out1);
  float soot = smoothstep(.36,.60, run.b*.45+fine.g*.55 + .20*smoothstep(5.0,${f(SILO.h)},y))*smoothstep(1.0,${f(SILO.h)},y); col *= 1.0-.68*soot*out1;
  col = mix(col, vec3(dot(col,vec3(.3,.55,.15)))*vec3(1.04,1.0,.93), .55); // concrete, not clay
  col = mix(col, vec3(.17,.080,.036)*(.6+.8*c.r), min(rust,1.0)*.35*out1);
  float moss = smoothstep(.0,.16, .62*smoothstep(2.1,.0,y) + (b.b-.5)*.75 + (c.g-.5)*.35 - .28)*out1; col = mix(col, mix(vec3(.030,.036,.013), vec3(.075,.080,.028), c.b), moss*.88);
  float chip = smoothstep(.72,.76, b.a*.5+c.a*.3+a.g*.2); col = mix(col, vec3(.13,.115,.095)*(.6+.8*c.r), chip*.7);
  diffuseColor.rgb = col; gWet = .05*moss;
} }`;

export const DETAIL = { house, silo };
