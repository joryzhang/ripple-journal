import { useEffect, useRef } from 'react'

const vertex = `attribute vec2 aPosition; varying vec2 vUv; void main(){vUv=aPosition*.5+.5;gl_Position=vec4(aPosition,0.,1.);}`
const fragment = `
precision highp float;
varying vec2 vUv;
uniform vec2 uResolution;
uniform float uTime;
uniform vec3 uRipples[16];
uniform sampler2D uWater;
uniform float uImageAspect;
uniform float uScroll;
uniform float uHeight;
uniform vec2 uShore;
uniform float uMode;
uniform float uDark;
uniform vec2 uReading;
uniform vec3 uPointer;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
vec2 cellSeed(vec2 p){
 return fract(sin(vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3))))*43758.5453);
}
// The gap between moving cells forms an irregular, branching network of reflected light.
float causticEdge(vec2 p,float t){
 vec2 cell=floor(p),local=fract(p);
 float nearest=10.,second=10.;
 for(int y=-1;y<=1;y++){
  for(int x=-1;x<=1;x++){
   vec2 offset=vec2(float(x),float(y));
   vec2 seed=cellSeed(cell+offset);
   vec2 center=.5+.34*sin(seed*6.28318+t*vec2(.67,.53));
   vec2 d=offset+center-local;
   float distance=dot(d,d);
   second=max(nearest,min(second,distance));
   nearest=min(nearest,distance);
  }
 }
 return sqrt(second)-sqrt(nearest);
}
void main(){
 float aspect=uResolution.x/uResolution.y;
 vec2 p=vec2(vUv.x*aspect,1.-vUv.y+uScroll/uHeight);
 vec2 drift=vec2(sin(p.y*3.8+uTime*.12),cos(p.x*2.6+uTime*.1))*.006;
 float rip=0.; vec2 grad=vec2(0.);
 for(int i=0;i<16;i++){
  float age=uTime-uRipples[i].z;
  if(uRipples[i].z>0.&&age<5.){
   vec2 d=p-uRipples[i].xy;float l=length(d);float band=l-age*.28;
   float width=.045+age*.025;
   float envelope=exp(-band*band/(width*width))*exp(-age*.65);
   float wave=sin(band*95.);rip+=wave*envelope;
   grad+=normalize(d+vec2(.0001))*cos(band*95.)*envelope;
  }
 }
 vec2 uv=vUv;
 if(aspect>uImageAspect){uv.y=(uv.y-.5)*uImageAspect/aspect+.5;}
 else{uv.x=(uv.x-.5)*aspect/uImageAspect+.5;}
 uv+=drift+grad*.018;
 vec3 photo=texture2D(uWater,clamp(uv,.001,.999)).rgb;
 float light=mix(dot(photo,vec3(.25,.55,.2)),.52,.85);
 float documentY=uScroll+(1.-vUv.y)*uHeight;
 float shore=uMode>.5?1.:smoothstep(uShore.x,uShore.y,documentY);
 if(uMode>1.5&&uMode<2.5)shore=smoothstep(.15,1.4,vUv.x)*.28;
 float writingClear=0.;
 if(uMode>2.5){
  float distanceToText=max(uReading.x-vUv.x,vUv.x-uReading.y);
  writingClear=1.-smoothstep(-.025,.22,distanceToText);
  float lakeDepth=.28+.72*(1.-smoothstep(80.,1250.,documentY));
  shore=1.-.48*(1.-writingClear)*lakeDepth;
 }
 vec3 deep=mix(vec3(.08,.22,.18),vec3(.56,.65,.51),light*.95);
 vec3 shallow=mix(vec3(.875,.935,.924),vec3(.968,.985,.969),light);
 shallow=mix(shallow,vec3(.915,.955,.970),.15*sin(documentY*.0009)+.18);
 shallow=mix(shallow,vec3(.083,.134,.130)+light*.035,uDark);
 vec3 col=mix(deep,shallow,shore);
 // Ambient caustics flow without pointer input. Dark troughs give pale water headroom.
 vec2 glowUv=vec2(vUv.x,1.-vUv.y+uScroll/uHeight*.12);
 float flowTime=uTime*.76;
 vec2 field=glowUv*vec2(mix(2.15,3.55,clamp(aspect-1.,0.,1.)),2.15);
 field+=.50*vec2(sin(field.y*1.65+flowTime*.9)+.4*sin(field.x*.8-flowTime*.63),
                  cos(field.x*1.5-flowTime*.7)+.35*sin(field.y*1.2+flowTime*.8));
 field+=.19*sin(field.yx*3.1+vec2(flowTime*.4,-flowTime*.36));
 field+=grad*.12;
 float edge=causticEdge(field,flowTime);
 float halo=exp(-pow(edge/.30,2.));
 float core=exp(-pow(edge/.065,2.));
 float lightVeil=halo*.92+core*.08;
 float pool=.5+.5*sin(field.x*1.8+sin(field.y*2.1+flowTime*.45)-flowTime*.6);
 lightVeil*=.42+pool*.58;
 float trough=(1.-halo)*(.55+.45*pool);
 vec2 pointerDistance=(vUv-uPointer.xy)*vec2(aspect,1.);
 lightVeil+=exp(-dot(pointerDistance,pointerDistance)*13.)*uPointer.z*.12;
 vec3 pearl=mix(vec3(.73,.91,.67),vec3(.99,1.,.95),shore);
 float lightStrength=mix(.58,.52,shore);
 float shadeStrength=mix(.11,.085,shore);
 if(uMode>2.5){
  lightStrength*=mix(1.,.58,writingClear);
  shadeStrength*=mix(1.,.48,writingClear);
 }
 // Night water keeps the moving reflections, at a lower luminance.
 pearl=mix(pearl,vec3(.32,.52,.40),uDark*shore);
 lightStrength*=mix(1.,.52,uDark*shore);
 col-=vec3(.72,.88,.81)*trough*shadeStrength;
 col=mix(col,pearl,clamp(lightVeil*lightStrength,0.,.65));
 col+=(rip*.028+dot(grad,vec2(-.7,.4))*.038)*mix(1.,.55,shore);
 float vignette=smoothstep(1.1,.1,length((vUv-vec2(.54,.48))*vec2(.8,1.)));
 col*=mix(.66+vignette*.34,1.,shore);
 col+=(hash(gl_FragCoord.xy)-.5)*.005;
 gl_FragColor=vec4(col,1.);
}`

export default function Water({
  mode = 'light',
}: {
  mode?: 'home' | 'light' | 'login' | 'writing'
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
    })
    if (!gl) return
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader)
        return null
      }
      return shader
    }
    const vs = compile(gl.VERTEX_SHADER, vertex),
      fs = compile(gl.FRAGMENT_SHADER, fragment)
    if (!vs || !fs) return
    const program = gl.createProgram()!
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
    gl.useProgram(program)
    canvas.dataset.renderer = 'webgl'
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    )
    const position = gl.getAttribLocation(program, 'aPosition')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    const resolution = gl.getUniformLocation(program, 'uResolution')
    const time = gl.getUniformLocation(program, 'uTime')
    const scroll = gl.getUniformLocation(program, 'uScroll')
    const height = gl.getUniformLocation(program, 'uHeight')
    const shore = gl.getUniformLocation(program, 'uShore')
    const dark = gl.getUniformLocation(program, 'uDark')
    const reading = gl.getUniformLocation(program, 'uReading')
    const pointer = gl.getUniformLocation(program, 'uPointer')
    gl.uniform1f(
      gl.getUniformLocation(program, 'uMode'),
      mode === 'home' ? 0 : mode === 'login' ? 2 : mode === 'writing' ? 3 : 1,
    )
    const rippleLocation = gl.getUniformLocation(program, 'uRipples[0]')
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([95, 110, 95, 255]),
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    const imageAspect = gl.getUniformLocation(program, 'uImageAspect')
    gl.uniform1f(imageAspect, 4 / 3)
    gl.uniform1i(gl.getUniformLocation(program, 'uWater'), 0)
    const ripples = new Float32Array(48)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0,
      index = 0,
      elapsed = 1,
      previousTime = 0,
      lastX = -100,
      lastY = -100,
      pointerX = 0.5,
      pointerY = 0.5,
      targetX = 0.5,
      targetY = 0.5,
      pointerTime = -100,
      visible = true
    const resize = () => {
      const bounds = canvas.getBoundingClientRect()
      const scale = Math.min(devicePixelRatio, 1.25, 1500 / bounds.width)
      canvas.width = Math.round(bounds.width * scale)
      canvas.height = Math.round(bounds.height * scale)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(resolution, canvas.width, canvas.height)
      gl.uniform1f(height, bounds.height)
      const hero = document.querySelector('.hero')?.getBoundingClientRect()
      const bottom = hero ? hero.bottom + window.scrollY : 550
      gl.uniform2f(shore, bottom - 40, bottom + 140)
      const paper = document.querySelector('.writing-paper')?.getBoundingClientRect()
      const margin = bounds.width <= 760 ? 44 : bounds.width <= 1000 ? 110 : 64
      const paperWidth = Math.min(bounds.width - margin, bounds.width >= 1600 ? 780 : 740)
      gl.uniform2f(
        reading,
        paper ? paper.left / bounds.width : (1 - paperWidth / bounds.width) / 2,
        paper ? paper.right / bounds.width : (1 + paperWidth / bounds.width) / 2,
      )
      if (motion.matches) draw(performance.now())
    }
    const draw = (now: number) => {
      const delta = previousTime ? Math.max((now - previousTime) / 1000, 0) : 0
      if (!motion.matches) elapsed += delta
      previousTime = now
      gl.uniform1f(time, elapsed)
      gl.uniform1f(scroll, window.scrollY)
      const follow = 1 - Math.exp(-delta * 7)
      pointerX += (targetX - pointerX) * follow
      pointerY += (targetY - pointerY) * follow
      gl.uniform3f(
        pointer,
        pointerX,
        pointerY,
        motion.matches ? 0 : Math.exp(-(elapsed - pointerTime) * 0.45),
      )
      gl.uniform1f(dark, document.documentElement.dataset.theme === 'dark' ? 1 : 0)
      gl.uniform3fv(rippleLocation, ripples)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }
    let disposed = false
    const waterImage = new window.Image()
    waterImage.onload = () => {
      if (disposed) return
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, waterImage)
      gl.uniform1f(imageAspect, waterImage.width / waterImage.height)
      canvas.dataset.textureLoaded = 'true'
      draw(performance.now())
    }
    waterImage.src = '/images/water.jpg'
    const animate = (now: number) => {
      if (visible && !document.hidden) draw(now)
      else previousTime = 0
      frame = requestAnimationFrame(animate)
    }
    const addRipple = (event: PointerEvent) => {
      if (motion.matches) return
      const bounds = canvas.getBoundingClientRect()
      targetX = (event.clientX - bounds.left) / bounds.width
      targetY = 1 - (event.clientY - bounds.top) / bounds.height
      pointerTime = elapsed
      if (
        event.type === 'pointermove' &&
        Math.hypot(event.clientX - lastX, event.clientY - lastY) < 24
      )
        return
      lastX = event.clientX
      lastY = event.clientY
      ripples[index * 3] = (event.clientX - bounds.left) / bounds.height
      ripples[index * 3 + 1] = (event.clientY + window.scrollY) / bounds.height
      ripples[index * 3 + 2] = elapsed
      index = (index + 1) % 16
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    if (canvas.parentElement) observer.observe(canvas.parentElement)
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
    })
    intersection.observe(canvas)
    window.addEventListener('pointermove', addRipple, { passive: true })
    window.addEventListener('pointerdown', addRipple, { passive: true })
    const redrawStatic = () => {
      if (motion.matches) draw(performance.now())
    }
    const visibilityChange = () => {
      previousTime = 0
    }
    document.addEventListener('visibilitychange', visibilityChange)
    window.addEventListener('scroll', redrawStatic, { passive: true })
    const themeObserver = new MutationObserver(redrawStatic)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    const motionChange = () => {
      cancelAnimationFrame(frame)
      previousTime = 0
      if (!motion.matches) frame = requestAnimationFrame(animate)
      else {
        ripples.fill(0)
        pointerTime = -100
        draw(performance.now())
      }
    }
    motion.addEventListener('change', motionChange)
    resize()
    draw(performance.now())
    if (!motion.matches) frame = requestAnimationFrame(animate)
    return () => {
      disposed = true
      waterImage.onload = null
      cancelAnimationFrame(frame)
      observer.disconnect()
      intersection.disconnect()
      motion.removeEventListener('change', motionChange)
      window.removeEventListener('pointermove', addRipple)
      window.removeEventListener('pointerdown', addRipple)
      window.removeEventListener('scroll', redrawStatic)
      document.removeEventListener('visibilitychange', visibilityChange)
      themeObserver.disconnect()
      gl.deleteTexture(texture)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
    }
  }, [mode])
  return (
    <canvas
      className="water-canvas"
      ref={canvasRef}
      data-surface={mode}
      data-lighting="flowing-caustics"
      aria-hidden="true"
    />
  )
}
