import * as THREE from 'three';

export const U = {                                         // shared by every custom material
  uSun: { value: new THREE.Vector3(.4, .8, .3) }, uSunCol: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uGnd: { value: new THREE.Color() },
  uFog: { value: new THREE.Color() }, uFogSun: { value: new THREE.Color() }, uZen: { value: new THREE.Color() }, uFogD: { value: 2.2e-5 }, uFogH: { value: 1 / 2600 },
  uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uNight: { value: 0 }, uNoise: { value: null }, uLights: { value: null }
};
const COMMON = /* glsl */`
uniform vec3 uSun,uSunCol,uAmb,uGnd,uFog,uFogSun,uZen,uCam; uniform float uFogD,uFogH,uTime,uNight; uniform sampler2D uNoise;
vec3 skyCol(vec3 r){ float s=max(dot(r,uSun),0.); float h=max(r.y,0.); vec3 c=mix(mix(uFog,uFogSun,pow(s,6.)*.75),uZen,1.-exp(-h*3.4)); return c; }
vec3 fog(vec3 c,vec3 wp){ vec3 v=wp-uCam; float d=length(v); vec3 r=v/max(d,.001); float t=r.y*uFogH*d; float k=abs(t)<1e-3?1.-t*.5:(1.-exp(-t))/t; float f=uFogD*exp(-max(uCam.y,0.)*uFogH)*d*k; float s=max(dot(r,uSun),0.); return mix(mix(uFog,uFogSun,pow(s,6.)*.75),c,exp(-f)); }
`;
const OUT = `\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n`;  // three.js expands #include only at the start of a line

export function makeNoise(n = 256) {                       // tiling value noise, 3 octaves, rg = two channels
  const a = new Uint8Array(n * n * 4), lay = (seed, f) => { const g = []; let s = seed; for (let i = 0; i < f * f; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; g.push(s / 4294967296); } return (x, y) => { const u = x / n * f, v = y / n * f, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, q = a * a * (3 - 2 * a), r = b * b * (3 - 2 * b), G = (i, j) => g[(j % f) * f + (i % f)]; return (G(i, j) * (1 - q) + G(i + 1, j) * q) * (1 - r) + (G(i, j + 1) * (1 - q) + G(i + 1, j + 1) * q) * r; }; };
  const L = [[lay(3, 16), lay(5, 48), lay(9, 128)], [lay(13, 16), lay(17, 48), lay(23, 128)]];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const k = (y * n + x) * 4; for (let c = 0; c < 2; c++) a[k + c] = 255 * (L[c][0](x, y) * .5 + L[c][1](x, y) * .3 + L[c][2](x, y) * .2); a[k + 2] = 255 * L[0][2](x, y); a[k + 3] = 255; }
  const t = new THREE.DataTexture(a, n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
}

export function terrainMaterial(map, uv, holes) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, map: { value: map }, uUv: { value: uv } }, defines: holes ? { FAR: 1 } : {},
    vertexShader: /* glsl */`uniform vec4 uUv; varying vec2 vUv; varying vec3 vW,vN; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normal; vUv=position.xz*uUv.xy+uUv.zw; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: COMMON + /* glsl */`uniform sampler2D map,uLights; varying vec2 vUv; varying vec3 vW,vN;
    void main(){
      #ifdef FAR
      if(abs(vW.x)<40900.&&abs(vW.z)<81860.) discard;
      #endif
      vec3 a=texture2D(map,vUv).rgb; a*=mix(1.,.72,smoothstep(.25,.8,a.g)); vec3 V=uCam-vW; float d=length(V); V/=d; vec3 N=normalize(vN);
      float water=smoothstep(.44,.30,a.r/max(a.b,.004));
      vec4 n1=texture2D(uNoise,vW.xz*.0019), n2=texture2D(uNoise,vW.xz*.031), n3=texture2D(uNoise,vW.xz*.21);
      float f2=exp(-d/2600.), f3=exp(-d/420.);
      vec3 g=a*(1.+(n1.r-.5)*.22+(n2.g-.5)*.55*f2+(n3.b-.5)*.55*f3);
      float nl=max(dot(N,uSun),0.); vec3 c=g*(uAmb*(.75+.25*N.y)+uSunCol*mix(.62*max(uSun.y,0.)+.12,nl,.6));
      if(water>.01){
        vec2 p=vW.xz; float fa=exp(-d/9000.), fb=exp(-d/900.);
        vec2 w=(texture2D(uNoise,p*.0043+uTime*vec2(.0045,.003)).rg+texture2D(uNoise,p*.0061-uTime*vec2(.003,.0052)).gr-1.)*(.10+.30*fa)+(texture2D(uNoise,p*.045+uTime*.02).rg-.5)*.35*fb;
        vec3 wn=normalize(vec3(w.x*.45,1.,w.y*.45)); float fr=.02+.98*pow(1.-max(dot(wn,V),0.),5.); fr=min(fr,.62);
        vec3 R=reflect(-V,wn); R.y=abs(R.y); vec3 H=normalize(V+uSun); float sp=pow(max(dot(wn,H),0.),mix(90.,420.,fb));
        vec3 wc=a*(uAmb*.9+uSunCol*.42*max(uSun.y,0.))*(1.+(n1.g-.5)*.25); wc=mix(wc,skyCol(R),fr)+uSunCol*sp*mix(.5,1.6,fb)*step(0.,uSun.y);
        wc+=vec3(.5)*uSunCol*smoothstep(.80,.9,n2.r*.6+n1.g*.5)*.15*fa; c=mix(c,wc,water);
      }
      if(uNight>.01){ vec2 q=(vW.xz+vec2(40960.,81920.))/vec2(81920.,163840.); float L=0.;
        #ifndef FAR
        L=texture2D(uLights,q).r;
        #endif
        float sp=smoothstep(.60,.80,texture2D(uNoise,vW.xz*.0105).b)*smoothstep(1500.,5000.,d)+.10; c+=uNight*(1.-water)*L*vec3(1.,.66,.32)*(sp*1.05+.05*smoothstep(4000.,20000.,d)*4.); }
      gl_FragColor=vec4(fog(c,vW),1.); ${OUT} }`
  });
}

export function buildingMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uUnit: { value: .1 } },
    vertexShader: /* glsl */`attribute vec4 aPos,aNor,aCol; uniform float uUnit; varying vec3 vW,vN,vC; varying float vH,vS,vT; void main(){ vec3 p=aPos.xyz*uUnit; vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz; vH=aPos.w*uUnit; vN=aNor.xyz/127.; vS=aNor.w; vC=aCol.rgb/255.; vC=vC*vC*.80; vT=aCol.w/255.; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: COMMON + /* glsl */`varying vec3 vW,vN,vC; varying float vH,vS,vT;
    float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
    void main(){
      vec3 N=normalize(vN),V=uCam-vW; float d=length(V); V/=d; vec3 a=vC; float glass=0.,lit=0.; float st=floor(vS+.5);
      if(st<3.5){
        float u=dot(vW.xz,vec2(-N.z,N.x)); float fh=st>1.5?3.6:st>.5?3.05:3.; float cw=st>2.5?7.:st>1.5?1.7:st>.5?3.3:3.8;
        vec2 q=vec2(u/cw+vT*7.,vH/fh); vec2 f=fract(q),id=floor(q); vec2 w=fwidth(q); float aa=1.-smoothstep(.25,.9,max(w.x,w.y));
        float win;
        if(st>2.5) win=smoothstep(.62,.66,f.y)*smoothstep(.95,.9,f.y)*step(.1,f.x)*step(f.x,.9)*.7;
        else if(st>1.5) win=smoothstep(.10,.10+w.y+.02,f.y)*smoothstep(0.03,.03+w.x+.02,f.x);
        else { float b=step(.45,fract(vT*13.7+id.x*.381)); float lo=mix(.34,.12,b),x0=mix(.24,.10,b); win=smoothstep(lo,lo+.05+w.y,f.y)*smoothstep(.84,.79-w.y,f.y)*smoothstep(x0,x0+.04+w.x,f.x)*smoothstep(1.-x0,.96-x0-w.x,f.x); a*=1.-.22*b*step(f.y,.12)*aa; }
        float avg=st>2.5?.14:st>1.5?.84:.33; win=mix(avg,win,aa); glass=win*step(.6,vH); float r=h21(id+floor(vT*255.)*3.1); a=mix(a,a*.9,(1.-win)*step(.5,fract(q.y*.5))*.3);
        lit=win*step(mix(.80,.70,step(1.5,st)),r); { vec2 b=vec2(3.,2.); float r2=h21(floor(q/b)+floor(vT*255.)*1.7), a2=1.-smoothstep(.25,.9,max(w.x/b.x,w.y/b.y)); lit=mix(avg*mix(.16,step(.72,r2)*.50+.03,a2),lit,aa); }   // too far to resolve windows: light whole apartments instead vec3 gc=st>1.5?vec3(.10,.15,.19)+a*.12:vec3(.055,.07,.085); a=mix(a,gc*(.7+.6*r*aa+.3*(1.-aa)),glass);
      } else if(st<4.5){ a=mix(a,vec3(.62,.07,.05),step(.5,fract(vH/44.))*step(120.,vH)); }
      else { a*=.92+.16*h21(floor(vW.xz*.4)); }
      float nl=max(dot(N,uSun),0.), ao=mix(.50,1.,smoothstep(0.,13.,vH));
      vec3 c=a*((uAmb*(.62+.38*N.y)+uGnd*max(.35-N.y*.35,0.))*ao+uSunCol*nl*mix(.72,1.,smoothstep(0.,9.,vH)));
      if(glass>.01){ vec3 R=reflect(-V,N); float fr=.05+.6*pow(1.-max(dot(N,V),0.),4.); if(st>1.5) fr+=.20; vec3 sk=R.y>0.?skyCol(R):uGnd*.9; c+=glass*fr*sk+glass*uSunCol*pow(max(dot(R,uSun),0.),160.)*2.2; }
      c+=uNight*lit*mix(vec3(1.,.72,.40),vec3(.82,.90,1.),step(.82,fract(vT*5.+vH*.013)))*.75+uNight*a*vec3(1.,.7,.4)*.12*exp(-max(vH,0.)/9.);
      gl_FragColor=vec4(fog(c,vW),1.); ${OUT} }`
  });
}

export function treeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U }, vertexShader: /* glsl */`attribute vec4 aI; varying vec3 vW,vN; varying float vR,vY; void main(){ float r=fract(aI.x*.137+aI.z*.071); vec3 p=position*vec3(aI.w*(.62+.3*r),aI.w*(.9+.5*fract(r*7.)),aI.w*(.62+.3*r)); vec4 w=modelMatrix*vec4(p+aI.xyz,1.); vW=w.xyz; vN=normal; vR=r; vY=position.y; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: COMMON + /* glsl */`varying vec3 vW,vN; varying float vR,vY; void main(){ vec3 N=normalize(vN); vec3 a=mix(vec3(.045,.085,.028),vec3(.10,.13,.045),vR)*(.8+.6*texture2D(uNoise,vW.xz*.09+vW.y*.11).b); if(vY<.16) a=vec3(.10,.07,.045); vec3 c=a*(uAmb*(.5+.5*N.y)*mix(.5,1.,vY)+uSunCol*(max(dot(N,uSun),0.)*.8+.12)); gl_FragColor=vec4(fog(c,vW),1.); ${OUT} }`
  });
}

export function lightMaterial() {                          // street lights, runway lights: aCol rgb, aSize metres
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uPx: { value: 800 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`attribute vec3 aCol; attribute float aSize; uniform float uPx; uniform vec3 uCam; varying vec3 vC,vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; float d=distance(w.xyz,uCam); float s=uPx*aSize/d; vC=aCol*clamp(s/1.5,.16,1.); gl_PointSize=clamp(s,1.5,26.); gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: COMMON + /* glsl */`varying vec3 vC,vW; void main(){ float r=length(gl_PointCoord-.5)*2.; float a=exp(-r*r*4.)*step(r,1.); float d=length(vW-uCam); gl_FragColor=vec4(vC*a*exp(-d*uFogD*1.2)*1.4,1.); ${OUT} }`
  });
}

export function skyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U }, side: THREE.BackSide, depthWrite: false, depthTest: false,
    vertexShader: `varying vec3 vD; void main(){ vD=position; vec4 p=projectionMatrix*mat4(mat3(viewMatrix))*vec4(position,1.); gl_Position=p.xyww; }`,
    fragmentShader: COMMON + /* glsl */`varying vec3 vD; float h31(vec3 p){ p=fract(p*.3183+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
    void main(){ vec3 r=normalize(vD); float hz=exp(-max(uCam.y,0.)*uFogH*.35); vec3 c=skyCol(vec3(r.x,max(r.y,0.)/mix(.45,1.,hz),r.z)); float s=max(dot(r,uSun),0.);
      c+=uSunCol*(smoothstep(.99985,.99994,s)*9.+pow(s,900.)*.8+pow(s,60.)*.10)*step(uNight,.5);
      if(r.y>0.02){ vec2 p=r.xz/(r.y+.18)*.22; float n=texture2D(uNoise,p+uTime*.0004).r*.6+texture2D(uNoise,p*2.7).g*.4; c=mix(c,mix(uFog,uSunCol*.35+uAmb*.8,.5),smoothstep(.55,.85,n)*.35*smoothstep(.02,.25,r.y)*(1.-uNight*.8)); }
      if(uNight>.3){ vec3 q=floor(r*220.); float t=h31(q); vec3 g=fract(r*220.)-.5; c+=step(.9972,t)*exp(-dot(g,g)*22.)*smoothstep(.02,.3,r.y)*uNight*vec3(.9,.95,1.)*fract(t*911.); float m=dot(r,normalize(vec3(-.45,.52,-.62))); c+=smoothstep(.99990,.99994,m)*vec3(.95,.93,.85)*1.4+pow(max(m,0.),800.)*.10; }
      gl_FragColor=vec4(c,1.); ${OUT} }`
  });
}

export function cloudMaterial(tex) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, map: { value: tex } }, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`attribute vec3 iP; attribute vec4 iS; varying vec2 vUv; varying vec3 vW; varying float vL,vA; uniform vec3 uCam; void main(){ vec3 c=(modelMatrix*vec4(iP,1.)).xyz; vec3 f=normalize(uCam-c), r=normalize(cross(vec3(0.,1.,0.),f)), u=cross(f,r); float s=sin(iS.y),k=cos(iS.y); vec2 q=position.xy; vec2 z=vec2(q.x*k-q.y*s,q.x*s+q.y*k); vW=c+(r*z.x+u*z.y*.72)*iS.x; float d=distance(c,uCam); vA=iS.w*smoothstep(iS.x*.25,iS.x*1.1,d)*smoothstep(52000.,36000.,d); vL=iS.z+q.y*.35; vUv=uv; gl_Position=projectionMatrix*viewMatrix*vec4(vW,1.); }`,
    fragmentShader: COMMON + /* glsl */`uniform sampler2D map; varying vec2 vUv; varying vec3 vW; varying float vL,vA; void main(){ float a=texture2D(map,vUv).a*vA; if(a<.01) discard; vec3 r=normalize(vW-uCam); float s=pow(max(dot(r,uSun),0.),10.); vec3 c=uAmb*1.05+uSunCol*(.22+.42*clamp(vL,0.,1.)+s*.5*(1.-a)); c=mix(c,vec3(.02,.022,.03),uNight*.75); gl_FragColor=vec4(fog(c,vW),a); ${OUT} }`
  });
}
