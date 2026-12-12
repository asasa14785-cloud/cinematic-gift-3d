import * as THREE from "three";

/** direction TOWARDS the sun: low over the horizon, east-south-east (visible from the entrance window) */
export const SUN_DIR = new THREE.Vector3(0.92, 0.13, 0.36).normalize();

const vert = /* glsl */ `
varying vec3 vDir;
void main(){
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // always at the far plane
}`;

const frag = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform vec3 uSun;
uniform float uTime;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for(int i=0;i<5;i++){ v += a*noise(p); p = p*2.03 + 7.1; a *= 0.5; }
  return v;
}

void main(){
  vec3 d = normalize(vDir);
  float h = d.y;
  float sd = max(dot(d, uSun), 0.0);

  // sunset gradient (soft, low-contrast: easy on the eyes)
  vec3 zenith  = vec3(0.07, 0.10, 0.27);
  vec3 upper   = vec3(0.20, 0.23, 0.48);
  vec3 mid     = vec3(0.62, 0.36, 0.52);
  vec3 low     = vec3(0.98, 0.50, 0.26);
  vec3 horizon = vec3(1.00, 0.72, 0.38);
  vec3 col;
  float t = clamp(h, 0.0, 1.0);
  col = mix(horizon, low, smoothstep(0.0, 0.07, t));
  col = mix(col, mid, smoothstep(0.05, 0.25, t));
  col = mix(col, upper, smoothstep(0.2, 0.55, t));
  col = mix(col, zenith, smoothstep(0.5, 1.0, t));
  // below horizon: warm haze fading to dark ground colour
  col = mix(col, vec3(0.45, 0.30, 0.24), smoothstep(0.0, -0.25, h));

  // glow around the sun
  col += vec3(1.0, 0.55, 0.22) * pow(sd, 6.0) * 0.55;
  col += vec3(1.0, 0.80, 0.50) * pow(sd, 60.0) * 0.9;
  col += vec3(1.0, 0.95, 0.80) * smoothstep(0.9994, 0.9998, sd) * 1.4;

  // clouds, lit from below by the sun
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.22) * 1.15 + vec2(uTime * 0.004, 0.0);
    float c = fbm(uv * 1.3);
    float cover = smoothstep(0.50, 0.78, c) * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.55, 0.9, h));
    float lit = pow(sd, 1.5) * 0.7 + 0.3;
    vec3 cc = mix(vec3(0.34, 0.22, 0.40), vec3(1.0, 0.58, 0.34), lit);
    cc = mix(cc, vec3(1.0, 0.82, 0.60), pow(sd, 8.0) * 0.6);
    col = mix(col, cc, cover * 0.85);
  }
  // faint stars high up
  if (h > 0.45) {
    float s = step(0.9965, hash(floor(d.xz / (h + 0.3) * 260.0)));
    col += vec3(s) * smoothstep(0.45, 0.9, h) * 0.5;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export function createSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: { uSun: { value: SUN_DIR.clone() }, uTime: { value: 0 } },
    vertexShader: vert,
    fragmentShader: frag,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, mat };
}
